// Gives a person access to the admin portal. They then sign in there with a code sent to this email.
// Usage: DATABASE_URL=postgres://... node scripts/add-staff.mjs someone@example.com [admin|reviewer]
//        DATABASE_URL=postgres://... node scripts/add-staff.mjs --remove someone@example.com
import pg from 'pg';

const args = process.argv.slice(2);
const remove = args[0] === '--remove';
const email = (remove ? args[1] : args[0])?.trim().toLowerCase();
const role = (remove ? undefined : args[1]) ?? 'admin';
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !['admin', 'reviewer'].includes(role)) {
  console.error('Usage: node scripts/add-staff.mjs [--remove] <email> [admin|reviewer]');
  process.exit(1);
}
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  if (remove) {
    const r = await client.query(`DELETE FROM staff_members WHERE user_id = (SELECT id FROM users WHERE lower(email) = $1)`, [email]);
    await client.query(`UPDATE auth_sessions SET revoked_at = now() WHERE app_role = 'admin' AND revoked_at IS NULL AND user_id = (SELECT id FROM users WHERE lower(email) = $1)`, [email]);
    console.log(r.rowCount ? `removed ${email}` : `${email} was not staff`);
  } else {
    const u = (await client.query(
      `INSERT INTO users (email) VALUES ($1) ON CONFLICT ((lower(email))) DO UPDATE SET email = users.email RETURNING id`, [email])).rows[0];
    await client.query(`INSERT INTO staff_members (user_id, staff_role) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET staff_role = $2`, [u.id, role]);
    console.log(`${email} is now ${role}`);
  }
} finally {
  await client.end();
}
