-- ============================================================
-- ZAD — Migration 006: Hardening for managed / serverless Postgres
-- Depends on: 003_worship, 005_auth
-- Idempotent: YES
--
-- 1. Index for delta sync: every pull / list / MAX(server_seq) filters by
--    user_id and orders by server_seq.
-- 2. rate_limits: database-backed fixed-window counters (in-memory limiters
--    do not work across serverless instances). Buckets hold a hash, never a
--    raw IP or e-mail.
-- 3. Indexes used by the maintenance cleanup job.
-- ============================================================

-- ── 1. Delta-sync index ──────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_worship_log_user_seq
    ON worship_log (user_id, server_seq);

-- ── 2. Rate limits ───────────────────────────────────────────
CREATE TABLE IF NOT EXISTS rate_limits (
    bucket        TEXT        NOT NULL,
    window_start  TIMESTAMPTZ NOT NULL,
    hits          INTEGER     NOT NULL DEFAULT 0,
    expires_at    TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (bucket, window_start)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires
    ON rate_limits (expires_at);

-- ── 3. Cleanup indexes ───────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_login_events_created
    ON login_events (created_at);

CREATE INDEX IF NOT EXISTS idx_sessions_revoked_at
    ON sessions (revoked_at)
    WHERE revoked_at IS NOT NULL;

-- ── 4. Record ────────────────────────────────────────────────
INSERT INTO db_migrations (version, name)
VALUES (6, '006_hardening')
ON CONFLICT (version) DO NOTHING;
