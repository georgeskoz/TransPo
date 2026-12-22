import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { isAdminStaff, requireRole } from './auth';
import { logDriverEvent } from './driver-events';
import type { ObjectStore } from './storage';

/**
 * The driver's photo, shown to the rider once the driver accepts. Set by admins only (Mr. Kozah 2026-12-21):
 * drivers can't change their name or picture.
 *   PUT    /v1/admin/drivers/:id/photo   { image: base64 JPEG } (the portal crops it square)
 *   DELETE /v1/admin/drivers/:id/photo
 */
export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const URL_TTL_S = 6 * 3600;

/** Signed links to driver photos. A link is reused for half its life, so the apps don't reload the picture on every update. */
export class DriverPhotos {
  private cache = new Map<string, { url: string; until: number }>();
  constructor(private store: ObjectStore) {}

  async url(key: string | null | undefined): Promise<string | null> {
    if (!key) return null;
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit.url;
    if (this.cache.size > 2000) this.cache.clear();
    const { url } = await this.store.signDownload(key, URL_TTL_S);
    this.cache.set(key, { url, until: Date.now() + (URL_TTL_S * 1000) / 2 });
    return url;
  }
}

const Id = z.object({ id: z.string().uuid() });
const PhotoBody = z.object({ image: z.string().min(100).regex(/^[A-Za-z0-9+/]+={0,2}$/) });

export function registerDriverPhoto(app: FastifyInstance, deps: { db: pg.Pool; store: ObjectStore; photos: DriverPhotos }) {
  const { db, store, photos } = deps;

  /** Swaps the stored key and logs it; returns the old one, or undefined when there is no such driver. */
  async function setKey(driverId: string, staffId: string, key: string | null): Promise<{ old: string | null } | null> {
    const row = (await db.query(
      `UPDATE drivers d SET photo_storage_key = $2 FROM (SELECT id, photo_storage_key FROM drivers WHERE id = $1 FOR UPDATE) o
        WHERE d.id = o.id AND d.deleted_at IS NULL RETURNING o.photo_storage_key AS old`, [driverId, key])).rows[0];
    if (!row) return null;
    if (row.old || key) {
      await logDriverEvent(db, driverId, staffId, 'profile_updated', { changes: { photo: { from: !!row.old, to: !!key } } });
    }
    return row;
  }

  app.put('/v1/admin/drivers/:id/photo', { bodyLimit: Math.ceil(MAX_PHOTO_BYTES * 1.4) }, async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isAdminStaff(a)) return reply.status(403).send({ error: 'admin_only' });
    const { id } = Id.parse(req.params);
    const body = PhotoBody.safeParse(req.body ?? {});
    const data = body.success ? Buffer.from(body.data.image, 'base64') : null;
    if (!data || data.length > MAX_PHOTO_BYTES || data[0] !== 0xff || data[1] !== 0xd8 || data[2] !== 0xff) {
      return reply.status(400).send({ error: 'invalid_photo' });
    }
    if (!(await db.query(`SELECT 1 FROM drivers WHERE id = $1 AND deleted_at IS NULL`, [id])).rowCount) return reply.status(404).send({ error: 'driver_not_found' });
    const key = `driver-photos/${id}/${randomUUID()}.jpg`;
    await store.put(key, data, 'image/jpeg');
    const set = await setKey(id, a.userId, key);
    if (!set) { await store.delete(key); return reply.status(404).send({ error: 'driver_not_found' }); }
    if (set.old) await store.delete(set.old).catch((e) => req.log.warn(e, 'old driver photo not deleted'));
    return { photo_url: await photos.url(key) };
  });

  app.delete('/v1/admin/drivers/:id/photo', async (req, reply) => {
    const a = requireRole(req, reply, 'admin');
    if (!a) return reply;
    if (!isAdminStaff(a)) return reply.status(403).send({ error: 'admin_only' });
    const { id } = Id.parse(req.params);
    const set = await setKey(id, a.userId, null);
    if (!set) return reply.status(404).send({ error: 'driver_not_found' });
    if (set.old) await store.delete(set.old).catch((e) => req.log.warn(e, 'old driver photo not deleted'));
    return { photo_url: null };
  });
}
