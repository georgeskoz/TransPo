import { Redis } from 'ioredis';

/**
 * The small slice of Redis that live dispatch needs. Two implementations:
 * - RedisKV: shared by every API instance (set REDIS_URL), so drivers, offers and sockets
 *   work across several API servers.
 * - MemoryKV: in-process, for one API instance, local development and tests.
 * Every key is namespaced by the caller (see LIVE_PREFIX in hub.ts).
 */
export interface LiveKV {
  readonly shared: boolean;
  get(key: string): Promise<string | null>;
  mget(keys: string[]): Promise<(string | null)[]>;
  /** SET with optional NX and PX. Returns false when NX refused it. */
  set(key: string, value: string, opts?: { px?: number; nx?: boolean }): Promise<boolean>;
  del(...keys: string[]): Promise<void>;
  /** Delete only if the value is still `value` (lock release). */
  delIfEquals(key: string, value: string): Promise<boolean>;
  pexpire(key: string, ms: number): Promise<void>;
  hset(key: string, fields: Record<string, string>): Promise<void>;
  hdel(key: string, ...fields: string[]): Promise<void>;
  hgetall(key: string): Promise<Record<string, string>>;
  /** HGETALL on many keys in one round trip. */
  hgetallMany(keys: string[]): Promise<Record<string, string>[]>;
  hincrby(key: string, field: string, by: number): Promise<number>;
  sadd(key: string, ...members: string[]): Promise<void>;
  srem(key: string, ...members: string[]): Promise<void>;
  /** Union of several sets. */
  sunion(keys: string[]): Promise<string[]>;
  publish(channel: string, message: string): Promise<void>;
  subscribe(channel: string, handler: (message: string) => void): Promise<void>;
  close(): Promise<void>;
}

// ------------------------------------------------------------------------ memory
type Entry = { v: string | Map<string, string> | Set<string>; exp?: number };

export class MemoryKV implements LiveKV {
  readonly shared = false;
  private data = new Map<string, Entry>();
  private subs = new Map<string, ((m: string) => void)[]>();

  constructor(private now: () => number = Date.now) {}

  private live(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e?.exp != null && e.exp <= this.now()) { this.data.delete(key); return undefined; }
    return e;
  }
  private str(key: string) { const e = this.live(key); return typeof e?.v === 'string' ? e.v : null; }
  private hash(key: string, create: boolean) {
    let e = this.live(key);
    if (!e && create) { e = { v: new Map() }; this.data.set(key, e); }
    return e?.v instanceof Map ? e.v : undefined;
  }
  private set_(key: string, create: boolean) {
    let e = this.live(key);
    if (!e && create) { e = { v: new Set() }; this.data.set(key, e); }
    return e?.v instanceof Set ? e.v : undefined;
  }

  async get(key: string) { return this.str(key); }
  async mget(keys: string[]) { return keys.map((k) => this.str(k)); }
  async set(key: string, value: string, opts: { px?: number; nx?: boolean } = {}) {
    if (opts.nx && this.live(key)) return false;
    this.data.set(key, { v: value, exp: opts.px != null ? this.now() + opts.px : undefined });
    return true;
  }
  async del(...keys: string[]) { keys.forEach((k) => this.data.delete(k)); }
  async delIfEquals(key: string, value: string) {
    if (this.str(key) !== value) return false;
    this.data.delete(key);
    return true;
  }
  async pexpire(key: string, ms: number) { const e = this.live(key); if (e) e.exp = this.now() + ms; }
  async hset(key: string, fields: Record<string, string>) {
    const h = this.hash(key, true)!;
    for (const [f, v] of Object.entries(fields)) h.set(f, v);
  }
  async hdel(key: string, ...fields: string[]) {
    const h = this.hash(key, false);
    fields.forEach((f) => h?.delete(f));
    if (h && h.size === 0) this.data.delete(key);
  }
  async hgetall(key: string) { return Object.fromEntries(this.hash(key, false) ?? []); }
  async hgetallMany(keys: string[]) { return keys.map((k) => Object.fromEntries(this.hash(k, false) ?? [])); }
  async hincrby(key: string, field: string, by: number) {
    const h = this.hash(key, true)!;
    const n = Number(h.get(field) ?? 0) + by;
    h.set(field, String(n));
    return n;
  }
  async sadd(key: string, ...members: string[]) { const s = this.set_(key, true)!; members.forEach((m) => s.add(m)); }
  async srem(key: string, ...members: string[]) {
    const s = this.set_(key, false);
    members.forEach((m) => s?.delete(m));
    if (s && s.size === 0) this.data.delete(key);
  }
  async sunion(keys: string[]) {
    const out = new Set<string>();
    for (const k of keys) for (const m of this.set_(k, false) ?? []) out.add(m);
    return [...out];
  }
  /** Delivered synchronously, in order, like a single Redis connection would. */
  async publish(channel: string, message: string) { for (const h of this.subs.get(channel) ?? []) h(message); }
  async subscribe(channel: string, handler: (m: string) => void) {
    if (!this.subs.has(channel)) this.subs.set(channel, []);
    this.subs.get(channel)!.push(handler);
  }
  async close() { this.subs.clear(); }
}

// ------------------------------------------------------------------------ redis
export class RedisKV implements LiveKV {
  readonly shared = true;
  private sub?: Redis;
  private handlers = new Map<string, ((m: string) => void)[]>();

  constructor(private redis: Redis, private onError: (e: unknown) => void = console.error) {}

  static fromUrl(url: string, onError?: (e: unknown) => void) {
    const r = new Redis(url, { maxRetriesPerRequest: 3, enableAutoPipelining: true });
    r.on('error', (e) => onError?.(e));
    return new RedisKV(r, onError);
  }

  async get(key: string) { return this.redis.get(key); }
  async mget(keys: string[]) { return keys.length ? this.redis.mget(...keys) : []; }
  async set(key: string, value: string, opts: { px?: number; nx?: boolean } = {}) {
    const args: (string | number)[] = [];
    if (opts.px != null) args.push('PX', Math.max(1, Math.round(opts.px)));
    if (opts.nx) args.push('NX');
    // ioredis' overloads don't model a spread of options well; the call is plain SET.
    const r = await (this.redis.set as (...a: unknown[]) => Promise<string | null>)(key, value, ...args);
    return r === 'OK';
  }
  async del(...keys: string[]) { if (keys.length) await this.redis.del(...keys); }
  async delIfEquals(key: string, value: string) {
    const n = await this.redis.eval(
      `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`, 1, key, value);
    return Number(n) === 1;
  }
  async pexpire(key: string, ms: number) { await this.redis.pexpire(key, Math.max(1, Math.round(ms))); }
  async hset(key: string, fields: Record<string, string>) { if (Object.keys(fields).length) await this.redis.hset(key, fields); }
  async hdel(key: string, ...fields: string[]) { if (fields.length) await this.redis.hdel(key, ...fields); }
  async hgetall(key: string) { return this.redis.hgetall(key); }
  async hgetallMany(keys: string[]) {
    if (!keys.length) return [];
    const p = this.redis.pipeline();
    keys.forEach((k) => p.hgetall(k));
    const res = (await p.exec()) ?? [];
    return res.map(([err, v]) => { if (err) throw err; return (v ?? {}) as Record<string, string>; });
  }
  async hincrby(key: string, field: string, by: number) { return this.redis.hincrby(key, field, by); }
  async sadd(key: string, ...members: string[]) { if (members.length) await this.redis.sadd(key, ...members); }
  async srem(key: string, ...members: string[]) { if (members.length) await this.redis.srem(key, ...members); }
  async sunion(keys: string[]) { return keys.length ? this.redis.sunion(...keys) : []; }
  async publish(channel: string, message: string) { await this.redis.publish(channel, message); }
  async subscribe(channel: string, handler: (m: string) => void) {
    if (!this.sub) {
      this.sub = this.redis.duplicate();
      this.sub.on('error', (e) => this.onError(e));
      this.sub.on('message', (ch: string, msg: string) => {
        for (const h of this.handlers.get(ch) ?? []) {
          try { h(msg); } catch (e) { this.onError(e); }
        }
      });
    }
    const list = this.handlers.get(channel);
    if (list) { list.push(handler); return; }
    this.handlers.set(channel, [handler]);
    await this.sub.subscribe(channel);
  }
  async ping() { return this.redis.ping(); }
  async close() {
    this.handlers.clear();
    await Promise.allSettled([this.sub?.quit(), this.redis.quit()]);
  }
}

/** REDIS_URL set: shared state across API instances. Otherwise in-process (exactly one API instance). */
export function kvFromEnv(env: NodeJS.ProcessEnv, onError?: (e: unknown) => void): LiveKV {
  return env.REDIS_URL ? RedisKV.fromUrl(env.REDIS_URL, onError) : new MemoryKV();
}
