-- ============================================================
-- ZAD — Migration 008: Problem reports / feedback
-- Depends on: 002_identity (users)
-- Idempotent: YES
--
-- report.html used to depend on third-party form services that were never
-- configured, so reports were silently lost. They are now stored here.
-- user_id is optional (anonymous reports are allowed) and is detached, not
-- deleted, when the account is removed. ip_hash is a truncated SHA-256 used
-- only for abuse control; the raw IP is never stored.
-- ============================================================

CREATE TABLE IF NOT EXISTS reports (
    id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID        REFERENCES users(id) ON DELETE SET NULL,
    kind         TEXT        NOT NULL DEFAULT 'problem',
    message      TEXT        NOT NULL,
    page         TEXT,
    contact      TEXT,
    details      JSONB       NOT NULL DEFAULT '{}',
    user_agent   TEXT,
    app_version  TEXT,
    ip_hash      TEXT,
    status       TEXT        NOT NULL DEFAULT 'new',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT reports_kind_len    CHECK (char_length(kind) BETWEEN 1 AND 32),
    CONSTRAINT reports_message_len CHECK (char_length(message) BETWEEN 1 AND 5000),
    CONSTRAINT reports_status_chk  CHECK (status IN ('new', 'seen', 'resolved', 'spam'))
);

CREATE INDEX IF NOT EXISTS idx_reports_created
    ON reports (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_reports_status
    ON reports (status, created_at DESC);

INSERT INTO db_migrations (version, name)
VALUES (8, '008_reports')
ON CONFLICT (version) DO NOTHING;
