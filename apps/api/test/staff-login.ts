// Test helper: portal staff sign in with email + password (no codes). Gives the staff member at `email`
// a known password and signs in with it. The staff_members row must already exist.
import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { hashPassword } from '../src/staff-password';

export const STAFF_TEST_PASSWORD = 'test-Staff-password-42';
let hash: Promise<string> | undefined;

export async function staffLogin(app: FastifyInstance, db: pg.Pool | pg.Client, email: string) {
  hash ??= hashPassword(STAFF_TEST_PASSWORD);
  await db.query(
    `UPDATE staff_members SET password_hash = $2, must_change_password = false, failed_logins = 0, locked_until = NULL
      WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower($1))`, [email, await hash]);
  // Other tests' wrong passwords from the same test address must not trip the per-address limit.
  await db.query(`DELETE FROM staff_login_attempts WHERE ip = '127.0.0.1' AND NOT ok`);
  return app.inject({ method: 'POST', url: '/v1/auth/staff/login', payload: { email, password: STAFF_TEST_PASSWORD } });
}
