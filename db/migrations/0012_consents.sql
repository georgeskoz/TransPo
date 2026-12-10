-- Sign-up consent, account recovery and contact changes.
--
-- user_consents: one row each time a person accepts a version of a legal document (terms, privacy policy,
-- driver contract). Kept as proof of consent (Quebec Law 25, PIPEDA). Document ids and versions come from
-- packages/client/src/legal.ts; a new version makes the apps ask again.
CREATE TABLE user_consents (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    document     TEXT NOT NULL CHECK (document ~ '^[a-z0-9-]{1,40}$'),
    version      TEXT NOT NULL CHECK (version ~ '^[0-9A-Za-z.-]{1,20}$'),
    app_role     TEXT NOT NULL CHECK (app_role IN ('rider', 'driver', 'admin')),
    locale       TEXT NOT NULL CHECK (locale IN ('fr-CA', 'en-CA')),
    ip           TEXT,
    user_agent   TEXT,
    accepted_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, document, version)
);
CREATE INDEX user_consents_user_idx ON user_consents (user_id, accepted_at DESC);

-- What a code is for. A code sent to add an email or change a phone number is tied to the signed-in user
-- and can never open a session; a recovery code only opens an existing account.
ALTER TABLE otp_challenges
    ADD COLUMN purpose TEXT NOT NULL DEFAULT 'sign_in'
        CHECK (purpose IN ('sign_in', 'recover', 'add_email', 'change_phone', 'confirm')),
    ADD COLUMN user_id UUID REFERENCES users(id) ON DELETE CASCADE;
