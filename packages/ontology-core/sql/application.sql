-- S4 low-code application (Workshop-style) definitions
CREATE TABLE IF NOT EXISTS application (
  id                    TEXT PRIMARY KEY,
  name                  TEXT NOT NULL,
  description           TEXT,
  status                TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  definition            JSONB NOT NULL DEFAULT '{"version":1,"pages":[],"scenarioEnabled":false}'::jsonb,
  published_definition  JSONB,
  created_by            TEXT NOT NULL DEFAULT 'local',
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at          TIMESTAMPTZ
);

CREATE OR REPLACE FUNCTION touch_application_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_application_updated ON application;
CREATE TRIGGER trg_application_updated BEFORE UPDATE ON application
  FOR EACH ROW EXECUTE FUNCTION touch_application_updated_at();
