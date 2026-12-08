import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { LocalObjectStore, storeFromEnv } from '../src/storage';

describe('LocalObjectStore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'transpo-store-'));
  const store = new LocalObjectStore(dir, 'secret');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const token = (url: string) => new URL(url, 'http://x').searchParams.get('t')!;

  it('signs URLs for one object and one operation', async () => {
    const up = await store.signUpload('drivers/a/doc/1.jpg', 'image/jpeg');
    expect(store.verify(token(up.url), 'put')).toMatchObject({ k: 'drivers/a/doc/1.jpg', ct: 'image/jpeg' });
    expect(store.verify(token(up.url), 'get')).toBeNull();
    expect(new LocalObjectStore(dir, 'other').verify(token(up.url), 'put')).toBeNull();
    expect(store.verify('garbage', 'put')).toBeNull();
    expect(store.verify('e30.AAAA', 'put')).toBeNull();
  });

  it('refuses expired URLs', async () => {
    const up = await store.signUpload('k.jpg', 'image/jpeg', -1);
    expect(store.verify(token(up.url), 'put')).toBeNull();
  });

  it('stores, heads and deletes, and never leaves its folder', async () => {
    await store.put('drivers/a/x.png', Buffer.from('abc'), 'image/png');
    expect(await store.head('drivers/a/x.png')).toEqual({ size: 3, content_type: 'image/png' });
    await store.delete('drivers/a/x.png');
    expect(await store.head('drivers/a/x.png')).toBeNull();
    expect(() => store.path('../../etc/passwd')).toThrow();
  });

  it('will not run on local disk in production', () => {
    expect(() => storeFromEnv({ NODE_ENV: 'production' })).toThrow(/STORAGE_DRIVER=s3/);
    expect(() => storeFromEnv({ STORAGE_DRIVER: 's3' })).toThrow(/S3_BUCKET/);
  });
});

describe('S3ObjectStore', () => {
  it('presigns a private PUT bound to the content type, and a short GET', async () => {
    const { S3Client } = await import('@aws-sdk/client-s3');
    const { S3ObjectStore } = await import('../src/storage');
    const s3 = new S3Client({ region: 'ca-central-1', credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret' } });
    const store = new S3ObjectStore(s3, 'transpo-driver-docs');
    const up = await store.signUpload('drivers/a/doc/1.jpg', 'image/jpeg');
    const u = new URL(up.url);
    expect(u.hostname).toBe('transpo-driver-docs.s3.ca-central-1.amazonaws.com');
    expect(u.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type');
    expect(u.searchParams.get('X-Amz-Expires')).toBe('600');
    expect(up.headers).toEqual({ 'content-type': 'image/jpeg' });
    const view = new URL((await store.signDownload('drivers/a/doc/1.jpg')).url);
    expect(view.searchParams.get('X-Amz-Expires')).toBe('300');
  });
});
