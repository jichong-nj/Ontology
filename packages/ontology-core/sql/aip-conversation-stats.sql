-- AIP observability: 会话累计 token/速度/上下文指标。
ALTER TABLE aip_conversation ADD COLUMN IF NOT EXISTS session_stats JSONB NOT NULL DEFAULT '{}'::jsonb;
