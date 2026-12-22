/**
 * "Go offline" always works for the driver: the app shows offline at once, and when the server can't be
 * reached the request is kept on the phone and sent again until the server has it.
 */
export interface GoOfflineOptions {
  /** Tells the server the driver is offline. */
  send: () => Promise<unknown>;
  /** Kept on the phone, so a restart of the app doesn't forget it. */
  load: () => Promise<string | null>;
  save: (v: string) => Promise<void>;
  /** true while the server hasn't confirmed yet. */
  onPending: (pending: boolean) => void;
  retryMs?: number;
}

/** The server answered and refused: sending the same request again won't help (signed out, no such driver). */
function refused(e: unknown): boolean {
  const status = typeof e === 'object' && e !== null && 'status' in e ? Number((e as { status: unknown }).status) : 0;
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

export function createGoOffline(o: GoOfflineOptions) {
  const retryMs = o.retryMs ?? 5_000;
  let pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;

  const set = (v: boolean) => {
    if (v === pending) return;
    pending = v;
    void o.save(v ? '1' : '0').catch(() => undefined);
    o.onPending(v);
  };

  /** One attempt at a time. Rejects only when the server refuses. */
  function attempt(): Promise<void> {
    clearTimeout(timer);
    inFlight ??= (async () => {
      try {
        await o.send();
        set(false);
      } catch (e) {
        if (refused(e)) { set(false); throw e; }
        if (pending) timer = setTimeout(() => { attempt().catch(() => undefined); }, retryMs);
      } finally { inFlight = undefined; }
    })();
    return inFlight;
  }

  return {
    /** Offline now. Resolves once the server has it, or once the first attempt failed and retries go on. */
    goOffline(): Promise<void> { set(true); return attempt(); },
    /** Try again now (connection back). */
    retryNow() { if (pending) attempt().catch(() => undefined); },
    /** App start (before reading the driver's mode from the server): carry on with a request the server never got. */
    async resume() {
      if ((await o.load().catch(() => null)) !== '1' || pending) return;
      set(true);
      await attempt().catch(() => undefined);
    },
    /** The driver goes online again, or signs out: forget it, after any request already on its way. */
    async cancel() {
      set(false);
      clearTimeout(timer);
      await inFlight?.catch(() => undefined);
    },
  };
}
export type GoOffline = ReturnType<typeof createGoOffline>;
