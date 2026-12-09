import { buildApp, createPool } from './app';

const db = createPool();
const app = buildApp({ db, logger: true });
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });

// Deploys and restarts send SIGTERM: stop taking requests, close sockets (apps reconnect),
// let in-flight work finish, then close the database pool.
let closing = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    app.log.info(`${sig}: shutting down`);
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    try {
      await app.close();
      await db.end();
      process.exit(0);
    } catch (e) {
      app.log.error(e, 'shutdown failed');
      process.exit(1);
    }
  });
}
