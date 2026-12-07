import { buildApp, createPool } from './app.js';

const app = buildApp({ db: createPool(), logger: true });
await app.listen({ port: Number(process.env.PORT ?? 3000), host: '0.0.0.0' });
