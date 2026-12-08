import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import type { OnboardingSchema, SubmissionValue } from '@transpo/onboarding';
import { DOCUMENT_TYPES, LocalObjectStore, MAX_DOCUMENT_BYTES, type ObjectStore } from './storage';

const UploadBody = z.object({
  field_key: z.string().regex(/^[a-z0-9_]{1,64}$/),
  content_type: z.string().refine((t) => t in DOCUMENT_TYPES, 'unsupported_content_type'),
});

/** Objects a driver may reference are the ones under their own prefix. */
export const driverPrefix = (driverId: string) => `drivers/${driverId}/`;

export class DocumentError extends Error {
  constructor(public code: string, public key: string) { super(code); }
}

/**
 * Stores one pending driver_permits row per uploaded permit document in a valid submission.
 * Re-submitting the same file is a no-op; a new file replaces a pending one (superseded) and
 * sits next to a verified one until an admin approves it (renewal).
 */
export async function persistDocuments(
  client: pg.PoolClient, store: ObjectStore, driverId: string, schema: OnboardingSchema,
  values: Record<string, SubmissionValue | undefined>,
) {
  const j = (await client.query(`SELECT id FROM jurisdictions WHERE code = $1`, [schema.jurisdiction_code])).rows[0];
  if (!j) throw new Error(`unknown jurisdiction ${schema.jurisdiction_code}`);
  const saved: { id: string; permit_type: string; verified_status: string }[] = [];

  for (const f of schema.sections.flatMap((s) => s.fields)) {
    const v = values[f.key];
    if (!f.permit || f.input_type !== 'file_upload' || typeof v !== 'object' || !v) continue;
    if (!v.storage_key.startsWith(driverPrefix(driverId))) throw new DocumentError('invalid_storage_key', f.key);
    const obj = await store.head(v.storage_key);
    if (!obj) throw new DocumentError('upload_missing', f.key);
    if (obj.size > MAX_DOCUMENT_BYTES) {
      await store.delete(v.storage_key);
      throw new DocumentError('file_too_large', f.key);
    }

    const current = (await client.query(
      `SELECT id, storage_key, verified_status FROM driver_permits
        WHERE driver_id = $1 AND jurisdiction_id = $2 AND permit_type = $3 AND verified_status IN ('pending', 'verified')`,
      [driverId, j.id, f.key])).rows;
    const same = current.find((p) => p.storage_key === v.storage_key);
    if (same) { saved.push({ id: same.id, permit_type: f.key, verified_status: same.verified_status }); continue; }
    await client.query(
      `UPDATE driver_permits SET verified_status = 'superseded'
        WHERE driver_id = $1 AND jurisdiction_id = $2 AND permit_type = $3 AND verified_status = 'pending'`,
      [driverId, j.id, f.key]);
    const issued = v.issued_at && /^\d{4}-\d{2}-\d{2}/.test(v.issued_at) ? v.issued_at.slice(0, 10) : null;
    const row = (await client.query(
      `INSERT INTO driver_permits (driver_id, jurisdiction_id, permit_type, storage_key, issued_at, document_data)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, permit_type, verified_status`,
      [driverId, j.id, f.key, v.storage_key, issued, { content_type: obj.content_type, size: obj.size, ocr: v.ocr ?? null }])).rows[0];
    saved.push(row);
  }
  return saved;
}

/** Signed upload URLs, the driver's document statuses, admin viewing, and the dev-only local store. */
export function registerDocuments(app: FastifyInstance, deps: { db: pg.Pool; store: ObjectStore }) {
  const { db, store } = deps;

  // TODO(auth): x-driver-id stands in for the authenticated driver.
  app.post('/v1/drivers/me/documents/upload-url', async (req, reply) => {
    const driverId = req.headers['x-driver-id'];
    if (typeof driverId !== 'string') return reply.status(401).send({ error: 'unauthenticated' });
    const body = UploadBody.safeParse(req.body);
    if (!body.success) return reply.status(400).send({ error: 'invalid_request', issues: body.error.issues });
    if (!z.string().uuid().safeParse(driverId).success || !(await db.query('SELECT 1 FROM drivers WHERE id = $1', [driverId])).rowCount) {
      return reply.status(404).send({ error: 'driver_not_found' });
    }
    const { field_key, content_type } = body.data;
    const key = `${driverPrefix(driverId)}${field_key}/${randomUUID()}.${DOCUMENT_TYPES[content_type]}`;
    return { storage_key: key, max_bytes: MAX_DOCUMENT_BYTES, ...(await store.signUpload(key, content_type)) };
  });

  app.get('/v1/drivers/me/documents', async (req, reply) => {
    const driverId = req.headers['x-driver-id'];
    if (typeof driverId !== 'string') return reply.status(401).send({ error: 'unauthenticated' });
    if (!z.string().uuid().safeParse(driverId).success) return reply.status(404).send({ error: 'driver_not_found' });
    const { rows } = await db.query(
      `SELECT DISTINCT ON (p.jurisdiction_id, p.permit_type)
              p.id, j.code AS jurisdiction_code, p.permit_type, p.verified_status, p.review_note, p.storage_key,
              to_char(p.issued_at, 'YYYY-MM-DD') AS issued_at, to_char(p.expires_at, 'YYYY-MM-DD') AS expires_at, p.created_at
         FROM driver_permits p JOIN jurisdictions j ON j.id = p.jurisdiction_id
        WHERE p.driver_id = $1 AND p.verified_status <> 'superseded'
        ORDER BY p.jurisdiction_id, p.permit_type, p.created_at DESC`, [driverId]);
    return rows;
  });

  // Admin only (guarded by the /v1/admin/ hook). The link expires after a few minutes.
  app.get('/v1/admin/permits/:id/document', async (req, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    const p = (await db.query(`SELECT storage_key, document_data FROM driver_permits WHERE id = $1`, [id])).rows[0];
    if (!p?.storage_key) return reply.status(404).send({ error: 'document_not_found' });
    const signed = await store.signDownload(p.storage_key);
    return { ...signed, content_type: p.document_data?.content_type ?? null };
  });

  if (store instanceof LocalObjectStore) registerLocalStore(app, store);
}

/** Serves the dev-only disk store. Each URL is HMAC-signed for one object, one operation, a few minutes. */
function registerLocalStore(app: FastifyInstance, store: LocalObjectStore) {
  app.addContentTypeParser(Object.keys(DOCUMENT_TYPES), { parseAs: 'buffer', bodyLimit: MAX_DOCUMENT_BYTES }, (_req, body, done) => done(null, body));

  app.put('/v1/storage/local', async (req, reply) => {
    const g = store.verify(String((req.query as { t?: string }).t ?? ''), 'put');
    if (!g) return reply.status(403).send({ error: 'invalid_or_expired_url' });
    const ct = String(req.headers['content-type'] ?? '').split(';')[0] ?? '';
    if (ct !== g.ct || !Buffer.isBuffer(req.body)) return reply.status(400).send({ error: 'content_type_mismatch' });
    await store.put(g.k, req.body, ct);
    return reply.status(200).send({ ok: true });
  });

  app.get('/v1/storage/local', async (req, reply) => {
    const g = store.verify(String((req.query as { t?: string }).t ?? ''), 'get');
    if (!g) return reply.status(403).send({ error: 'invalid_or_expired_url' });
    const f = await store.read(g.k);
    if (!f) return reply.status(404).send({ error: 'not_found' });
    return reply
      .header('content-type', f.content_type)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(f.data);
  });
}
