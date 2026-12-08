// Minimal forward-only migration runner. Usage:
//   DATABASE_URL=postgres://... node scripts/migrate.mjs [--seed]
import { readdir, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);

async function run(dir, track) {
  const files = (await readdir(join(root, dir))).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    if (track) {
      const { rowCount } = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [f]);
      if (rowCount) continue;
    }
    const sql = await readFile(join(root, dir, f), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      if (track) await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
      await client.query('COMMIT');
      console.log(`applied ${dir}/${f}`);
    } catch (e) {
      await client.query('ROLLBACK');
      console.error(`failed ${dir}/${f}: ${e.message}`);
      process.exitCode = 1;
      break;
    }
  }
}

await run('db/migrations', true);
if (process.argv.includes('--seed') && !process.exitCode) await run('db/seeds', false);
await client.end();
