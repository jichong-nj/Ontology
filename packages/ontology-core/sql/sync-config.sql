-- 数据同步配置：对象类型/关系类型的全量或增量同步，以及定时调度。
CREATE TABLE IF NOT EXISTS data_sync_config (
  id                 TEXT PRIMARY KEY,
  name               TEXT NOT NULL,
  target_kind        TEXT NOT NULL CHECK (target_kind IN ('object','link')),
  target_api_name    TEXT NOT NULL,
  mode               TEXT NOT NULL CHECK (mode IN ('full','incremental')),
  cursor_column      TEXT,
  cursor_type        TEXT CHECK (cursor_type IN ('number','date','timestamp','text')),
  schedule_kind      TEXT NOT NULL DEFAULT 'interval' CHECK (schedule_kind IN ('interval','cron')),
  interval_seconds   INTEGER NOT NULL DEFAULT 300,
  cron               TEXT,
  batch_size         INTEGER NOT NULL DEFAULT 5000,
  enabled            BOOLEAN NOT NULL DEFAULT true,
  last_run_at        TIMESTAMPTZ,
  last_status        TEXT,
  last_error         TEXT,
  last_read          INTEGER NOT NULL DEFAULT 0,
  last_written       INTEGER NOT NULL DEFAULT 0,
  last_skipped       INTEGER NOT NULL DEFAULT 0,
  last_duration_ms   INTEGER,
  last_cursor        TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_data_sync_config_enabled
  ON data_sync_config(enabled, target_kind, target_api_name);
