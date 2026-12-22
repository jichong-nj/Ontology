-- AIP autocompact: 为已有数据库补齐会话压缩摘要字段。
ALTER TABLE aip_conversation ADD COLUMN IF NOT EXISTS context_summary TEXT;
ALTER TABLE aip_conversation ADD COLUMN IF NOT EXISTS compacted_through_message_id TEXT;
ALTER TABLE aip_conversation ADD COLUMN IF NOT EXISTS compacted_at TIMESTAMPTZ;
