// S4 application definitions. This is deliberately a small config store: an
// application is a JSON document containing pages and widgets. Runtime data
// (objects, functions, actions, scenarios) stays in the existing Ontology APIs.
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export interface ApplicationRecord {
  id: string;
  name: string;
  description?: string | null;
  status: 'draft' | 'published' | string;
  definition: Record<string, any>;
  publishedDefinition?: Record<string, any> | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string | null;
  hasUnpublishedChanges?: boolean;
}

export interface ApplicationInput {
  name: string;
  description?: string;
  createdBy?: string;
  definition?: Record<string, any>;
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v ?? '');
}

function rowToApp(r: any): ApplicationRecord {
  return {
    id: r.id,
    name: r.name,
    description: r.description ?? null,
    status: r.status,
    definition: r.definition ?? {},
    publishedDefinition: r.published_definition ?? null,
    createdBy: r.created_by ?? 'local',
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    publishedAt: r.published_at ? iso(r.published_at) : null,
    hasUnpublishedChanges: !r.published_definition || JSON.stringify(r.definition ?? {}) !== JSON.stringify(r.published_definition),
  };
}

export function defaultApplicationDefinition(): Record<string, any> {
  return {
    version: 1,
    scenarioEnabled: false,
    pages: [
      { id: `page-${randomUUID().slice(0, 8)}`, name: '页面 1', widgets: [] },
    ],
  };
}

export class ApplicationService {
  constructor(private readonly pool: Pool) {}

  async list(): Promise<ApplicationRecord[]> {
    const { rows } = await this.pool.query(`SELECT * FROM application ORDER BY created_at DESC, id DESC`);
    return rows.map(rowToApp);
  }

  async get(id: string): Promise<ApplicationRecord | null> {
    const { rows } = await this.pool.query(`SELECT * FROM application WHERE id=$1`, [id]);
    return rows.length ? rowToApp(rows[0]) : null;
  }

  async create(input: ApplicationInput): Promise<ApplicationRecord> {
    if (!input?.name?.trim()) throw new Error('应用名称必填');
    const id = `app-${randomUUID()}`;
    const def = input.definition ?? defaultApplicationDefinition();
    const { rows } = await this.pool.query(
      `INSERT INTO application (id, name, description, definition, created_by)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [id, input.name.trim(), input.description ?? '', JSON.stringify(def), input.createdBy ?? 'local'],
    );
    return rowToApp(rows[0]);
  }

  async update(id: string, patch: { name?: string; description?: string; definition?: Record<string, any> }): Promise<ApplicationRecord> {
    const sets: string[] = [];
    const vals: unknown[] = [];
    let i = 1;
    if (patch.name !== undefined) { sets.push(`name=$${i++}`); vals.push(patch.name); }
    if (patch.description !== undefined) { sets.push(`description=$${i++}`); vals.push(patch.description); }
    if (patch.definition !== undefined) { sets.push(`definition=$${i++}`); vals.push(JSON.stringify(patch.definition)); }
    if (!sets.length) return (await this.get(id)) as ApplicationRecord;
    sets.push('updated_at=now()');
    vals.push(id);
    const { rows } = await this.pool.query(
      `UPDATE application SET ${sets.join(', ')} WHERE id=$${i} RETURNING *`,
      vals,
    );
    if (!rows.length) throw new Error(`应用不存在: ${id}`);
    return rowToApp(rows[0]);
  }

  async publish(id: string): Promise<ApplicationRecord> {
    const app = await this.get(id);
    if (!app) throw new Error(`应用不存在: ${id}`);
    const { rows } = await this.pool.query(
      `UPDATE application
          SET published_definition = definition,
              status = 'published',
              published_at = now(),
              updated_at = now()
        WHERE id=$1 RETURNING *`,
      [id],
    );
    return rowToApp(rows[0]);
  }

  async delete(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM application WHERE id=$1`, [id]);
  }
}
