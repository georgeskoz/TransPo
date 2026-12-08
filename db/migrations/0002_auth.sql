-- Sign-in and accounts (v0.2)
-- Passwordless sign-in: a one-time code is sent by SMS (riders, drivers) or email (staff).
-- The API issues a short-lived access token (JWT) and a long-lived, rotating refresh token.
-- Only hashes of codes and refresh tokens are stored.

ALTER TABLE users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ;
-- Emails are matched case-insensitively.
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON users (lower(email));

-- Staff accounts. Being in this table is what makes a user an admin; nobody can sign up as one.
CREATE TABLE staff_members (
    user_id     UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    staff_role  TEXT NOT NULL DEFAULT 'admin' CHECK (staff_role IN ('admin', 'reviewer')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE otp_challenges (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    channel      TEXT NOT NULL CHECK (channel IN ('sms', 'email')),
    destination  TEXT NOT NULL,             -- E.164 phone or lower-cased email
    app_role     TEXT NOT NULL CHECK (app_role IN ('rider', 'driver', 'admin')),
    code_hash    TEXT NOT NULL,
    attempts     INT  NOT NULL DEFAULT 0,
    expires_at   TIMESTAMPTZ NOT NULL,
    consumed_at  TIMESTAMPTZ,
    ip           TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX otp_challenges_destination_idx ON otp_challenges (destination, created_at DESC);

-- One row per signed-in device. The refresh token is "<session id>.<secret>"; only a hash of the secret is kept,
-- and it changes on every refresh. Presenting an old secret revokes the session (token theft).
CREATE TABLE auth_sessions (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app_role            TEXT NOT NULL CHECK (app_role IN ('rider', 'driver', 'admin')),
    refresh_hash        TEXT NOT NULL,
    previous_hash       TEXT,
    user_agent          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at          TIMESTAMPTZ NOT NULL,
    revoked_at          TIMESTAMPTZ
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions (user_id) WHERE revoked_at IS NULL;
