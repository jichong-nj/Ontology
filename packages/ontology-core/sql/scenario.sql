-- Scenario / Step / Edit sandbox
-- A scenario is a data-space overlay over the main Ontology. Object type and
-- link type definitions are shared; only instance-level edits are staged here.
CREATE TABLE IF NOT EXISTS scenario (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  description     TEXT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged', 'archived')),
  metric_function TEXT,
  created_by      TEXT NOT NULL DEFAULT 'local',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at      TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '31 days',
  merged_at       TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS scenario_step (
  id              TEXT PRIMARY KEY,
  scenario_id     TEXT NOT NULL REFERENCES scenario(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  parent_step_id  TEXT REFERENCES scenario_step(id) ON DELETE SET NULL,
  label           TEXT,
  trigger_kind    TEXT NOT NULL DEFAULT 'manual',
  action_api_name TEXT,
  action_args     JSONB NOT NULL DEFAULT '{}'::jsonb,
  status          TEXT NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'succeeded', 'failed')),
  actor           TEXT NOT NULL DEFAULT 'local',
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ,
  error           TEXT,
  UNIQUE (scenario_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_scenario_step_scenario ON scenario_step(scenario_id, seq);

CREATE TABLE IF NOT EXISTS scenario_edit (
  id              BIGSERIAL PRIMARY KEY,
  scenario_id     TEXT NOT NULL REFERENCES scenario(id) ON DELETE CASCADE,
  step_id         TEXT NOT NULL REFERENCES scenario_step(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL
                  CHECK (kind IN ('object_create', 'object_update', 'object_delete',
                                  'link_add', 'link_remove')),
  object_type     TEXT,
  object_rid      TEXT,
  patch           JSONB,
  link_type       TEXT,
  source_rid      TEXT,
  target_rid      TEXT,
  actor           TEXT NOT NULL DEFAULT 'local',
  source_action   TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scenario_edit_scenario ON scenario_edit(scenario_id, id);
CREATE INDEX IF NOT EXISTS idx_scenario_edit_step ON scenario_edit(step_id, id);
CREATE INDEX IF NOT EXISTS idx_scenario_edit_object ON scenario_edit(scenario_id, object_type, object_rid);

-- Per-step evaluation result snapshot. For the World Cup demo this stores the
-- output of computeWorldCupStandings; generic scenarios can store any query
-- function result configured as the scenario metric.
CREATE TABLE IF NOT EXISTS scenario_metric_snapshot (
  id               BIGSERIAL PRIMARY KEY,
  scenario_id      TEXT NOT NULL REFERENCES scenario(id) ON DELETE CASCADE,
  step_id          TEXT REFERENCES scenario_step(id) ON DELETE CASCADE,
  function_api_name TEXT NOT NULL,
  value            JSONB NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_scenario_metric_scenario ON scenario_metric_snapshot(scenario_id, step_id, id DESC);

CREATE OR REPLACE FUNCTION touch_scenario_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_scenario_updated ON scenario;
CREATE TRIGGER trg_scenario_updated BEFORE UPDATE ON scenario
  FOR EACH ROW EXECUTE FUNCTION touch_scenario_updated_at();
