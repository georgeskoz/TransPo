// Admin portal staff, from the server. Use it to create the FIRST super admin; after that, super admins
// add staff and reset passwords from the portal (Staff page). Staff sign in with email + password only.
//
// Usage (DATABASE_URL=postgres://... in front of each):
//   node scripts/add-staff.mjs <email> [super_admin|admin|reviewer]   add, or change the role; prints a temporary password for new staff
//   node scripts/add-staff.mjs --reset-password <email>                new temporary password (unlocks, signs out); also for a super admin who forgot theirs
//   node scripts/add-staff.mjs --remove <email>                        remove portal access and sign them out
//
// A temporary password is printed once. The person must choose their own at their first sign-in.
// To type the password instead of generating one, set STAFF_PASSWORD=... (12 characters or more).
import { randomBytes, randomInt, scrypt } from 'node:crypto';
import pg from 'pg';

const ROLES = ['super_admin', 'admin', 'reviewer'];
const args = process.argv.slice(2);
const mode = args[0] === '--remove' ? 'remove' : args[0] === '--reset-password' ? 'reset' : 'add';
const email = (mode === 'add' ? args[0] : args[1])?.trim().toLowerCase();
const role = (mode === 'add' ? args[1] : undefined) ?? 'super_admin';
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !ROLES.includes(role)) {
  console.error('Usage: node scripts/add-staff.mjs <email> [super_admin|admin|reviewer]\n       node scripts/add-staff.mjs --reset-password <email>\n       node scripts/add-staff.mjs --remove <email>');
  process.exit(1);
}

// Same format as apps/api/src/staff-password.ts (scrypt N=2^15, r=8, p=3).
const N = 2 ** 15, R = 8, P = 3;
function hashPassword(password) {
  const salt = randomBytes(16);
  return new Promise((ok, fail) => scrypt(password.normalize('NFKC'), salt, 32, { N, r: R, p: P, maxmem: 256 * N * R }, (e, key) =>
    e ? fail(e) : ok(`scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`)));
}
function temporaryPassword() {
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: 16 }, () => abc[randomInt(abc.length)]).join('').match(/.{4}/g).join('-');
}
function newPassword() {
  const typed = process.env.STAFF_PASSWORD;
  if (typed !== undefined && typed.length < 12) { console.error('STAFF_PASSWORD needs 12 characters or more'); process.exit(1); }
  return typed ? { password: typed, generated: false } : { password: temporaryPassword(), generated: true };
}
const show = (pw) => (pw.generated ? `Temporary password (shown once, give it to them privately): ${pw.password}` : 'Password set from STAFF_PASSWORD.');
const signOut = (id) => client.query(`UPDATE auth_sessions SET revoked_at = now() WHERE app_role = 'admin' AND revoked_at IS NULL AND user_id = $1`, [id]);

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const staff = (await client.query(
    `SELECT u.id, s.staff_role FROM users u LEFT JOIN staff_members s ON s.user_id = u.id WHERE lower(u.email) = $1`, [email])).rows[0];
  if (mode === 'remove') {
    if (!staff?.staff_role) { console.log(`${email} was not staff`); process.exit(0); }
    await client.query(`DELETE FROM staff_members WHERE user_id = $1`, [staff.id]);
    await signOut(staff.id);
    console.log(`removed ${email}`);
  } else if (mode === 'reset') {
    if (!staff?.staff_role) { console.error(`${email} is not staff`); process.exit(1); }
    const pw = newPassword();
    await client.query(
      `UPDATE staff_members SET password_hash = $2, password_set_at = now(), password_set_by = NULL, must_change_password = true,
              failed_logins = 0, locked_until = NULL WHERE user_id = $1`, [staff.id, await hashPassword(pw.password)]);
    await signOut(staff.id);
    console.log(`${email}: password reset. ${show(pw)}`);
  } else if (staff?.staff_role) {
    await client.query(`UPDATE staff_members SET staff_role = $2 WHERE user_id = $1`, [staff.id, role]);
    await signOut(staff.id);
    console.log(`${email} is now ${role} (password unchanged; use --reset-password for a new one)`);
  } else {
    const u = (await client.query(
      `INSERT INTO users (email) VALUES ($1) ON CONFLICT ((lower(email))) DO UPDATE SET email = users.email RETURNING id`, [email])).rows[0];
    const pw = newPassword();
    await client.query(
      `INSERT INTO staff_members (user_id, staff_role, password_hash, password_set_at, must_change_password) VALUES ($1, $2, $3, now(), true)`,
      [u.id, role, await hashPassword(pw.password)]);
    console.log(`${email} is now ${role}. ${show(pw)}`);
  }
} finally {
  await client.end();
}
