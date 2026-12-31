-- ============================================================
-- ZAD — Migration 007: User state (generic per-user key/value sync)
-- Depends on: 002_identity (users)
-- Idempotent: YES
--
-- The app is local-first: every feature keeps its data in a localStorage
-- key (zad_v2, zad_profile, zad_wird_v1, zad_srs_v1, zad_qada_v1, ...).
-- worship_log only covers the daily worship row. user_state stores one row
-- per (user, key) so ANY feature can be backed up and restored on another
-- device without a schema change per feature.
--
--   key                — the localStorage key name (allow-listed by the API)
--   value              — the JSON value; NULL when the key was deleted
--   deleted            — tombstone, so deletions propagate to other devices
--   client_updated_at  — when the device last changed it (conflict hint)
--   server_seq         — per-user monotonic sequence for delta pulls
-- ============================================================

CREATE TABLE IF NOT EXISTS user_state (
    user_id            UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    key                TEXT        NOT NULL,
    value              JSONB,
    deleted            BOOLEAN     NOT NULL DEFAULT false,
    client_updated_at  TIMESTAMPTZ,
    server_seq         BIGINT      NOT NULL DEFAULT 0,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, key),
    CONSTRAINT user_state_key_len CHECK (char_length(key) BETWEEN 1 AND 64)
);

CREATE INDEX IF NOT EXISTS idx_user_state_user_seq
    ON user_state (user_id, server_seq);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_user_state_updated_at'
          AND tgrelid = 'user_state'::regclass
    ) THEN
        CREATE TRIGGER trg_user_state_updated_at
        BEFORE UPDATE ON user_state
        FOR EACH ROW EXECUTE FUNCTION fn_set_updated_at();
    END IF;
END;
$$;

INSERT INTO db_migrations (version, name)
VALUES (7, '007_user_state')
ON CONFLICT (version) DO NOTHING;
