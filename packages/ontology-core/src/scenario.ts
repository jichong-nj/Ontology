// Scenario sandbox: a scenario is an isolated data-space overlay over the main
// Ontology. Object/link type metadata is shared; only instance-level edits are
// stored as an append-only edit log split into ordered, immutable steps.
//
// Effective state at step N:
//   base Ontology + edits from succeeded/running steps with seq <= N
//
// The class deliberately has no dependency on the HTTP layer or on the function
// sandbox. Server/UI compose it with the repository and a scenario-aware sandbox.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { ensureRid } from './rid';
import type { MetadataRepository } from './types';

export interface Scenario {
  id: string;
  name: string;
  description?: string | null;
  status: 'active' | 'merged' | 'archived' | string;
  metricFunction?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  mergedAt?: string | null;
}

export interface ScenarioStep {
  id: string;
  scenarioId: string;
  seq: number;
  parentStepId?: string | null;
  label?: string | null;
  triggerKind: string;
  actionApiName?: string | null;
  actionArgs: Record<string, unknown>;
  status: 'running' | 'succeeded' | 'failed' | string;
  actor: string;
  startedAt: string;
  finishedAt?: string | null;
  error?: string | null;
  editsCount?: number;
}

export interface ScenarioEdit {
  id: number;
  scenarioId: string;
  stepId: string;
  kind: string;
  objectType?: string | null;
  objectRid?: string | null;
  patch?: Record<string, unknown> | null;
  linkType?: string | null;
  sourceRid?: string | null;
  targetRid?: string | null;
  actor: string;
  sourceAction?: string | null;
  createdAt: string;
}

export interface ScenarioCreateInput {
  name: string;
  description?: string;
  metricFunction?: string;
  createdBy?: string;
  expiresInDays?: number;
}

export interface ScenarioStepInput {
  label?: string;
  triggerKind?: string;
  actionApiName?: string;
  actionArgs?: Record<string, unknown>;
  actor?: string;
  parentStepId?: string;
}

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return String(v ?? '');
}

function rowToScenario(r: any): Scenario {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? null,
    status: r.status,
    metricFunction: r.metric_function ?? null,
    createdBy: r.created_by ?? 'local',
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    expiresAt: iso(r.expires_at),
    mergedAt: r.merged_at ? iso(r.merged_at) : null,
  };
}

function rowToStep(r: any): ScenarioStep {
  return {
    id: r.id,
    scenarioId: r.scenario_id,
    seq: Number(r.seq),
    parentStepId: r.parent_step_id ?? null,
    label: r.label ?? null,
    triggerKind: r.trigger_kind ?? 'manual',
    actionApiName: r.action_api_name ?? null,
    actionArgs: r.action_args ?? {},
    status: r.status,
    actor: r.actor ?? 'local',
    startedAt: iso(r.started_at),
    finishedAt: r.finished_at ? iso(r.finished_at) : null,
    error: r.error ?? null,
    editsCount: r.edits_count !== undefined ? Number(r.edits_count) : undefined,
  };
}

function rowToEdit(r: any): ScenarioEdit {
  return {
    id: Number(r.id),
    scenarioId: r.scenario_id,
    stepId: r.step_id,
    kind: r.kind,
    objectType: r.object_type ?? null,
    objectRid: r.object_rid ?? null,
    patch: r.patch ?? null,
    linkType: r.link_type ?? null,
    sourceRid: r.source_rid ?? null,
    targetRid: r.target_rid ?? null,
    actor: r.actor ?? 'local',
    sourceAction: r.source_action ?? null,
    createdAt: iso(r.created_at),
  };
}

function matchesFilter(value: unknown, operator: string, target: unknown): boolean {
  if (operator === 'isNull') return target ? value === null || value === undefined || value === '' : !(value === null || value === undefined || value === '');
  if (value === null || value === undefined) return false;
  const vs = String(value);
  const ts = String(target ?? '');
  switch (operator) {
    case 'eq': return vs === ts;
    case 'neq': return vs !== ts;
    case 'contains': return vs.includes(ts);
    case 'gt': return Number(vs) > Number(ts);
    case 'gte': return Number(vs) >= Number(ts);
    case 'lt': return Number(vs) < Number(ts);
    case 'lte': return Number(vs) <= Number(ts);
    default: return true;
  }
}

export class ScenarioService {
  constructor(
    private readonly pool: Pool,
    private readonly repo: MetadataRepository,
  ) {}

  // ---------- Scenario lifecycle ----------
  async createScenario(input: ScenarioCreateInput): Promise<Scenario> {
    if (!input?.name?.trim()) throw new Error('Scenario 名称必填');
    const id = `scn-${randomUUID()}`;
    const expiresInDays = Math.max(1, Math.min(365, Number(input.expiresInDays) || 31));
    const { rows } = await this.pool.query(
      `INSERT INTO scenario (id, name, description, metric_function, created_by, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + ($6 || ' days')::interval)
       RETURNING *`,
      [id, input.name.trim(), input.description ?? '', input.metricFunction ?? null,
       input.createdBy ?? 'local', String(expiresInDays)],
    );
    return rowToScenario(rows[0]);
  }

  async listScenarios(): Promise<Scenario[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM scenario ORDER BY created_at DESC, id DESC`,
    );
    return rows.map(rowToScenario);
  }

  async getScenario(id: string): Promise<Scenario | null> {
    const { rows } = await this.pool.query(`SELECT * FROM scenario WHERE id=$1`, [id]);
    return rows.length ? rowToScenario(rows[0]) : null;
  }

  async deleteScenario(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM scenario WHERE id=$1`, [id]);
  }

  async updateScenario(id: string, patch: { name?: string; description?: string; status?: string }): Promise<Scenario> {
    const sets: string[] = [];
    const vals: unknown[] = [];
    let i = 1;
    if (patch.name !== undefined) { sets.push(`name=$${i++}`); vals.push(patch.name); }
    if (patch.description !== undefined) { sets.push(`description=$${i++}`); vals.push(patch.description); }
    if (patch.status !== undefined) { sets.push(`status=$${i++}`); vals.push(patch.status); }
    if (!sets.length) return (await this.getScenario(id)) as Scenario;
    sets.push('updated_at=now()');
    vals.push(id);
    const { rows } = await this.pool.query(
      `UPDATE scenario SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`,
      vals,
    );
    if (!rows.length) throw new Error(`Scenario 不存在: ${id}`);
    return rowToScenario(rows[0]);
  }

  // ---------- Steps ----------
  async createStep(scenarioId: string, input: ScenarioStepInput): Promise<ScenarioStep> {
    const id = `st-${randomUUID()}`;
    const seqRes = await this.pool.query(
      `SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM scenario_step WHERE scenario_id=$1`,
      [scenarioId],
    );
    const seq = Number(seqRes.rows[0]?.next_seq ?? 1);
    const { rows } = await this.pool.query(
      `INSERT INTO scenario_step
         (id, scenario_id, seq, parent_step_id, label, trigger_kind, action_api_name, action_args, status, actor)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'running',$9)
       RETURNING *`,
      [id, scenarioId, seq, input.parentStepId ?? null, input.label ?? input.actionApiName ?? `Step ${seq}`,
       input.triggerKind ?? 'manual', input.actionApiName ?? null,
       JSON.stringify(input.actionArgs ?? {}), input.actor ?? 'local'],
    );
    return rowToStep(rows[0]);
  }

  async finishStep(stepId: string, status: 'succeeded' | 'failed', error?: string): Promise<ScenarioStep> {
    await this.pool.query(
      `UPDATE scenario_step SET status=$2, error=$3, finished_at=now() WHERE id=$1`,
      [stepId, status, error ?? null],
    );
    const { rows } = await this.pool.query(
      `SELECT s.*,
              (SELECT count(*)::int FROM scenario_edit e WHERE e.step_id=s.id) AS edits_count
         FROM scenario_step s WHERE s.id=$1`,
      [stepId],
    );
    if (!rows.length) throw new Error(`Step 不存在: ${stepId}`);
    return rowToStep(rows[0]);
  }

  async deleteStepEdits(stepId: string): Promise<void> {
    await this.pool.query(`DELETE FROM scenario_edit WHERE step_id=$1`, [stepId]);
    await this.pool.query(`DELETE FROM scenario_metric_snapshot WHERE step_id=$1`, [stepId]);
  }

  async listSteps(scenarioId: string): Promise<ScenarioStep[]> {
    const { rows } = await this.pool.query(
      `SELECT s.*,
              (SELECT count(*)::int FROM scenario_edit e WHERE e.step_id=s.id) AS edits_count
         FROM scenario_step s
        WHERE s.scenario_id=$1
        ORDER BY s.seq ASC`,
      [scenarioId],
    );
    return rows.map(rowToStep);
  }

  async getStep(stepId: string): Promise<ScenarioStep | null> {
    const { rows } = await this.pool.query(`SELECT * FROM scenario_step WHERE id=$1`, [stepId]);
    return rows.length ? rowToStep(rows[0]) : null;
  }

  // ---------- Edit log ----------
  private async appendEdit(params: {
    scenarioId: string; stepId: string; kind: string;
    objectType?: string; objectRid?: string; patch?: unknown;
    linkType?: string; sourceRid?: string; targetRid?: string;
    actor?: string; sourceAction?: string;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO scenario_edit
         (scenario_id, step_id, kind, object_type, object_rid, patch, link_type, source_rid, target_rid, actor, source_action)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [params.scenarioId, params.stepId, params.kind, params.objectType ?? null,
       params.objectRid ?? null, params.patch === undefined ? null : JSON.stringify(params.patch),
       params.linkType ?? null, params.sourceRid ?? null, params.targetRid ?? null,
       params.actor ?? 'local', params.sourceAction ?? null],
    );
  }

  async stageObjectPatch(scenarioId: string, stepId: string, objectType: string, objectRid: string, patch: unknown, actor = 'local', sourceAction?: string): Promise<void> {
    const rid = ensureRid(objectType, objectRid);
    const base = await this.pool.query(
      `SELECT 1 FROM object_write WHERE object_type=$1 AND object_rid=$2`,
      [objectType, rid],
    );
    // create vs update is informational; effective-state replay and merge both upsert.
    await this.appendEdit({
      scenarioId, stepId, kind: base.rows.length ? 'object_update' : 'object_create',
      objectType, objectRid: rid, patch: patch ?? {}, actor, sourceAction,
    });
  }

  async stageObjectDelete(scenarioId: string, stepId: string, objectType: string, objectRid: string, actor = 'local', sourceAction?: string): Promise<void> {
    const rid = ensureRid(objectType, objectRid);
    await this.appendEdit({
      scenarioId, stepId, kind: 'object_delete', objectType, objectRid: rid, actor, sourceAction,
    });
  }

  async stageLinkAdd(scenarioId: string, stepId: string, linkType: string, sourceRid: string, targetRid: string, actor = 'local', sourceAction?: string): Promise<void> {
    await this.appendEdit({
      scenarioId, stepId, kind: 'link_add', linkType, sourceRid, targetRid, actor, sourceAction,
    });
  }

  async stageLinkRemove(scenarioId: string, stepId: string, linkType: string, sourceRid: string, targetRid: string, actor = 'local', sourceAction?: string): Promise<void> {
    await this.appendEdit({
      scenarioId, stepId, kind: 'link_remove', linkType, sourceRid, targetRid, actor, sourceAction,
    });
  }

  async deleteLinkInstancesForRid(scenarioId: string, stepId: string, objectType: string, objectRid: string, actor = 'local'): Promise<number> {
    const rid = ensureRid(objectType, objectRid);
    const links = await this.repo.listLinkTypes();
    let count = 0;
    for (const lt of links) {
      const rows = await this.listEffectiveLinks(scenarioId, lt.apiName);
      for (const l of rows) {
        if (l.sourceRid === rid || l.targetRid === rid) {
          await this.stageLinkRemove(scenarioId, stepId, lt.apiName, l.sourceRid, l.targetRid, actor, 'delete-object');
          count++;
        }
      }
    }
    return count;
  }

  async getEdits(scenarioId: string, opts: {
    upToStepSeq?: number;
    stepId?: string;
    objectType?: string;
    linkType?: string;
    includeFailed?: boolean;
  } = {}): Promise<ScenarioEdit[]> {
    const where: string[] = ['e.scenario_id=$1'];
    const params: unknown[] = [scenarioId];
    if (opts.stepId) { params.push(opts.stepId); where.push(`e.step_id=$${params.length}`); }
    if (opts.objectType) { params.push(opts.objectType); where.push(`e.object_type=$${params.length}`); }
    if (opts.linkType) { params.push(opts.linkType); where.push(`e.link_type=$${params.length}`); }
    if (!opts.stepId) {
      const statuses = opts.includeFailed ? `('running','succeeded','failed')` : `('running','succeeded')`;
      where.push(`s.status IN ${statuses}`);
    }
    if (opts.upToStepSeq !== undefined) {
      params.push(opts.upToStepSeq);
      where.push(`s.seq <= $${params.length}`);
    }
    const { rows } = await this.pool.query(
      `SELECT e.*
         FROM scenario_edit e
         JOIN scenario_step s ON s.id=e.step_id
        WHERE ${where.join(' AND ')}
        ORDER BY e.id ASC`,
      params,
    );
    return rows.map(rowToEdit);
  }

  // ---------- Effective state ----------
  async listEffectiveObjects(scenarioId: string, objectType: string, asOfStepSeq?: number): Promise<Array<{ objectRid: string; properties: Record<string, unknown> }>> {
    const base = await this.repo.listObjectProperties(objectType);
    const edits = await this.getEdits(scenarioId, { upToStepSeq: asOfStepSeq, objectType });
    const map = new Map<string, Record<string, unknown>>();
    for (const row of base) map.set(row.objectRid, { ...(row.properties ?? {}) });
    for (const e of edits) {
      if (e.kind === 'object_delete') {
        if (e.objectRid) map.delete(e.objectRid);
        continue;
      }
      if ((e.kind === 'object_create' || e.kind === 'object_update') && e.objectRid) {
        map.set(e.objectRid, { ...(map.get(e.objectRid) ?? {}), ...(e.patch ?? {}) });
      }
    }
    return Array.from(map.entries()).map(([objectRid, properties]) => ({ objectRid, properties }));
  }

  async listEffectiveLinks(scenarioId: string, linkType: string, asOfStepSeq?: number, sourceRid?: string): Promise<Array<{ sourceRid: string; targetRid: string }>> {
    const base = await this.repo.listLinkInstances(linkType);
    const edits = await this.getEdits(scenarioId, { upToStepSeq: asOfStepSeq, linkType });
    const map = new Map<string, { sourceRid: string; targetRid: string }>();
    const key = (s: string, t: string) => `${s}\u0000${t}`;
    for (const l of base) map.set(key(l.sourceRid, l.targetRid), { sourceRid: l.sourceRid, targetRid: l.targetRid });
    for (const e of edits) {
      if (!e.sourceRid || !e.targetRid) continue;
      if (e.kind === 'link_remove') map.delete(key(e.sourceRid, e.targetRid));
      else if (e.kind === 'link_add') map.set(key(e.sourceRid, e.targetRid), { sourceRid: e.sourceRid, targetRid: e.targetRid });
    }
    const out = Array.from(map.values());
    return sourceRid ? out.filter((l) => l.sourceRid === sourceRid) : out;
  }

  // Scenario-aware query used by functions and HTTP APIs. Filtering/pagination
  // happen after overlay resolution (never before).
  async listInstances(scenarioId: string, objectType: string, opts: any = {}): Promise<{ data: Array<{ objectRid: string; properties: Record<string, unknown> }>; nextPageToken: string | null }> {
    let rows = await this.listEffectiveObjects(scenarioId, objectType, opts.asOfStepSeq);
    if (Array.isArray(opts.rids) && opts.rids.length) {
      const wanted = new Set(opts.rids.map((r: string) => r.includes(':') ? r : `${objectType}:${r}`));
      rows = rows.filter((r) => wanted.has(r.objectRid));
    }
    if (Array.isArray(opts.filter)) {
      rows = rows.filter((r) => opts.filter.every((f: any) => matchesFilter(r.properties[f.property], f.operator, f.value)));
    }
    if (opts.orderBy) {
      const key = String(opts.orderBy);
      const dir = opts.order === 'desc' ? -1 : 1;
      rows = rows.slice().sort((a, b) => {
        const av: any = a.properties[key]; const bv: any = b.properties[key];
        if (av === bv) return a.objectRid.localeCompare(b.objectRid);
        return (av > bv ? 1 : -1) * dir;
      });
    } else {
      rows = rows.slice().sort((a, b) => a.objectRid.localeCompare(b.objectRid));
    }
    const pageSize = Math.min(Math.max(Number(opts.pageSize) || 100, 1), 1000);
    const offset = Math.max(0, Number(opts.pageToken) || 0);
    const data = rows.slice(offset, offset + pageSize);
    const next = offset + data.length < rows.length ? String(offset + data.length) : null;
    return { data: data.map((x) => ({ objectRid: x.objectRid, properties: x.properties ?? {} })), nextPageToken: next };
  }

  // Per-step object diff. Returns before/after only for changed object rids.
  async diffStep(scenarioId: string, stepSeq: number): Promise<{
    step: ScenarioStep | null;
    objects: Array<{ objectType: string; objectRid: string; kind: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }>;
    edits: ScenarioEdit[];
  }> {
    const steps = await this.listSteps(scenarioId);
    const step = steps.find((s) => s.seq === stepSeq) ?? null;
    if (!step) return { step: null, objects: [], edits: [] };
    const edits = await this.getEdits(scenarioId, { stepId: step.id });
    const types = Array.from(new Set(edits.filter((e) => e.objectType).map((e) => e.objectType as string)));
    const objects: Array<{ objectType: string; objectRid: string; kind: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null }> = [];
    for (const objectType of types) {
      const beforeRows = await this.listEffectiveObjects(scenarioId, objectType, stepSeq - 1);
      const afterRows = await this.listEffectiveObjects(scenarioId, objectType, stepSeq);
      const before = new Map(beforeRows.map((r) => [r.objectRid, r.properties]));
      const after = new Map(afterRows.map((r) => [r.objectRid, r.properties]));
      const rids = new Set<string>([...before.keys(), ...after.keys()]);
      for (const rid of rids) {
        const b = before.get(rid) ?? null;
        const a = after.get(rid) ?? null;
        if (JSON.stringify(b) === JSON.stringify(a)) continue;
        objects.push({
          objectType, objectRid: rid,
          kind: !b ? 'created' : !a ? 'deleted' : 'updated',
          before: b, after: a,
        });
      }
    }
    return { step, objects, edits };
  }

  // ---------- Metrics ----------
  async saveMetric(scenarioId: string, stepId: string | null, functionApiName: string, value: unknown): Promise<void> {
    await this.pool.query(
      `INSERT INTO scenario_metric_snapshot (scenario_id, step_id, function_api_name, value)
       VALUES ($1,$2,$3,$4)`,
      [scenarioId, stepId, functionApiName, JSON.stringify(value)],
    );
  }

  async listMetrics(scenarioId: string, stepId?: string): Promise<Array<{ id: number; scenarioId: string; stepId: string | null; functionApiName: string; value: unknown; createdAt: string }>> {
    const params: unknown[] = [scenarioId];
    let where = 'scenario_id=$1';
    if (stepId) { params.push(stepId); where += ' AND step_id=$2'; }
    const { rows } = await this.pool.query(
      `SELECT * FROM scenario_metric_snapshot WHERE ${where} ORDER BY id ASC`,
      params,
    );
    return rows.map((r) => ({
      id: Number(r.id), scenarioId: r.scenario_id, stepId: r.step_id,
      functionApiName: r.function_api_name, value: r.value, createdAt: iso(r.created_at),
    }));
  }

  async getLatestMetric(scenarioId: string, stepId: string): Promise<any | null> {
    const { rows } = await this.pool.query(
      `SELECT * FROM scenario_metric_snapshot WHERE scenario_id=$1 AND step_id=$2 ORDER BY id DESC LIMIT 1`,
      [scenarioId, stepId],
    );
    return rows.length ? { id: Number(rows[0].id), functionApiName: rows[0].function_api_name, value: rows[0].value, createdAt: iso(rows[0].created_at) } : null;
  }

  // ---------- Branch / merge ----------
  async branchScenario(scenarioId: string, fromStepSeq: number, name?: string): Promise<Scenario> {
    const source = await this.getScenario(scenarioId);
    if (!source) throw new Error(`Scenario 不存在: ${scenarioId}`);
    const newScenario = await this.createScenario({
      name: name || `${source.name} · branch@${fromStepSeq}`,
      description: source.description ?? '',
      metricFunction: source.metricFunction ?? undefined,
      createdBy: source.createdBy,
    });
    const steps = (await this.listSteps(scenarioId)).filter((s) => s.seq <= fromStepSeq);
    const stepIdMap = new Map<string, string>();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const s of steps) {
        const newStepId = `st-${randomUUID()}`;
        stepIdMap.set(s.id, newStepId);
        await client.query(
          `INSERT INTO scenario_step
             (id, scenario_id, seq, parent_step_id, label, trigger_kind, action_api_name, action_args, status, actor, started_at, finished_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [newStepId, newScenario.id, s.seq, s.parentStepId ? stepIdMap.get(s.parentStepId) ?? null : null,
           s.label, s.triggerKind, s.actionApiName, JSON.stringify(s.actionArgs ?? {}), s.status, s.actor,
           s.startedAt, s.finishedAt],
        );
        const edits = await this.getEdits(scenarioId, { stepId: s.id });
        for (const e of edits) {
          await client.query(
            `INSERT INTO scenario_edit
               (scenario_id, step_id, kind, object_type, object_rid, patch, link_type, source_rid, target_rid, actor, source_action)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
            [newScenario.id, newStepId, e.kind, e.objectType, e.objectRid,
             e.patch === null || e.patch === undefined ? null : JSON.stringify(e.patch),
             e.linkType, e.sourceRid, e.targetRid, e.actor, e.sourceAction],
          );
        }
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      await this.deleteScenario(newScenario.id).catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    return newScenario;
  }

  // Basic merge: replay staged edits onto the base repository. This initial
  // implementation does not implement Palantir's auto-rebase/conflict policy.
  async mergeScenario(scenarioId: string, upToStepSeq?: number): Promise<{ scenario: Scenario; applied: number }> {
    const source = await this.getScenario(scenarioId);
    if (!source) throw new Error(`Scenario 不存在: ${scenarioId}`);
    const edits = await this.getEdits(scenarioId, { upToStepSeq });
    let applied = 0;
    for (const e of edits) {
      if ((e.kind === 'object_create' || e.kind === 'object_update') && e.objectType && e.objectRid) {
        await this.repo.writeObjectPatch(e.objectType, e.objectRid, e.patch ?? {}, `merge:${scenarioId}`);
        applied++;
      } else if (e.kind === 'object_delete' && e.objectType && e.objectRid) {
        await (this.repo as any).deleteObjectWrite(e.objectType, e.objectRid);
        applied++;
      } else if (e.kind === 'link_add' && e.linkType && e.sourceRid && e.targetRid) {
        await this.repo.createLinkInstance(e.linkType, e.sourceRid, e.targetRid);
        applied++;
      } else if (e.kind === 'link_remove' && e.linkType && e.sourceRid && e.targetRid) {
        await this.pool.query(
          `DELETE FROM link_instance WHERE link_type=$1 AND source_rid=$2 AND target_rid=$3`,
          [e.linkType, e.sourceRid, e.targetRid],
        );
        applied++;
      }
    }
    const scenario = await this.updateScenario(scenarioId, { status: 'merged' });
    await this.pool.query(`UPDATE scenario SET merged_at=now() WHERE id=$1`, [scenarioId]);
    return { scenario: (await this.getScenario(scenarioId)) ?? scenario, applied };
  }

  // Optional maintenance helper; callers can also implement their own scheduler.
  async cleanupExpired(now = new Date()): Promise<number> {
    const { rowCount } = await this.pool.query(
      `DELETE FROM scenario WHERE status <> 'merged' AND expires_at < $1`,
      [now.toISOString()],
    );
    return rowCount ?? 0;
  }
}
