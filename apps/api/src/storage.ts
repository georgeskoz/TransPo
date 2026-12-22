/**
 * Private object storage for driver documents. Nothing in the bucket is public: the API hands
 * out short-lived signed URLs, one to upload a single object and one to view it.
 *
 *  - S3ObjectStore works with any S3-compatible bucket (AWS S3, Cloudflare R2, MinIO, DO Spaces).
 *  - LocalObjectStore keeps files on the API's disk and signs URLs with an HMAC. Development and tests only.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface SignedUpload {
  /** Absolute URL, or a path on the API (local store) that the client resolves against its base URL. */
  url: string;
  method: 'PUT';
  /** Headers the client must send with the upload, exactly as given. */
  headers: Record<string, string>;
  expires_at: string;
}

export interface ObjectInfo { size: number; content_type?: string }

export interface ObjectStore {
  signUpload(key: string, contentType: string, ttlSeconds?: number): Promise<SignedUpload>;
  signDownload(key: string, ttlSeconds?: number): Promise<{ url: string; expires_at: string }>;
  /** Stores a small file the API received itself (driver photos). */
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  /** null when the object does not exist. */
  head(key: string): Promise<ObjectInfo | null>;
  delete(key: string): Promise<void>;
}

/** Accepted document types and the file extension each is stored under. */
export const DOCUMENT_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};
export const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;
const UPLOAD_TTL = 10 * 60;
const VIEW_TTL = 5 * 60;

const expiry = (ttl: number) => new Date(Date.now() + ttl * 1000).toISOString();

// ----------------------------------------------------------------------------- S3
export class S3ObjectStore implements ObjectStore {
  constructor(private s3: S3Client, private bucket: string) {}

  static fromEnv(env = process.env): S3ObjectStore {
    const bucket = env.S3_BUCKET;
    if (!bucket) throw new Error('S3_BUCKET is required when STORAGE_DRIVER=s3');
    return new S3ObjectStore(new S3Client({
      region: env.S3_REGION ?? 'ca-central-1',
      endpoint: env.S3_ENDPOINT || undefined, // R2/MinIO; empty for AWS
      forcePathStyle: env.S3_FORCE_PATH_STYLE === 'true',
    }), bucket);
  }

  async signUpload(key: string, contentType: string, ttl = UPLOAD_TTL): Promise<SignedUpload> {
    const headers: Record<string, string> = { 'content-type': contentType };
    const cmd = new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType });
    const url = await getSignedUrl(this.s3, cmd, { expiresIn: ttl, signableHeaders: new Set(['content-type']) });
    return { url, method: 'PUT', headers, expires_at: expiry(ttl) };
  }

  async signDownload(key: string, ttl = VIEW_TTL) {
    const cmd = new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentDisposition: 'inline', ResponseCacheControl: 'private, no-store' });
    return { url: await getSignedUrl(this.s3, cmd, { expiresIn: ttl }), expires_at: expiry(ttl) };
  }

  async put(key: string, data: Buffer, contentType: string) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: contentType }));
  }

  async head(key: string): Promise<ObjectInfo | null> {
    try {
      const r = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: r.ContentLength ?? 0, content_type: r.ContentType };
    } catch (e) {
      if ((e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
      throw e;
    }
  }

  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

// ----------------------------------------------------------------------------- local disk
interface Grant { k: string; op: 'put' | 'get'; ct?: string; exp: number }

/** Development store: files under `root`, served by the API at `/v1/storage/local?t=<token>`. */
export class LocalObjectStore implements ObjectStore {
  readonly root: string;
  constructor(root: string, private secret: string) {
    if (!secret) throw new Error('LocalObjectStore needs a signing secret');
    this.root = resolve(root);
  }

  sign(g: Grant): string {
    const body = Buffer.from(JSON.stringify(g)).toString('base64url');
    return `${body}.${createHmac('sha256', this.secret).update(body).digest('base64url')}`;
  }

  /** Returns the grant if the token is authentic and unexpired. */
  verify(token: string, op: Grant['op']): Grant | null {
    const [body, mac] = token.split('.');
    if (!body || !mac) return null;
    const want = createHmac('sha256', this.secret).update(body).digest();
    const got = Buffer.from(mac, 'base64url');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
    try {
      const g = JSON.parse(Buffer.from(body, 'base64url').toString()) as Grant;
      return g.op === op && g.exp > Date.now() ? g : null;
    } catch { return null; }
  }

  path(key: string): string {
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + '/')) throw new Error('key escapes storage root');
    return p;
  }

  async signUpload(key: string, contentType: string, ttl = UPLOAD_TTL): Promise<SignedUpload> {
    const token = this.sign({ k: key, op: 'put', ct: contentType, exp: Date.now() + ttl * 1000 });
    return { url: `/v1/storage/local?t=${token}`, method: 'PUT', headers: { 'content-type': contentType }, expires_at: expiry(ttl) };
  }

  async signDownload(key: string, ttl = VIEW_TTL) {
    return { url: `/v1/storage/local?t=${this.sign({ k: key, op: 'get', exp: Date.now() + ttl * 1000 })}`, expires_at: expiry(ttl) };
  }

  async put(key: string, data: Buffer, contentType: string) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, data);
    await writeFile(`${p}.meta`, JSON.stringify({ content_type: contentType }));
  }

  async read(key: string): Promise<{ data: Buffer; content_type: string } | null> {
    try {
      const p = this.path(key);
      const meta = JSON.parse(await readFile(`${p}.meta`, 'utf8'));
      return { data: await readFile(p), content_type: meta.content_type };
    } catch { return null; }
  }

  async head(key: string): Promise<ObjectInfo | null> {
    try {
      const p = this.path(key);
      const meta = JSON.parse(await readFile(`${p}.meta`, 'utf8'));
      return { size: (await stat(p)).size, content_type: meta.content_type };
    } catch { return null; }
  }

  async delete(key: string) {
    const p = this.path(key);
    await unlink(p).catch(() => undefined);
    await unlink(`${p}.meta`).catch(() => undefined);
  }
}

/** STORAGE_DRIVER=s3 in staging/production; local disk otherwise. */
export function storeFromEnv(env = process.env): ObjectStore {
  if (env.STORAGE_DRIVER === 's3') return S3ObjectStore.fromEnv(env);
  if (env.NODE_ENV === 'production') throw new Error('Set STORAGE_DRIVER=s3 in production; local storage is for development only');
  return new LocalObjectStore(env.LOCAL_STORAGE_DIR ?? join(process.cwd(), '.data', 'uploads'), env.STORAGE_SIGNING_SECRET ?? 'dev-only-secret');
}
