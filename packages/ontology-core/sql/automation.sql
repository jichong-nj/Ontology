-- 通用自动化（Automation）运行时表。
-- 现有数据库已使用 automation/automation_run/automation_staged_effect/notification；
-- 该文件补齐新环境的建表入口，配合 schema.sql 中的 action_type / ontology_function 使用。
CREATE TABLE IF NOT EXISTS automation (
  api_name             TEXT PRIMARY KEY,
  display_name         TEXT NOT NULL,
  enabled              BOOLEAN NOT NULL DEFAULT true,
  condition_function   TEXT,
  action_api_name      TEXT,
  params               JSONB NOT NULL DEFAULT '{}'::jsonb,
  target_object_type   TEXT NOT NULL,
  version              INTEGER NOT NULL DEFAULT 1,
  trigger              JSONB NOT NULL DEFAULT '{"kind":"schedule","intervalSeconds":60}'::jsonb,
  condition            JSONB,
  effects              JSONB NOT NULL DEFAULT '[]'::jsonb,
  execution            JSONB NOT NULL DEFAULT '{}'::jsonb,
  description          TEXT
);

CREATE INDEX IF NOT EXISTS idx_automation_enabled ON automation(enabled);

CREATE TABLE IF NOT EXISTS automation_run (
  id                  TEXT PRIMARY KEY,
  automation_api_name TEXT NOT NULL,
  trigger_kind        TEXT NOT NULL,
  trigger_context     JSONB NOT NULL DEFAULT '{}'::jsonb,
  status              TEXT NOT NULL,
  matched_count       INTEGER NOT NULL DEFAULT 0,
  effect_results      JSONB NOT NULL DEFAULT '[]'::jsonb,
  error               TEXT,
  chain_id            TEXT,
  depth               INTEGER NOT NULL DEFAULT 0,
  started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at         TIMESTAMPTZ,
  duration_ms         INTEGER
);

CREATE INDEX IF NOT EXISTS idx_automation_run_api ON automation_run(automation_api_name, started_at DESC);

CREATE TABLE IF NOT EXISTS automation_staged_effect (
  id                  TEXT PRIMARY KEY,
  automation_api_name TEXT NOT NULL,
  run_id              TEXT,
  effect              JSONB NOT NULL,
  flagged             JSONB NOT NULL DEFAULT '[]'::jsonb,
  status              TEXT NOT NULL DEFAULT 'pending',
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_staged_effect_status ON automation_staged_effect(status, created_at DESC);

CREATE TABLE IF NOT EXISTS notification (
  id          BIGSERIAL PRIMARY KEY,
  title       TEXT NOT NULL,
  body        TEXT,
  level       TEXT NOT NULL DEFAULT 'info',
  recipient   TEXT,
  source      TEXT,
  run_id      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
