-- Staff sign in to the admin portal with an email and a password that a super admin gives them.
-- No emailed codes and no "forgot password": only a super admin can set or reset a staff password
-- (or, for the first super admin, scripts/add-staff.mjs on the server).

ALTER TABLE staff_members DROP CONSTRAINT IF EXISTS staff_members_staff_role_check;
ALTER TABLE staff_members ADD CONSTRAINT staff_members_staff_role_check
    CHECK (staff_role IN ('super_admin', 'admin', 'reviewer'));

ALTER TABLE staff_members
    -- scrypt$N$r$p$salt$hash (see apps/api/src/staff-password.ts). NULL: no password yet, cannot sign in.
    ADD COLUMN IF NOT EXISTS password_hash        TEXT,
    ADD COLUMN IF NOT EXISTS password_set_at      TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS password_set_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    -- True after a super admin sets a temporary password: the portal opens only the "choose your password" page.
    ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT true,
    -- Wrong passwords in a row. At 5 the account is locked for 15 minutes; a success or a reset clears it.
    ADD COLUMN IF NOT EXISTS failed_logins        INT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS locked_until         TIMESTAMPTZ;

-- Every portal sign-in attempt: the per-address limit (works across API instances) and an audit trail.
CREATE TABLE IF NOT EXISTS staff_login_attempts (
    id         BIGSERIAL PRIMARY KEY,
    email      TEXT NOT NULL,
    ip         TEXT,
    ok         BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_login_attempts_ip ON staff_login_attempts (ip, created_at);
