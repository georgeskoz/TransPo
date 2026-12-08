import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { mergeTaxRules, quote, selectTariff } from '@transpo/pricing';
import { haversineM, type LatLng } from '@transpo/dispatch';
import { Repo } from './repo';
import { bundledSchema } from './schemas';
import { registerV2 } from './routes';
import { registerLive, type LiveOptions } from './live/routes';
import { authOptionsFromEnv, registerAuth, requireDriver, type AuthOptions } from './auth';
import { registerDocuments } from './documents';
import { storeFromEnv, type ObjectStore } from './storage';
import { Notifier, pushSenderFromEnv, type PushSender } from './push';

/** Road distance/duration between two points. Swap for OSRM/Valhalla/Google Routes. */
export interface RouteProvider {
  route(a: LatLng, b: LatLng): Promise<{ distance_m: number; duration_s: number }>;
}

/** Fallback for development: straight line x 1.3 at 30 km/h. Never use for billing. */
export const roughRoute: RouteProvider = {
  async route(a, b) {
    const d = haversineM(a, b) * 1.3;
    return { distance_m: Math.round(d), duration_s: Math.round((d / 1000 / 30) * 3600) };
  },
};

const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

const QuoteBody = z.object({
  service_type: z.enum(['taxi', 'parcel']),
  operator_type: z.enum(['taxi', 'ptc']).default('ptc'),
  pickup: point,
  dropoff: point,
  requested_at: z.string().datetime().optional(),
  conditions: z.array(z.string()).default([]),
  tip_rate: z.number().min(0).max(1).default(0),
  /** Expected traffic/wait minutes on top of the route. */
  expected_wait_seconds: z.number().int().min(0).default(0),
});

const ModeBody = z.object({ mode: z.enum(['offline', 'taxi', 'parcel', 'both']) });

const OnboardingQuery = z.object({
  lat: z.coerce.number(),
  lng: z.coerce.number(),
  class: z.enum(['taxi_and_delivery', 'delivery_only']),
});

export { QuoteBody };

export function buildApp(opts: { db: pg.Pool; routes?: RouteProvider; store?: ObjectStore; logger?: boolean; auth?: AuthOptions; live?: LiveOptions; push?: PushSender | null }): FastifyInstance & { live: ReturnType<typeof registerLive> } {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: process.env.TRUST_PROXY === '1' });
  const repo = new Repo(opts.db);
  const routes = opts.routes ?? roughRoute;
  const store = opts.store ?? storeFromEnv();

  // CORS for the web builds of the apps and the admin portal. Tighten origins in production.
  app.addHook('onRequest', async (req, reply) => {
    reply.header('access-control-allow-origin', process.env.CORS_ORIGIN ?? '*');
    reply.header('access-control-allow-headers', 'content-type, authorization');
    reply.header('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return reply.status(204).send();
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) return reply.status(400).send({ error: 'invalid_request', issues: err.issues });
    app.log.error(err);
    return reply.status(500).send({ error: 'internal_error' });
  });

  app.get('/health', async () => ({ ok: true }));

  registerAuth(app, opts.db, opts.auth ?? authOptionsFromEnv(process.env, (m) => app.log.info(m)));

  // ---------------------------------------------------------------- quotes
  type QuoteInput = z.infer<typeof QuoteBody>;
  /** Resolves jurisdiction, tariff and taxes for a trip and prices it. */
  async function price(body: QuoteInput) {
    const at = body.requested_at ? new Date(body.requested_at) : new Date();
    const chain = await repo.jurisdictionChain(body.pickup.lat, body.pickup.lng);
    if (chain.length === 0) return { error: { status: 422, body: { error: 'outside_service_area' } } } as const;
    const [tariffs, tax] = await Promise.all([repo.tariffsForChain(chain, at), repo.taxRulesForChain(chain, at)]);
    let tariff;
    try {
      tariff = selectTariff(tariffs, body.service_type, at, chain[0]!.timezone);
    } catch (e) {
      return { error: { status: 422, body: { error: 'service_not_available', detail: (e as Error).message } } } as const;
    }
    const r = await routes.route(body.pickup, body.dropoff);
    const q = quote(tariff, mergeTaxRules(tax.rules), {
      service_type: body.service_type,
      operator_type: body.operator_type,
      distance_m: r.distance_m,
      wait_seconds: body.expected_wait_seconds,
      conditions: body.conditions,
      tip_rate: body.tip_rate,
    });
    return { chain, tariff, tax, route: r, q } as const;
  }

  app.post('/v1/quotes', async (req, reply) => {
    const p = await price(QuoteBody.parse(req.body));
    if ('error' in p && p.error) return reply.status(p.error.status).send(p.error.body);
    return { jurisdiction: p.chain.map((c) => c.code), route: p.route, estimate: p.q, tax_profile_ids: p.tax.ids };
  });

  // Push notifications: PUSH_PROVIDER=expo|log|off (see push.ts). Tests pass a MemoryPushSender.
  const pushSender = opts.push !== undefined ? opts.push : pushSenderFromEnv(process.env, (m) => app.log.info(m));
  const notifier = pushSender ? new Notifier(opts.db, pushSender, (m, e) => app.log.error(e, m)) : null;
  if (notifier && pushSender?.receipts) {
    const timer = setInterval(() => { notifier.checkReceipts().catch((e) => app.log.error(e, 'push receipts')); }, 15 * 60_000);
    timer.unref();
    app.addHook('onClose', async () => clearInterval(timer));
  }
  const live = registerLive(app, { db: opts.db, repo, options: opts.live, notifier });
  registerV2(app, { db: opts.db, repo, store, price: (b) => price(QuoteBody.parse(b)), onTripCreated: (id) => live.dispatcher.start(id) });

  registerDocuments(app, { db: opts.db, store });

  // ---------------------------------------------------------------- driver mode
  app.post('/v1/drivers/me/mode', async (req, reply) => {
    const me = await requireDriver(req, reply, opts.db);
    if (!me) return reply;
    const driverId = me.driverId;
    const { mode } = ModeBody.parse(req.body);
    const d = await repo.getDriver(driverId);
    if (!d) return reply.status(404).send({ error: 'driver_not_found' });

    const wantsTaxi = mode === 'taxi' || mode === 'both';
    if (wantsTaxi && d.driver_class === 'delivery_only') {
      return reply.status(403).send({ error: 'taxi_not_permitted', detail: 'Delivery-only accounts cannot switch to taxi mode.' });
    }
    if (wantsTaxi && !d.taxi_approved) {
      return reply.status(403).send({ error: 'taxi_not_approved', detail: 'Taxi documents are not all verified yet.' });
    }
    if (mode !== 'offline' && d.status !== 'approved') {
      return reply.status(403).send({ error: 'account_not_approved', status: d.status });
    }
    const updated = await repo.setDriverMode(driverId, mode); // DB CHECK constraints are the final backstop
    await live.dispatcher.refreshDriver(driverId);
    return updated;
  });

  // ---------------------------------------------------------------- onboarding schema
  app.get('/v1/onboarding/schema', async (req, reply) => {
    const q = OnboardingQuery.parse(req.query);
    const chain = await repo.jurisdictionChain(q.lat, q.lng);
    if (chain.length === 0) return reply.status(422).send({ error: 'outside_service_area' });
    const schema = (await repo.publishedOnboardingSchema(chain, q.class)) ?? bundledSchema(chain.map((c) => c.code), q.class);
    if (!schema) return reply.status(404).send({ error: 'no_onboarding_schema', jurisdiction: chain.map((c) => c.code) });
    return schema;
  });

  return Object.assign(app, { live });
}

export function createPool(url = process.env.DATABASE_URL) {
  return new pg.Pool({ connectionString: url });
}
