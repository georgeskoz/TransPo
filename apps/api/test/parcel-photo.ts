import type { FastifyInstance } from 'fastify';

/** What the driver app does before confirming a pickup or a drop-off: uploads a photo and returns its key. */
export async function parcelPhoto(app: FastifyInstance, tripId: string, headers: Record<string, string>, bytes = 'fake-jpeg-bytes'): Promise<string> {
  const up = await app.inject({ method: 'POST', url: `/v1/trips/${tripId}/proof-photo/upload-url`, payload: { content_type: 'image/jpeg' }, headers });
  if (up.statusCode !== 200) throw new Error(`upload-url ${up.statusCode} ${up.body}`);
  const u = up.json();
  const put = await app.inject({ method: u.method, url: u.url, headers: u.headers, payload: Buffer.from(bytes) });
  if (put.statusCode !== 200) throw new Error(`upload ${put.statusCode} ${put.body}`);
  return u.storage_key;
}
