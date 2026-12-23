// 数据同步配置：把对象类型/关系类型的全量、增量同步与定时调度统一起来。
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { cronMatches, isCronExpression, PostgresMetadataRepository } from '@ontology/ontology-core';

export type SyncTargetKind = 'object' | 'link';
export type SyncMode = 'full' | 'incremental';
export type SyncCursorType = 'number' | 'date' | 'timestamp' | 'text';
export type SyncScheduleKind = 'interval' | 'cron';

export interface DataSyncConfig {
  id: string;
  name: string;
  targetKind: SyncTargetKind;
  targetApiName: string;
  mode: SyncMode;
  cursorColumn: string | null;
  cursorType: SyncCursorType | null;
  scheduleKind: SyncScheduleKind;
  intervalSeconds: number;
  cron: string | null;
  batchSize: number;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  lastRead: number;
  lastWritten: number;
  lastSkipped: number;
  lastDurationMs: number | null;
  lastCursor: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface SyncRunResult {
  read: number;
  written: number;
  skipped: number;
  elapsedMs: number;
  mode?: string;
  nextCursor?: string | null;
  [key: string]: unknown;
}

export type ObjectSyncRunner = (
  apiName: string,
  schema?: string,
  opts?: {
    mode?: SyncMode;
    cursorColumn?: string;
    cursorType?: SyncCursorType;
    after?: string | null;
    batchSize?: number;
  },
) => Promise<SyncRunResult>;

export type LinkSyncRunner = (apiName: string) => Promise<SyncRunResult>;

function toIso(v: unknown): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}
function rowToConfig(r: any): DataSyncConfig {
  return {
    id: r.id, name: r.name, targetKind: r.target_kind, targetApiName: r.target_api_name,
    mode: r.mode, cursorColumn: r.cursor_column ?? null, cursorType: r.cursor_type ?? null,
    scheduleKind: r.schedule_kind, intervalSeconds: r.interval_seconds, cron: r.cron ?? null,
    batchSize: r.batch_size, enabled: r.enabled,
    lastRunAt: toIso(r.last_run_at), lastStatus: r.last_status ?? null, lastError: r.last_error ?? null,
    lastRead: r.last_read ?? 0, lastWritten: r.last_written ?? 0, lastSkipped: r.last_skipped ?? 0,
    lastDurationMs: r.last_duration_ms ?? null, lastCursor: r.last_cursor ?? null,
    createdAt: toIso(r.created_at) ?? undefined, updatedAt: toIso(r.updated_at) ?? undefined,
  };
}
function inferCursorType(type: string): SyncCursorType {
  if (type === 'integer' || type === 'float') return 'number';
  if (type === 'date') return 'date';
  if (type === 'timestamp') return 'timestamp';
  return 'text';
}

export class DataSyncService {
  private running = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly pool: Pool,
    private readonly repo: PostgresMetadataRepository,
    private readonly runObject: ObjectSyncRunner,
    private readonly runLink: LinkSyncRunner,
  ) {}

  async list(): Promise<DataSyncConfig[]> {
    const { rows } = await this.pool.query('SELECT * FROM data_sync_config ORDER BY created_at DESC');
    return rows.map(rowToConfig);
  }

  async get(id: string): Promise<DataSyncConfig | null> {
    const { rows } = await this.pool.query('SELECT * FROM data_sync_config WHERE id=$1', [id]);
    return rows.length ? rowToConfig(rows[0]) : null;
  }

  private async validate(body: any, existing?: DataSyncConfig | null) {
    const targetKind = (body.targetKind ?? existing?.targetKind) as SyncTargetKind;
    const targetApiName = String(body.targetApiName ?? existing?.targetApiName ?? '').trim();
    const mode = (body.mode ?? existing?.mode ?? 'full') as SyncMode;
    if (!['object', 'link'].includes(targetKind)) throw new Error('targetKind 必须是 object 或 link');
    if (!targetApiName) throw new Error('targetApiName 必填');
    if (!['full', 'incremental'].includes(mode)) throw new Error('mode 必须是 full 或 incremental');

    let cursorColumn = body.cursorColumn ?? existing?.cursorColumn ?? null;
    let cursorType = (body.cursorType ?? existing?.cursorType ?? null) as SyncCursorType | null;
    if (targetKind === 'link') {
      if (mode !== 'full') throw new Error('关系类型当前只支持全量同步（mode=full）');
      cursorColumn = null;
      cursorType = null;
      if (!(await this.repo.getLinkType(targetApiName))) throw new Error(`关系类型不存在: ${targetApiName}`);
    } else {
      const ot = await this.repo.getObjectType(targetApiName);
      if (!ot) throw new Error(`对象类型不存在: ${targetApiName}`);
      if (!ot.sourceConnectionId || !ot.sourceTable) throw new Error(`对象类型 ${targetApiName} 未绑定源表`);
      if (mode === 'incremental') {
        cursorColumn = String(cursorColumn || '').trim();
        if (!cursorColumn) throw new Error('增量同步必须配置 cursorColumn');
        const prop = (ot.properties || []).find((p: any) => p.sourceMapping?.column === cursorColumn);
        if (!cursorType) cursorType = inferCursorType(String(prop?.type ?? 'string'));
      } else {
        cursorColumn = null;
        cursorType = null;
      }
    }
    const scheduleKind = (body.scheduleKind ?? existing?.scheduleKind ?? 'interval') as SyncScheduleKind;
    if (!['interval', 'cron'].includes(scheduleKind)) throw new Error('scheduleKind 必须是 interval 或 cron');
    const intervalSeconds = Math.max(5, Number(body.intervalSeconds ?? existing?.intervalSeconds ?? 300) || 300);
    const cron = (body.cron ?? existing?.cron ?? '') ? String(body.cron ?? existing?.cron ?? '').trim() : null;
    if (scheduleKind === 'cron') {
      if (!cron || !isCronExpression(cron)) throw new Error('cron 表达式无效（需要 5 字段，如 */10 * * * *）');
    }
    const batchSize = Math.min(Math.max(Number(body.batchSize ?? existing?.batchSize ?? 5000) || 5000, 1), 50000);
    return {
      name: String(body.name ?? existing?.name ?? targetApiName).trim() || targetApiName,
      targetKind, targetApiName, mode, cursorColumn, cursorType,
      scheduleKind, intervalSeconds, cron: scheduleKind === 'cron' ? cron : null,
      batchSize, enabled: body.enabled === undefined ? (existing?.enabled ?? true) : !!body.enabled,
    };
  }

  async create(body: any): Promise<DataSyncConfig> {
    const v = await this.validate(body);
    const id = randomUUID();
    const { rows } = await this.pool.query(
      `INSERT INTO data_sync_config
       (id,name,target_kind,target_api_name,mode,cursor_column,cursor_type,schedule_kind,interval_seconds,cron,batch_size,enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [id, v.name, v.targetKind, v.targetApiName, v.mode, v.cursorColumn, v.cursorType,
       v.scheduleKind, v.intervalSeconds, v.cron, v.batchSize, v.enabled],
    );
    return rowToConfig(rows[0]);
  }

  async update(id: string, body: any): Promise<DataSyncConfig> {
    const existing = await this.get(id);
    if (!existing) throw new Error('同步配置不存在');
    const v = await this.validate(body, existing);
    const resetCursor = v.mode !== existing.mode
      || v.targetKind !== existing.targetKind
      || v.targetApiName !== existing.targetApiName
      || v.cursorColumn !== existing.cursorColumn
      || v.cursorType !== existing.cursorType;
    const { rows } = await this.pool.query(
      `UPDATE data_sync_config SET name=$2, target_kind=$3, target_api_name=$4, mode=$5,
         cursor_column=$6, cursor_type=$7, schedule_kind=$8, interval_seconds=$9, cron=$10,
         batch_size=$11, enabled=$12, last_cursor=CASE WHEN $13 THEN NULL ELSE last_cursor END,
         updated_at=now() WHERE id=$1 RETURNING *`,
      [id, v.name, v.targetKind, v.targetApiName, v.mode, v.cursorColumn, v.cursorType,
       v.scheduleKind, v.intervalSeconds, v.cron, v.batchSize, v.enabled, resetCursor],
    );
    return rowToConfig(rows[0]);
  }

  async remove(id: string): Promise<void> {
    const r = await this.pool.query('DELETE FROM data_sync_config WHERE id=$1', [id]);
    if (!r.rowCount) throw new Error('同步配置不存在');
  }

  private due(cfg: DataSyncConfig, now = new Date()): boolean {
    if (!cfg.enabled) return false;
    const last = cfg.lastRunAt ? new Date(cfg.lastRunAt).getTime() : 0;
    if (cfg.scheduleKind === 'cron') {
      if (!cfg.cron || !cronMatches(cfg.cron, now)) return false;
      return Math.floor(last / 60000) !== Math.floor(now.getTime() / 60000);
    }
    return !last || now.getTime() - last >= Math.max(5, cfg.intervalSeconds) * 1000;
  }

  private async runOne(id: string): Promise<{ ok: boolean; result?: SyncRunResult; error?: string; config: DataSyncConfig }> {
    const cfg = await this.get(id);
    if (!cfg) throw new Error('同步配置不存在');
    if (this.running.has(id)) throw new Error('该同步配置正在运行中');
    this.running.add(id);
    await this.pool.query(
      "UPDATE data_sync_config SET last_run_at=now(), last_status='running', last_error=NULL, updated_at=now() WHERE id=$1",
      [id],
    );
    const started = Date.now();
    try {
      let result: SyncRunResult;
      if (cfg.targetKind === 'object') {
        result = await this.runObject(cfg.targetApiName, undefined, cfg.mode === 'incremental' ? {
          mode: 'incremental', cursorColumn: cfg.cursorColumn ?? undefined,
          cursorType: cfg.cursorType ?? undefined, after: cfg.lastCursor,
          batchSize: cfg.batchSize,
        } : { mode: 'full' });
      } else {
        result = await this.runLink(cfg.targetApiName);
      }
      const nextCursor = cfg.mode === 'incremental' ? (result.nextCursor ?? cfg.lastCursor) : null;
      const relatedLinks = Array.isArray((result as any).relatedLinks) ? (result as any).relatedLinks : [];
      const relatedErrors = relatedLinks
        .filter((x: any) => !x.ok)
        .map((x: any) => `${x.apiName}: ${x.error || '未知错误'}`);
      const warning = relatedErrors.length ? `关联关系重建失败（${relatedErrors.join('; ')}）` : null;
      const { rows } = await this.pool.query(
        `UPDATE data_sync_config SET last_status=$2, last_error=$3,
           last_read=$4, last_written=$5, last_skipped=$6, last_duration_ms=$7,
           last_cursor=$8, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, relatedErrors.length ? 'partial' : 'succeeded', warning,
         result.read ?? 0, result.written ?? 0, result.skipped ?? 0,
         result.elapsedMs ?? (Date.now() - started), nextCursor],
      );
      return {
        ok: relatedErrors.length === 0,
        result,
        ...(warning ? { error: warning } : {}),
        config: rowToConfig(rows[0]),
      };
    } catch (e: any) {
      const { rows } = await this.pool.query(
        `UPDATE data_sync_config SET last_status='failed', last_error=$2,
           last_duration_ms=$3, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, String(e?.message || e), Date.now() - started],
      );
      return { ok: false, error: String(e?.message || e), config: rowToConfig(rows[0]) };
    } finally {
      this.running.delete(id);
    }
  }

  async runNow(id: string) {
    return this.runOne(id);
  }

  async tick(): Promise<void> {
    try {
      const list = await this.list();
      for (const cfg of list) {
        if (!this.due(cfg) || this.running.has(cfg.id)) continue;
        void this.runOne(cfg.id).catch((e: any) => console.warn(`[sync] ${cfg.name} 执行失败: ${e?.message || e}`));
      }
    } catch (e: any) {
      console.warn('[sync] 调度检查失败:', e?.message || e);
    }
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 10_000);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
