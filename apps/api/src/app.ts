import Fastify, { type FastifyInstance } from 'fastify';
import pg from 'pg';
import { z } from 'zod';
import { mergeTaxRules, quote, selectTariff } from '@transpo/pricing';
import { haversineM, type LatLng } from '@transpo/dispatch';
import type { OnboardingSchema } from '@transpo/onboarding';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Repo } from './repo.js';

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

const schemasDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'packages', 'onboarding', 'schemas');
function bundledSchema(chainCodes: string[], driverClass: string): OnboardingSchema | null {
  for (const code of [...chainCodes]) {
    try {
      return JSON.parse(readFileSync(join(schemasDir, `${code.toLowerCase()}.${driverClass}.json`), 'utf8'));
    } catch { /* try next level */ }
  }
  return null;
}

export function buildApp(opts: { db: pg.Pool; routes?: RouteProvider; logger?: boolean }): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false });
  const repo = new Repo(opts.db);
  const routes = opts.routes ?? roughRoute;

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof z.ZodError) return reply.status(400).send({ error: 'invalid_request', issues: err.issues });
    app.log.error(err);
    return reply.status(500).send({ error: 'internal_error' });
  });

  app.get('/health', async () => ({ ok: true }));

  // ---------------------------------------------------------------- quotes
  app.post('/v1/quotes', async (req, reply) => {
    const body = QuoteBody.parse(req.body);
    const at = body.requested_at ? new Date(body.requested_at) : new Date();
    const chain = await repo.jurisdictionChain(body.pickup.lat, body.pickup.lng);
    if (chain.length === 0) return reply.status(422).send({ error: 'outside_service_area' });

    const [tariffs, tax] = await Promise.all([repo.tariffsForChain(chain, at), repo.taxRulesForChain(chain, at)]);
    let tariff;
    try {
      tariff = selectTariff(tariffs, body.service_type, at, chain[0]!.timezone);
    } catch (e) {
      return reply.status(422).send({ error: 'service_not_available', detail: (e as Error).message });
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
    return {
      jurisdiction: chain.map((c) => c.code),
      route: r,
      estimate: q,
      tax_profile_ids: tax.ids,
    };
  });

  // ---------------------------------------------------------------- driver mode
  // TODO(auth): replace the x-driver-id header with the authenticated driver from the session token.
  app.post('/v1/drivers/me/mode', async (req, reply) => {
    const driverId = req.headers['x-driver-id'];
    if (typeof driverId !== 'string') return reply.status(401).send({ error: 'unauthenticated' });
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
    return repo.setDriverMode(driverId, mode); // DB CHECK constraints are the final backstop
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

  return app;
}

export function createPool(url = process.env.DATABASE_URL) {
  return new pg.Pool({ connectionString: url });
}
