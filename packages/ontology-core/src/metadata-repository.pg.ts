// S2 Ontology 内核 — PostgreSQL 实现的 MetadataRepository（邻接表表达图拓扑）
// 统一存储决策见 docs/S0-storage-design.md。真实连接 PostgreSQL（统一单库）。

import {
  MetadataRepository,
  ObjectType,
  LinkType,
  InterfaceDef,
  ActionType,
  OntologyFunction,
  PropertyDef,
  SharedProperty,
  AggregateQueryOptions,
  AggregateQueryRow,
  AutomationRun,
  NotificationItem,
  StagedEffect,
  DerivedSpec,
  parseDerivedSpec,
  AutomationRule,
  AIPAgentConfig,
  AIPProvider,
  AIPModel,
  AIPConversation,
  AIPMessage,
  FunctionSandbox,
  InstanceFilter,
  PatchValidator,
  ValueType,
} from './types';
import { ensureRid } from './rid';
import { emitObjectWrite } from './change-bus';
import { getAutomationContext } from './automation-context';
import { Pool } from 'pg';

export class PostgresMetadataRepository implements MetadataRepository {
  constructor(private pool: Pool) {}

  async listObjectTypes(opts?: { objectTypes?: string[] }): Promise<ObjectType[]> {
    const params: unknown[] = [];
    let where = '';
    if (opts?.objectTypes && opts.objectTypes.length > 0) {
      params.push(opts.objectTypes);
      where = `WHERE api_name = ANY($${params.length})`;
    }
    const { rows } = await this.pool.query(
      `SELECT api_name, display_name, description, properties, source_connection_id, source_table,
              child_table_mappings, title_property,
              version, created_at, updated_at,
              COALESCE((SELECT array_agg(interface_api_name)
                        FROM object_interface WHERE object_api_name = o.api_name), ARRAY[]::text[]) AS implements_interfaces
       FROM object_type o ${where} ORDER BY api_name`,
      params,
    );
    return rows.map((r: any) => ({
      apiName: r.api_name,
      displayName: r.display_name,
      description: r.description,
      properties: r.properties,
      implementsInterfaces: r.implements_interfaces,
      sourceConnectionId: r.source_connection_id ?? undefined,
      sourceTable: r.source_table ?? undefined,
      childTableMappings: r.child_table_mappings ?? undefined,
      titleProperty: r.title_property ?? undefined,
      version: r.version,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  // 对象类型检索：keyword 模糊匹配 apiName/displayName，支持 limit/offset 分页
  async searchObjectTypes(opts?: {
    objectTypes?: string[];
    keyword?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ total: number; items: ObjectType[] }> {
    const params: unknown[] = [];
    const wheres: string[] = [];
    if (opts?.objectTypes && opts.objectTypes.length > 0) {
      params.push(opts.objectTypes);
      wheres.push(`api_name = ANY($${params.length})`);
    }
    const kw = (opts?.keyword ?? '').trim();
    if (kw) {
      params.push(`%${kw}%`);
      wheres.push(`(api_name ILIKE $${params.length} OR display_name ILIKE $${params.length})`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), 500);
    const offset = Math.max(Number(opts?.offset) || 0, 0);
    const { rows: cnt } = await this.pool.query(
      `SELECT count(*)::int AS n FROM object_type ${whereSql}`,
      params,
    );
    const { rows } = await this.pool.query(
      `SELECT api_name, display_name, description, properties, source_connection_id, source_table,
              child_table_mappings, title_property,
              version, created_at, updated_at,
              COALESCE((SELECT array_agg(interface_api_name)
                        FROM object_interface WHERE object_api_name = o.api_name), ARRAY[]::text[]) AS implements_interfaces
       FROM object_type o ${whereSql} ORDER BY api_name
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return {
      total: cnt[0]?.n ?? 0,
      items: rows.map((r: any) => ({
        apiName: r.api_name,
        displayName: r.display_name,
        description: r.description,
        properties: r.properties,
        implementsInterfaces: r.implements_interfaces,
        sourceConnectionId: r.source_connection_id ?? undefined,
        sourceTable: r.source_table ?? undefined,
        childTableMappings: r.child_table_mappings ?? undefined,
        titleProperty: r.title_property ?? undefined,
        version: r.version,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    };
  }

  // 关系类型检索：keyword 模糊匹配 apiName/displayName，支持 limit/offset 分页
  async searchLinkTypes(opts?: {
    keyword?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ total: number; items: LinkType[] }> {
    const params: unknown[] = [];
    const wheres: string[] = [];
    const kw = (opts?.keyword ?? '').trim();
    if (kw) {
      params.push(`%${kw}%`);
      wheres.push(`(api_name ILIKE $1 OR display_name ILIKE $1)`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), 500);
    const offset = Math.max(Number(opts?.offset) || 0, 0);
    const { rows: cnt } = await this.pool.query(
      `SELECT count(*)::int AS n FROM link_type ${whereSql}`,
      params,
    );
    const { rows } = await this.pool.query(
      `SELECT * FROM link_type ${whereSql} ORDER BY api_name
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return {
      total: cnt[0]?.n ?? 0,
      items: rows.map((r: any) => ({
        apiName: r.api_name,
        displayName: r.display_name,
        sourceType: r.source_type,
        targetType: r.target_type,
          sourceCardinality: r.source_cardinality || 'one',
        targetCardinality: r.target_cardinality || 'many',
        primaryKey: r.primary_key || undefined,
        foreignKey: r.foreign_key || undefined,
        pluralName: r.plural_name || undefined,
        visibility: r.visibility || 'Normal',
        instanceSource: r.instance_source,
        version: r.version,
        junctionTable: r.junction_table || undefined,
        sourceColumn: r.source_column || undefined,
        targetColumn: r.target_column || undefined,
      })),
    };
  }

  async getObjectType(apiName: string): Promise<ObjectType | null> {
    const { rows } = await this.pool.query(
      `SELECT api_name, display_name, description, properties, source_connection_id, source_table,
              child_table_mappings, title_property,
              version, created_at, updated_at,
              COALESCE((SELECT array_agg(interface_api_name)
                        FROM object_interface WHERE object_api_name = $1), ARRAY[]::text[]) AS implements_interfaces
       FROM object_type WHERE api_name = $1`,
      [apiName],
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      apiName: r.api_name,
      displayName: r.display_name,
      description: r.description,
      properties: r.properties,
      implementsInterfaces: r.implements_interfaces,
      sourceConnectionId: r.source_connection_id ?? undefined,
      sourceTable: r.source_table ?? undefined,
      childTableMappings: r.child_table_mappings ?? undefined,
      titleProperty: r.title_property ?? undefined,
      version: r.version,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  async createObjectType(def: ObjectType): Promise<void> {
    // version 是 NOT NULL 字段，调用方（前端/API）可能未传，缺省为 1
    const version = def.version ?? 1;
    await this.pool.query(
      `INSERT INTO object_type (api_name, display_name, description, properties, source_connection_id, source_table, child_table_mappings, title_property, version, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now(),now())
       ON CONFLICT (api_name) DO UPDATE SET
         display_name = EXCLUDED.display_name,
         description = EXCLUDED.description,
         properties = EXCLUDED.properties,
         source_connection_id = EXCLUDED.source_connection_id,
         source_table = EXCLUDED.source_table,
         child_table_mappings = EXCLUDED.child_table_mappings,
         title_property = EXCLUDED.title_property,
         version = EXCLUDED.version,
         updated_at = now()`,
      [def.apiName, def.displayName, def.description ?? null, JSON.stringify(def.properties),
       def.sourceConnectionId ?? null, def.sourceTable ?? null,
       def.childTableMappings?.length ? JSON.stringify(def.childTableMappings) : null,
       def.titleProperty ?? null, version],
    );
  }

  async updateObjectType(apiName: string, def: ObjectType): Promise<void> {
    // version 是 NOT NULL 字段，调用方（前端/API）可能未传，缺省为 1
    const version = def.version ?? 1;
    await this.pool.query(
      `UPDATE object_type
         SET display_name=$2, description=$3, properties=$4, source_connection_id=$5, source_table=$6,
             child_table_mappings=$7, title_property=$8, version=$9, updated_at=now()
       WHERE api_name=$1`,
      [apiName, def.displayName, def.description ?? null, JSON.stringify(def.properties),
       def.sourceConnectionId ?? null, def.sourceTable ?? null,
       def.childTableMappings?.length ? JSON.stringify(def.childTableMappings) : null,
       def.titleProperty ?? null, version],
    );
  }

  async deleteObjectType(apiName: string): Promise<void> {
    // 级联清理：删除对象类型前，先清掉引用它的关系类型与接口绑定
    await this.pool.query(`DELETE FROM link_type WHERE source_type=$1 OR target_type=$1`, [apiName]);
    await this.pool.query(`DELETE FROM object_interface WHERE object_api_name=$1`, [apiName]);
    await this.pool.query(`DELETE FROM object_type WHERE api_name=$1`, [apiName]);
  }

  // ---------- 共享属性 ----------
  async listSharedProperties(): Promise<SharedProperty[]> {
    const { rows } = await this.pool.query(`SELECT * FROM shared_property ORDER BY api_name`);
    return rows.map(rowToSharedProperty);
  }

  async getSharedProperty(apiName: string): Promise<SharedProperty | null> {
    const { rows } = await this.pool.query(`SELECT * FROM shared_property WHERE api_name=$1`, [apiName]);
    return rows[0] ? rowToSharedProperty(rows[0]) : null;
  }

  async createSharedProperty(def: SharedProperty): Promise<void> {
    await this.pool.query(
      `INSERT INTO shared_property
         (api_name, display_name, type, description, value_type, allowed_values, unit, format, default_value, version, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,now(),now())`,
      [def.apiName, def.displayName, def.type, def.description ?? null,
       def.valueType ?? null, JSON.stringify(def.allowedValues ?? null), def.unit ?? null,
       def.format ?? null, JSON.stringify(def.defaultValue ?? null)],
    );
  }

  async updateSharedProperty(apiName: string, patch: Partial<SharedProperty>): Promise<void> {
    const cur = await this.getSharedProperty(apiName);
    if (!cur) throw new Error(`SharedProperty not found: ${apiName}`);
    const next: SharedProperty = {
      ...cur,
      ...patch,
      apiName: cur.apiName, // 主键不可变
      version: cur.version + 1,
      updatedAt: new Date().toISOString(),
    };
    await this.pool.query(
      `UPDATE shared_property SET display_name=$2, type=$3, description=$4,
         value_type=$5, allowed_values=$6, unit=$7, format=$8, default_value=$9,
         version=$10, updated_at=now() WHERE api_name=$1`,
      [next.apiName, next.displayName, next.type, next.description ?? null,
       next.valueType ?? null, JSON.stringify(next.allowedValues ?? null), next.unit ?? null,
       next.format ?? null, JSON.stringify(next.defaultValue ?? null), next.version],
    );
    // 编辑一处，回写所有引用方的共享元数据字段（displayName/type/description）。
    // 注意：required 由引用方自行配置，共享侧编辑不覆盖。
    await this.propagateSharedEdit(apiName);
  }

  async deleteSharedProperty(apiName: string): Promise<void> {
    // 解绑所有对象类型的共享引用（不删除对象类型本身）
    const ots = await this.listObjectTypes();
    for (const ot of ots) {
      const dirty = ot.properties.filter((p) => p.sharedRef === apiName);
      if (dirty.length === 0) continue;
      for (const p of ot.properties) {
        if (p.sharedRef === apiName) {
          p.sharedRef = undefined;
          p.overridden = false;
        }
      }
      await this.updateObjectType(ot.apiName, ot);
    }
    await this.pool.query(`DELETE FROM shared_property WHERE api_name=$1`, [apiName]);
  }

  // 编辑共享属性后，把所有引用方未覆盖的字段同步为最新共享基准
  private async propagateSharedEdit(sharedApiName: string): Promise<void> {
    const sp = await this.getSharedProperty(sharedApiName);
    if (!sp) return;
    const ots = await this.listObjectTypes();
    for (const ot of ots) {
      let changed = false;
      for (const p of ot.properties) {
        if (p.sharedRef === sharedApiName && !p.overridden) {
          p.displayName = sp.displayName;
          p.type = sp.type;
          p.description = sp.description;
          p.valueType = sp.valueType;
          p.allowedValues = sp.allowedValues;
          p.unit = sp.unit;
          p.format = sp.format;
          p.defaultValue = sp.defaultValue;
          changed = true;
        }
      }
      if (changed) await this.updateObjectType(ot.apiName, ot);
    }
  }

  // 把对象类型内嵌属性"提升"为共享属性：创建共享定义 + 把该属性改挂为引用
  async convertPropertyToShared(objectType: string, propApiName: string): Promise<void> {
    const ot = await this.getObjectType(objectType);
    if (!ot) throw new Error(`ObjectType not found: ${objectType}`);
    const prop = ot.properties.find((p) => p.apiName === propApiName);
    if (!prop) throw new Error(`Property not found: ${objectType}.${propApiName}`);
    if (prop.derived) throw new Error(`派生属性不可提升为共享属性: ${propApiName}`);
    if (prop.sharedRef) throw new Error(`属性已引用共享属性: ${propApiName}`);
    if (!(await this.getSharedProperty(propApiName))) {
      await this.createSharedProperty({
        apiName: propApiName,
        displayName: prop.displayName,
        type: prop.type,
        description: prop.description,
        valueType: prop.valueType,
        allowedValues: prop.allowedValues,
        unit: prop.unit,
        format: prop.format,
        defaultValue: prop.defaultValue,
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    prop.sharedRef = propApiName;
    prop.overridden = false;
    await this.updateObjectType(objectType, ot);
  }

  // 在某对象类型上应用共享属性（引用）。
  // 引用方自决 required（默认 false），共享侧不再携带 required；仅 displayName 可覆盖。
  async applySharedToObjectType(sharedApiName: string, objectType: string, override?: { displayName?: string; required?: boolean }): Promise<void> {
    const sp = await this.getSharedProperty(sharedApiName);
    if (!sp) throw new Error(`SharedProperty not found: ${sharedApiName}`);
    const ot = await this.getObjectType(objectType);
    if (!ot) throw new Error(`ObjectType not found: ${objectType}`);
    if (ot.properties.some((p) => p.apiName === sharedApiName)) {
      throw new Error(`对象类型已含同名属性: ${sharedApiName}`);
    }
    const overridden = !!(override && override.displayName !== undefined);
    ot.properties.push({
      apiName: sp.apiName,
      displayName: override?.displayName ?? sp.displayName,
      type: sp.type,
      required: override?.required ?? false,
      description: sp.description,
      valueType: sp.valueType,
      allowedValues: sp.allowedValues,
      unit: sp.unit,
      format: sp.format,
      defaultValue: sp.defaultValue,
      sharedRef: sp.apiName,
      overridden,
    });
    await this.updateObjectType(objectType, ot);
  }

  async getExploreConfig(apiName: string): Promise<{ apiName: string; kind: string }[]> {
    const { rows } = await this.pool.query(
      `SELECT COALESCE(explore_config->'charts', '[]'::jsonb) AS charts FROM object_type WHERE api_name=$1`,
      [apiName],
    );
    if (rows.length === 0) return [];
    const charts = rows[0].charts;
    if (!Array.isArray(charts)) return [];
    // 兼容旧数据：纯字符串 -> {apiName, kind:'bar'}
    return charts.map((c: any) =>
      typeof c === 'string'
        ? { apiName: c, kind: 'bar' }
        : { apiName: String(c.apiName), kind: c.kind || 'bar' },
    );
  }

  async saveExploreConfig(apiName: string, charts: { apiName: string; kind: string }[]): Promise<void> {
    // 规范化，保证存的是 [{apiName, kind}]
    const norm = (Array.isArray(charts) ? charts : []).map((c: any) => ({
      apiName: String(c.apiName),
      kind: c.kind || 'bar',
    }));
    await this.pool.query(
      `UPDATE object_type SET explore_config = jsonb_build_object('charts', $2::jsonb), updated_at = now() WHERE api_name=$1`,
      [apiName, JSON.stringify(norm)],
    );
  }

  async listLinkTypes(): Promise<LinkType[]> {
    const { rows } = await this.pool.query(`SELECT * FROM link_type ORDER BY api_name`);
    return rows.map((r: any) => ({
      apiName: r.api_name,
      displayName: r.display_name,
      sourceType: r.source_type,
      targetType: r.target_type,
      sourceCardinality: r.source_cardinality || 'one',
      targetCardinality: r.target_cardinality || 'many',
      primaryKey: r.primary_key || undefined,
      foreignKey: r.foreign_key || undefined,
      pluralName: r.plural_name || undefined,
      visibility: r.visibility || 'Normal',
      instanceSource: r.instance_source,
      version: r.version,
      junctionTable: r.junction_table || undefined,
      sourceColumn: r.source_column || undefined,
      targetColumn: r.target_column || undefined,
    }));
  }

  async deleteLinkType(apiName: string): Promise<void> {
    // 级联清理：先删除该关系类型下的所有关系实例，再删除类型本身
    await this.pool.query(`DELETE FROM link_instance WHERE link_type=$1`, [apiName]);
    await this.pool.query(`DELETE FROM link_type WHERE api_name=$1`, [apiName]);
  }

  async getLinkType(apiName: string): Promise<LinkType | null> {
    const { rows } = await this.pool.query(`SELECT * FROM link_type WHERE api_name=$1`, [apiName]);
    if (!rows.length) return null;
    const r = rows[0];
    return {
      apiName: r.api_name,
      displayName: r.display_name,
      sourceType: r.source_type,
      targetType: r.target_type,
      sourceCardinality: r.source_cardinality || 'one',
      targetCardinality: r.target_cardinality || 'many',
      primaryKey: r.primary_key || undefined,
      foreignKey: r.foreign_key || undefined,
      pluralName: r.plural_name || undefined,
      visibility: r.visibility || 'Normal',
      instanceSource: r.instance_source,
      version: r.version,
      junctionTable: r.junction_table || undefined,
      sourceColumn: r.source_column || undefined,
      targetColumn: r.target_column || undefined,
    };
  }

  async createLinkType(def: LinkType): Promise<void> {
    const sourceCard = def.sourceCardinality ?? 'one';
    const targetCard = def.targetCardinality ?? 'many';
    await this.pool.query(
      `INSERT INTO link_type (api_name, display_name, source_type, target_type, cardinality,
                              source_cardinality, target_cardinality, instance_source, version,
                              junction_table, source_column, target_column)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (api_name) DO NOTHING`,
      [def.apiName, def.displayName, def.sourceType, def.targetType,
       legacyCardinality(sourceCard, targetCard),
       sourceCard, targetCard, def.instanceSource, def.version ?? 1,
       def.junctionTable ?? null, def.sourceColumn ?? null, def.targetColumn ?? null],
    );
  }

  async updateLinkType(apiName: string, patch: Partial<LinkType>): Promise<void> {
    const sets: string[] = [];
    const values: any[] = [];
    let i = 1;
    if (patch.displayName !== undefined) { sets.push(`display_name=$${i++}`); values.push(patch.displayName); }
    if (patch.sourceType !== undefined) { sets.push(`source_type=$${i++}`); values.push(patch.sourceType); }
    if (patch.targetType !== undefined) { sets.push(`target_type=$${i++}`); values.push(patch.targetType); }
    if (patch.sourceCardinality !== undefined) { sets.push(`source_cardinality=$${i++}`); values.push(patch.sourceCardinality); }
    if (patch.targetCardinality !== undefined) { sets.push(`target_cardinality=$${i++}`); values.push(patch.targetCardinality); }
    if (patch.primaryKey !== undefined) { sets.push(`primary_key=$${i++}`); values.push(patch.primaryKey); }
    if (patch.foreignKey !== undefined) { sets.push(`foreign_key=$${i++}`); values.push(patch.foreignKey); }
    if (patch.pluralName !== undefined) { sets.push(`plural_name=$${i++}`); values.push(patch.pluralName); }
    if (patch.visibility !== undefined) { sets.push(`visibility=$${i++}`); values.push(patch.visibility); }
    if (patch.instanceSource !== undefined) { sets.push(`instance_source=$${i++}`); values.push(patch.instanceSource); }
    if (patch.junctionTable !== undefined) { sets.push(`junction_table=$${i++}`); values.push(patch.junctionTable); }
    if (patch.sourceColumn !== undefined) { sets.push(`source_column=$${i++}`); values.push(patch.sourceColumn); }
    if (patch.targetColumn !== undefined) { sets.push(`target_column=$${i++}`); values.push(patch.targetColumn); }
    if (sets.length === 0) return;
    values.push(apiName);
    await this.pool.query(`UPDATE link_type SET ${sets.join(',')} WHERE api_name=$${i}`, values);
    if (patch.sourceCardinality !== undefined || patch.targetCardinality !== undefined) {
      await this.pool.query(
        `UPDATE link_type SET cardinality = CASE
           WHEN source_cardinality='one' AND target_cardinality='one' THEN 'one-to-one'
           WHEN source_cardinality='one' THEN 'one-to-many'
           WHEN target_cardinality='one' THEN 'many-to-one'
           ELSE 'many-to-many' END
         WHERE api_name=$1`,
        [apiName],
      );
    }
  }

  async createLinkInstance(linkType: string, sourceRid: string, targetRid: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO link_instance (link_type, source_rid, target_rid) VALUES ($1,$2,$3)`,
      [linkType, sourceRid, targetRid],
    );
  }

  async listLinkInstances(linkType: string, sourceRid?: string): Promise<{ sourceRid: string; targetRid: string }[]> {
    const params = sourceRid ? [linkType, sourceRid] : [linkType];
    const sql = sourceRid
      ? `SELECT source_rid, target_rid FROM link_instance WHERE link_type=$1 AND source_rid=$2`
      : `SELECT source_rid, target_rid FROM link_instance WHERE link_type=$1`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r: any) => ({ sourceRid: r.source_rid, targetRid: r.target_rid }));
  }

  // 计算一个派生属性的值（当前支持 countLinks：统计某关系类型中以本对象为 source/target 的实例数）。
  // 返回 { value }，非派生属性或无法计算时抛错。
  async computeDerived(
    apiName: string,
    propApiName: string,
    objectRid: string,
    sandbox?: FunctionSandbox,
  ): Promise<{ value: unknown }> {
    // RID 规范化：允许调用方传裸 rid（兼容旧接口），统一补类型前缀后参与匹配
    objectRid = ensureRid(apiName, objectRid);
    const ot = await this.getObjectType(apiName);
    if (!ot) throw new Error(`对象类型不存在: ${apiName}`);
    const prop = ot.properties.find((p: PropertyDef) => p.apiName === propApiName);
    if (!prop) throw new Error(`属性不存在: ${propApiName}`);
    if (!prop.derived) throw new Error(`属性不是派生属性: ${propApiName}`);

    // reducerFn 模式：调用已注册函数（运行时上下文注入 objectRid 与对象类型）
    if (prop.reducerFn) {
      if (!sandbox) throw new Error('派生属性引用函数，但缺少运行时沙箱上下文');
      const fn = await this.getFunction(prop.reducerFn);
      if (!fn) throw new Error(`引用的函数未注册: ${prop.reducerFn}`);
      const result = await sandbox.execute(prop.reducerFn, { objectType: apiName, objectRid, property: propApiName });
      return { value: result };
    }

    const spec: DerivedSpec | null = parseDerivedSpec(prop.reducer);
    if (!spec) throw new Error(`派生属性缺少 reducer 配置: ${propApiName}`);

    if (spec.op === 'countLinks') {
      if (!spec.linkType) throw new Error('countLinks 缺少 linkType');
      const mySide = spec.side ?? 'target';
      const col = mySide === 'source' ? 'source_rid' : 'target_rid';
      // distinct: 按对端对象去重计数（Exact cardinality）
      const sql = spec.distinct
        ? `SELECT COUNT(DISTINCT ${mySide === 'source' ? 'target_rid' : 'source_rid'})::int AS n FROM link_instance WHERE link_type=$1 AND ${col}=$2`
        : `SELECT count(*)::int AS n FROM link_instance WHERE link_type=$1 AND ${col}=$2`;
      const { rows } = await this.pool.query(sql, [spec.linkType, objectRid]);
      return { value: rows[0].n };
    }
    if (spec.op === 'expression') {
      // 第一期不执行表达式，返回配置本身以供展示
      return { value: spec.expr ?? null };
    }
    // avg / sum / min / max / collect 共用「对端属性聚合」逻辑
    if (['avgLinks', 'sumLinks', 'minLinks', 'maxLinks', 'collectLinks'].includes(spec.op)) {
      if (!spec.linkType) throw new Error(`${spec.op} 缺少 linkType`);
      if (!spec.prop) throw new Error(`${spec.op} 缺少 prop（对端对象上聚合的属性 apiName）`);
      const lt = await this.getLinkType(spec.linkType);
      if (!lt) throw new Error(`关系类型不存在: ${spec.linkType}`);
      const mySide = spec.side ?? 'source';
      const col = mySide === 'source' ? 'source_rid' : 'target_rid';
      const otherType = mySide === 'source' ? lt.targetType : lt.sourceType;
      const otherCol = mySide === 'source' ? 'target_rid' : 'source_rid'; // 对端 rid 列

      if (spec.op === 'collectLinks') {
        // 收集对端属性为数组（列表或去重集合）；single: 仅取第一个非空的标量（单链接取标量）
        let sql = `SELECT o.patch->>$2 AS v
                     FROM link_instance li
                     JOIN object_write o
                       ON o.object_type = $4
                      AND o.object_rid = li.${otherCol}
                    WHERE li.link_type=$1 AND ${col}=$3`;
        if (spec.single) {
          // single 模式：取唯一/首个对端对象（按 rid 排序保证可复现），返回其属性标量
          sql += ` ORDER BY li.${otherCol} LIMIT 1`;
        } else {
          if (spec.asSet) sql += ' GROUP BY o.patch->>$2';
          if (spec.limit && spec.limit > 0) sql += ` LIMIT ${Number(spec.limit)}`;
        }
        const { rows } = await this.pool.query(sql, [spec.linkType, spec.prop, objectRid, otherType]);
        if (spec.single) {
          const v = rows.length ? rows[0].v : null;
          return { value: v === '' ? null : v };
        }
        const vals = rows.map((r) => r.v).filter((v) => v !== null && v !== undefined && v !== '');
        return { value: spec.asSet ? Array.from(new Set(vals)) : vals };
      }

      const agg = spec.op === 'avgLinks' ? 'AVG'
        : spec.op === 'sumLinks' ? 'SUM'
        : spec.op === 'minLinks' ? 'MIN'
        : 'MAX';
      const { rows } = await this.pool.query(
        `SELECT COALESCE(${agg}(CAST(o.patch->>$2 AS numeric)), 0)::float AS v
           FROM link_instance li
           JOIN object_write o
             ON o.object_type = $4
            AND o.object_rid = li.${otherCol}
          WHERE li.link_type=$1 AND ${col}=$3`,
        [spec.linkType, spec.prop, objectRid, otherType],
      );
      return { value: rows[0].v ?? 0 };
    }
    throw new Error(`不支持的派生算子: ${spec.op}`);
  }

  async writeObjectPatch(objectType: string, objectRid: string, patch: unknown, actor: string): Promise<void> {
    // RID 规范化：裸 RID 自动补类型前缀（兼容旧调用方/沙箱函数），保证全局唯一。
    const normRid = ensureRid(objectType, objectRid);
    const incoming = (patch ?? {}) as Record<string, unknown>;
    const { rows } = await this.pool.query(
      `SELECT patch FROM object_write WHERE object_type=$1 AND object_rid=$2`,
      [objectType, normRid],
    );
    const before = (rows[0]?.patch ?? null) as Record<string, unknown> | null;
    const merged = { ...(before ?? {}), ...incoming };
    // 写入前校验：交给 validator 校验完整实例（可判断必填字段）；抛错即拒绝写入。
    if (this.patchValidator) {
      await this.patchValidator(objectType, merged, actor, incoming);
    }
    // 每实例一行：存在则合并 patch（修改单个属性不覆盖其他属性），不存在则插入。
    await this.pool.query(
      `INSERT INTO object_write (object_type, object_rid, patch, actor) VALUES ($1,$2,$3,$4)
       ON CONFLICT (object_type, object_rid)
       DO UPDATE SET patch = object_write.patch || EXCLUDED.patch, actor = EXCLUDED.actor`,
      [objectType, normRid, JSON.stringify(incoming), actor],
    );
    // 发布对象写入事件（供事件触发规则/订阅方消费）
    emitObjectWrite({
      objectType,
      objectRid: normRid,
      patch: incoming,
      actor,
      at: Date.now(),
      changeType: before ? 'updated' : 'created',
      beforePatch: before,
      afterPatch: merged,
      chain: getAutomationContext(),
    });
  }

  async clearObjectWrites(objectType: string): Promise<void> {
    await this.pool.query(`DELETE FROM object_write WHERE object_type = $1`, [objectType]);
  }

  async clearLinkInstances(linkType: string): Promise<void> {
    await this.pool.query(`DELETE FROM link_instance WHERE link_type = $1`, [linkType]);
  }

  // ---------- 值类型（Value Types） ----------
  private patchValidator?: PatchValidator;

  setPatchValidator(validator: PatchValidator | null): void {
    this.patchValidator = validator ?? undefined;
  }

  async listValueTypes(): Promise<ValueType[]> {
    const { rows } = await this.pool.query(`SELECT * FROM value_type ORDER BY api_name`);
    return rows.map(rowToValueType);
  }

  async getValueType(apiName: string): Promise<ValueType | null> {
    const { rows } = await this.pool.query(`SELECT * FROM value_type WHERE api_name=$1`, [apiName]);
    return rows.length ? rowToValueType(rows[0]) : null;
  }

  async createValueType(vt: ValueType): Promise<void> {
    await this.pool.query(
      `INSERT INTO value_type (api_name, display_name, base_type, description, allowed_values, constraint_def, failure_message, example, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (api_name) DO NOTHING`,
      [vt.apiName, vt.displayName, vt.baseType, vt.description ?? null,
       JSON.stringify(vt.allowedValues ?? null), JSON.stringify(vt.constraint ?? null),
       vt.failureMessage ?? null, vt.example ?? null, vt.version ?? 1],
    );
  }

  async updateValueType(apiName: string, patch: Partial<ValueType>): Promise<void> {
    const sets: string[] = [];
    const values: any[] = [];
    let i = 1;
    if (patch.displayName !== undefined) { sets.push(`display_name=$${i++}`); values.push(patch.displayName); }
    if (patch.baseType !== undefined) { sets.push(`base_type=$${i++}`); values.push(patch.baseType); }
    if (patch.description !== undefined) { sets.push(`description=$${i++}`); values.push(patch.description); }
    if (patch.allowedValues !== undefined) { sets.push(`allowed_values=$${i++}`); values.push(JSON.stringify(patch.allowedValues)); }
    if (patch.constraint !== undefined) { sets.push(`constraint_def=$${i++}`); values.push(JSON.stringify(patch.constraint)); }
    if (patch.failureMessage !== undefined) { sets.push(`failure_message=$${i++}`); values.push(patch.failureMessage); }
    if (patch.example !== undefined) { sets.push(`example=$${i++}`); values.push(patch.example); }
    if (patch.version !== undefined) { sets.push(`version=$${i++}`); values.push(patch.version); }
    if (!sets.length) return;
    sets.push('updated_at=now()');
    values.push(apiName);
    await this.pool.query(`UPDATE value_type SET ${sets.join(',')} WHERE api_name=$${i}`, values);
  }

  async deleteValueType(apiName: string): Promise<void> {
    await this.pool.query(`DELETE FROM value_type WHERE api_name=$1`, [apiName]);
  }

  // 删除单个对象实例（平台生成型对象用；调用方负责授权与级联）
  async deleteObjectWrite(objectType: string, objectRid: string): Promise<boolean> {
    const normRid = ensureRid(objectType, objectRid);
    const { rows } = await this.pool.query(
      `SELECT patch FROM object_write WHERE object_type=$1 AND object_rid=$2`,
      [objectType, normRid],
    );
    const { rowCount } = await this.pool.query(
      `DELETE FROM object_write WHERE object_type=$1 AND object_rid=$2`,
      [objectType, normRid],
    );
    if ((rowCount ?? 0) > 0) {
      emitObjectWrite({
        objectType, objectRid: normRid, patch: {}, actor: 'delete', at: Date.now(),
        changeType: 'deleted', beforePatch: (rows[0]?.patch ?? null), afterPatch: {},
        chain: getAutomationContext(),
      });
    }
    return (rowCount ?? 0) > 0;
  }

  // 删除以某实例为端点的全部关系边（按 link_type 的两端类型匹配）
  async deleteLinkInstancesForRid(objectType: string, objectRid: string): Promise<number> {
    const { rowCount } = await this.pool.query(
      `DELETE FROM link_instance li
        USING link_type lt
        WHERE lt.api_name = li.link_type
          AND ((lt.source_type = $1 AND li.source_rid = $2)
            OR (lt.target_type = $1 AND li.target_rid = $2))`,
      [objectType, objectRid],
    );
    return rowCount ?? 0;
  }

  async listObjectProperties(
    objectType: string,
  ): Promise<{ objectRid: string; properties: Record<string, unknown> }[]> {
    // 取每个 object_rid 最新一次写入的 patch 作为该实例当前属性
    const { rows } = await this.pool.query(
      `SELECT DISTINCT ON (object_rid) object_rid, patch
         FROM object_write
        WHERE object_type = $1
        ORDER BY object_rid, id DESC`,
      [objectType],
    );
    return rows.map((r: any) => ({ objectRid: r.object_rid, properties: r.patch ?? {} }));
  }

  /**
   * 实例查询（对齐 Palantir 思路）：支持属性级条件过滤 + 游标分页。
   * - filter: 属性过滤条件列表（AND 组合），operator 支持 eq/neq/gt/gte/lt/lte/contains/isNull
   * - pageSize: 每页条数（默认 100，上限 1000）
   * - pageToken: 上一页返回的 nextPageToken（按 object_rid 游标），为空取首页
   * 返回 { data, nextPageToken }，nextPageToken 为 null 表示末页。
   * 安全性：property 名经白名单过滤（仅保留字母数字下划线），值全部参数化。
   */
  async listInstances(
    objectType: string,
    opts?: {
      filter?: InstanceFilter[];
      dateFilter?: { property: string; lastNDays: number };
      relatedFilter?: Array<{ fkProperty: string; targetObjectType: string; filter: InstanceFilter[] }>;
      rids?: string[];
      orderBy?: string;
      order?: 'asc' | 'desc';
      pageSize?: number;
      pageToken?: string;
    },
  ): Promise<{ data: { objectRid: string; properties: Record<string, unknown> }[]; nextPageToken: string | null }> {
    const pageSize = Math.min(Math.max(opts?.pageSize ?? 100, 1), 1000);
    const filter = opts?.filter ?? [];
    const params: unknown[] = [objectType];
    const wheres: string[] = ['object_type = $1'];
    if (opts?.rids?.length) {
      const ph = params.push(opts.rids);
      wheres.push(`object_rid = ANY($${ph}::text[])`);
    }

    filter.forEach((f) => {
      const col = f.property.replace(/[^A-Za-z0-9_]/g, '');
      if (!col) return;
      if (f.operator === 'isNull') {
        wheres.push(`patch->>'${col}' IS ${f.value ? 'NOT ' : ''}NULL`);
        return;
      }
      const ph = `$${params.length + 1}`;
      params.push(String(f.value));
      switch (f.operator) {
        case 'eq':
          wheres.push(`patch->>'${col}' = ${ph}`);
          break;
        case 'neq':
          wheres.push(`patch->>'${col}' <> ${ph}`);
          break;
        case 'gt':
          wheres.push(`(CASE WHEN patch->>'${col}' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (patch->>'${col}')::numeric END) > (${ph})::numeric`);
          break;
        case 'gte':
          wheres.push(`(CASE WHEN patch->>'${col}' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (patch->>'${col}')::numeric END) >= (${ph})::numeric`);
          break;
        case 'lt':
          wheres.push(`(CASE WHEN patch->>'${col}' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (patch->>'${col}')::numeric END) < (${ph})::numeric`);
          break;
        case 'lte':
          wheres.push(`(CASE WHEN patch->>'${col}' ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (patch->>'${col}')::numeric END) <= (${ph})::numeric`);
          break;
        case 'contains':
          wheres.push(`patch->>'${col}' LIKE ${ph}`);
          params[params.length - 1] = `%${String(f.value)}%`;
          break;
        default:
          break;
      }
    });

    // 相对时间窗口
    if (opts?.dateFilter) {
      const p = params.push(opts.dateFilter.property);
      const n = params.push(opts.dateFilter.lastNDays);
      wheres.push(`(patch->>$${p})::timestamptz >= now() - ($${n} || ' days')::interval`);
    }

    // 关联对象过滤（外键 -> 对端对象属性）
    for (const rf of opts?.relatedFilter ?? []) {
      const tp = params.push(rf.targetObjectType);
      const fk = params.push(rf.fkProperty);
      const clauses = buildFilterWhere(rf.filter, 'rt.patch', params);
      wheres.push(
        `EXISTS (SELECT 1 FROM object_write rt
                  WHERE rt.object_type=$${tp}
                    AND rt.patch->>'id' = ow.patch->>$${fk}
                    ${clauses.length ? 'AND ' + clauses.join(' AND ') : ''})`,
      );
    }

    // 排序：属性名白名单校验（按对象类型定义），数值属性按 numeric 排序
    let orderClause = 'object_rid ASC';
    if (opts?.orderBy) {
      if (opts.pageToken) {
        throw new Error('orderBy 暂不支持游标分页；请用 pageSize 限制条数（TopN）');
      }
      const ot = await this.getObjectType(objectType);
      const prop = ot?.properties.find((p) => p.apiName === opts.orderBy);
      if (!prop) throw new Error(`未知排序属性: ${opts.orderBy}`);
      params.push(opts.orderBy);
      const ph = `$${params.length}`;
      const numeric = prop.type === 'integer' || prop.type === 'float';
      const expr = numeric ? `(patch->>${ph})::numeric` : `(patch->>${ph})`;
      const dir = opts.order === 'asc' ? 'ASC' : 'DESC';
      orderClause = `${expr} ${dir} NULLS LAST, object_rid ASC`;
    }

    if (opts?.pageToken) {
      params.push(opts.pageToken);
      wheres.push(`object_rid > $${params.length}`);
    }

    // 多取 1 条判断是否还有下一页（游标式，避免 OFFSET 深翻页与快照一致性问题）
    params.push(pageSize + 1);
    const { rows } = await this.pool.query(
      `SELECT object_rid, patch
         FROM (SELECT DISTINCT ON (object_rid) object_rid, patch
                 FROM object_write ow
                WHERE ${wheres.join(' AND ')}
                ORDER BY object_rid, id DESC) t
        ORDER BY ${orderClause}
        LIMIT $${params.length}`,
      params,
    );

    const hasMore = rows.length > pageSize;
    const page = rows.slice(0, pageSize).map((r: any) => ({
      objectRid: r.object_rid,
      properties: r.patch ?? {},
    }));
    const nextPageToken = hasMore && page.length > 0 ? page[page.length - 1].objectRid : null;
    return { data: page, nextPageToken };
  }

  /**
   * 判断某对象类型的某属性是否为派生属性。
   */
  private async isDerivedProp(objectType: string, property: string): Promise<boolean> {
    const ot = await this.getObjectType(objectType);
    if (!ot) return false;
    const prop = ot.properties.find((p: PropertyDef) => p.apiName === property);
    return !!prop?.derived;
  }

  /**
   * 逐实例计算派生属性值，返回 [value, ...]。用于图表聚合（histogram/aggregate）时
   * 派生属性不落库、需实时计算的场景。
   * reducerFn 模式依赖沙箱，此处不传沙箱，仅支持结构化算子（countLinks 等无需沙箱的算子）。
   */
  private async collectDerivedValues(objectType: string, property: string): Promise<unknown[]> {
    const { rows } = await this.pool.query(
      `SELECT DISTINCT object_rid FROM object_write WHERE object_type = $1 ORDER BY object_rid`,
      [objectType],
    );
    const values: unknown[] = [];
    for (const r of rows) {
      try {
        const { value } = await this.computeDerived(objectType, property, r.object_rid);
        values.push(value);
      } catch {
        // 单个实例计算失败忽略（如缺配置）
      }
    }
    return values;
  }

  /**
   * 按属性分组计数（用于分类属性的条形图）。
   * 取每个实例最新 patch 中的属性值，GROUP BY 计数。
   * 若属性为派生属性，则实时计算各实例派生值后再聚合。
   */
  // Search Around：从对象集（rids 或 filter）沿关系跳到对端对象集
  async searchAround(
    objectType: string,
    opts: {
      rids?: string[];
      filter?: InstanceFilter[];
      linkType: string;
      direction: 'source' | 'target';
      targetFilter?: InstanceFilter[];
      orderBy?: string;
      order?: 'asc' | 'desc';
      pageSize?: number;
      pageToken?: string;
    },
  ): Promise<{ targetObjectType: string; sourceCount: number; linkCount: number; data: any[]; nextPageToken: string | null }> {
    const lt = await this.getLinkType(opts.linkType);
    if (!lt) throw new Error(`关系类型不存在: ${opts.linkType}`);
    if (lt.sourceType !== objectType && lt.targetType !== objectType) {
      throw new Error(`对象类型 ${objectType} 不是关系 ${opts.linkType} 的端点（${lt.sourceType} → ${lt.targetType}）`);
    }
    const targetType = opts.direction === 'source' ? lt.targetType : lt.sourceType;
    let sourceRids: string[] = (opts.rids ?? []).map((r) => ensureRid(objectType, r));
    if (!sourceRids.length) {
      const src = await this.listInstances(objectType, { filter: opts.filter, pageSize: 1000 });
      sourceRids = src.data.map((d) => d.objectRid);
    }
    if (!sourceRids.length) {
      return { targetObjectType: targetType, sourceCount: 0, linkCount: 0, data: [], nextPageToken: null };
    }
    const sourceCol = opts.direction === 'source' ? 'source_rid' : 'target_rid';
    const targetCol = opts.direction === 'source' ? 'target_rid' : 'source_rid';
    const { rows } = await this.pool.query(
      `SELECT DISTINCT ${targetCol} AS rid FROM link_instance WHERE link_type=$1 AND ${sourceCol} = ANY($2::text[])`,
      [opts.linkType, sourceRids],
    );
    const targetRids: string[] = rows.map((r: any) => r.rid);
    const page = await this.listInstances(targetType, {
      rids: targetRids,
      filter: opts.targetFilter,
      orderBy: opts.orderBy,
      order: opts.order,
      pageSize: opts.pageSize ?? 100,
      pageToken: opts.pageToken,
    });
    return { targetObjectType: targetType, sourceCount: sourceRids.length, linkCount: targetRids.length, data: page.data, nextPageToken: page.nextPageToken };
  }

  // 标量聚合（条件评估用）：count/sum/avg/min/max，数值属性按 numeric 统计
  async aggregateScalar(
    objectType: string,
    opts: { aggregation: 'count' | 'sum' | 'avg' | 'min' | 'max'; property?: string },
  ): Promise<number> {
    const { aggregation, property } = opts;
    if (aggregation !== 'count' && !property) throw new Error('聚合需要 property');
    const numeric = `(patch->>$2)::numeric`;
    const sql = aggregation === 'count'
      ? `SELECT count(*)::numeric AS v FROM object_write WHERE object_type=$1`
      : `SELECT ${aggregation}(${numeric}) AS v
           FROM object_write
          WHERE object_type=$1 AND patch->>$2 ~ '^-?[0-9]+(\\.[0-9]+)?$'`;
    const params = aggregation === 'count' ? [objectType] : [objectType, property];
    const { rows } = await this.pool.query(sql, params);
    return Number(rows[0]?.v ?? 0);
  }

  // 增强聚合：过滤 + 指标(count/countDistinct/sum/avg/min/max) + 分组(属性/日期/关联/关系) + 排序/限制
  async aggregateQuery(objectType: string, opts: AggregateQueryOptions, sandbox?: FunctionSandbox): Promise<AggregateQueryRow[]> {
    const ot = await this.getObjectType(objectType);
    if (!ot) throw new Error(`对象类型不存在: ${objectType}`);
    const propSet = new Set(ot.properties.map((p) => p.apiName));
    const params: unknown[] = [objectType];
    const joins: string[] = [];
    const wheres: string[] = [];

    const checkProp = (prop: string | undefined, label = '属性') => {
      if (!prop || !propSet.has(prop)) throw new Error(`${label}不存在: ${objectType}.${prop}`);
    };

    // 派生属性不落库：检测到派生属性参与过滤/分组/指标时走内存回退
    const metaOf = (p?: string) => (p ? ot.properties.find((x) => x.apiName === p) : undefined);
    const derivedUsed = new Set<string>();
    for (const f of opts.filter ?? []) if (metaOf(f.property)?.derived) derivedUsed.add(f.property);
    for (const m of opts.metrics ?? []) if (m.property && metaOf(m.property)?.derived) derivedUsed.add(m.property);
    if (opts.groupBy?.kind === 'property' && metaOf(opts.groupBy.property)?.derived) derivedUsed.add(opts.groupBy.property);
    if (opts.dateFilter && metaOf(opts.dateFilter.property)?.derived) derivedUsed.add(opts.dateFilter.property);
    if (derivedUsed.size) {
      if (opts.groupBy?.kind === 'related' || opts.groupBy?.kind === 'link') {
        throw new Error('派生属性与 related/link 分组暂不支持组合');
      }
      if ((opts.relatedFilter ?? []).length) {
        throw new Error('派生属性与 relatedFilter 暂不支持组合');
      }
      return this.aggregateDerived(objectType, opts, derivedUsed, sandbox);
    }

    // 过滤
    if (opts.filter?.length) wheres.push(...buildFilterWhere(opts.filter, 'latest.patch', params));
    if (opts.dateFilter) {
      checkProp(opts.dateFilter.property, '日期属性');
      const p = params.push(opts.dateFilter.property);
      const n = params.push(opts.dateFilter.lastNDays);
      wheres.push(`(latest.patch->>$${p})::timestamptz >= now() - ($${n} || ' days')::interval`);
    }
    for (const rf of opts.relatedFilter ?? []) {
      checkProp(rf.fkProperty, '外键属性');
      const target = await this.getObjectType(rf.targetObjectType);
      if (!target) throw new Error(`关联对象类型不存在: ${rf.targetObjectType}`);
      const tp = params.push(rf.targetObjectType);
      const fk = params.push(rf.fkProperty);
      const clauses = buildFilterWhere(rf.filter, 'rt.patch', params);
      wheres.push(
        `EXISTS (SELECT 1 FROM object_write rt
                  WHERE rt.object_type=$${tp}
                    AND rt.patch->>'id' = latest.patch->>$${fk}
                    ${clauses.length ? 'AND ' + clauses.join(' AND ') : ''})`,
      );
    }

    // 分组
    let groupExpr = 'NULL::text';
    const g = opts.groupBy;
    if (g?.kind === 'property') {
      checkProp(g.property);
      groupExpr = `latest.patch->>$${params.push(g.property)}`;
    } else if (g?.kind === 'date') {
      checkProp(g.property);
      if (!['day', 'week', 'month'].includes(g.unit)) throw new Error(`不支持的时间粒度: ${g.unit}`);
      const p = params.push(g.property);
      const u = params.push(g.unit);
      groupExpr = `to_char(date_trunc($${u}::text, (latest.patch->>$${p})::timestamptz), 'YYYY-MM-DD"T"HH24:MI:SS')`;
    } else if (g?.kind === 'related') {
      checkProp(g.fkProperty, '外键属性');
      const target = await this.getObjectType(g.targetObjectType);
      if (!target) throw new Error(`关联对象类型不存在: ${g.targetObjectType}`);
      if (!target.properties.some((p) => p.apiName === g.targetProperty)) {
        throw new Error(`关联属性不存在: ${g.targetObjectType}.${g.targetProperty}`);
      }
      const tt = params.push(g.targetObjectType);
      const fk = params.push(g.fkProperty);
      const tp = params.push(g.targetProperty);
      joins.push(`LEFT JOIN object_write rt2 ON rt2.object_type=$${tt} AND rt2.patch->>'id' = latest.patch->>$${fk}`);
      groupExpr = `rt2.patch->>$${tp}`;
    } else if (g?.kind === 'link') {
      const lt = await this.getLinkType(g.linkType);
      if (!lt) throw new Error(`关系类型不存在: ${g.linkType}`);
      const targetType = g.direction === 'source' ? lt.targetType : lt.sourceType;
      const l = params.push(g.linkType);
      const tt = params.push(targetType);
      if (g.direction === 'source') {
        joins.push(`LEFT JOIN link_instance li ON li.link_type=$${l} AND li.source_rid=latest.object_rid`);
        joins.push(`LEFT JOIN object_write lt2 ON lt2.object_type=$${tt} AND lt2.object_rid=li.target_rid`);
      } else {
        joins.push(`LEFT JOIN link_instance li ON li.link_type=$${l} AND li.target_rid=latest.object_rid`);
        joins.push(`LEFT JOIN object_write lt2 ON lt2.object_type=$${tt} AND lt2.object_rid=li.source_rid`);
      }
      groupExpr = g.targetProperty ? `lt2.patch->>$${params.push(g.targetProperty)}` : `lt2.patch->>'id'`;
    }

    // 指标
    const metrics = opts.metrics?.length ? opts.metrics : [{ fn: 'count' as const }];
    const selectMetrics = metrics.map((m, i) => {
      const alias = sanitizeAlias(m.alias ?? `${m.fn}_${m.property ?? 'all'}_${i}`);
      let expr: string;
      if (m.fn === 'count') {
        expr = 'count(*)::numeric';
      } else if (m.fn === 'countDistinct') {
        checkProp(m.property);
        expr = `count(DISTINCT latest.patch->>$${params.push(m.property)})::numeric`;
      } else {
        checkProp(m.property);
        const p = params.push(m.property);
        const num = `CASE WHEN latest.patch->>$${p} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (latest.patch->>$${p})::numeric END`;
        expr = `${m.fn}(${num})`;
      }
      return { alias, sql: `${expr} AS "${alias}"` };
    });

    const allowedOrder = new Set(['key', ...selectMetrics.map((m) => m.alias)]);
    const order = opts.orderBy && allowedOrder.has(opts.orderBy) ? opts.orderBy : selectMetrics[0].alias;
    const dir = opts.order === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 1000);
    params.push(limit);

    const sql = `WITH latest AS (SELECT object_rid, patch FROM object_write WHERE object_type=$1)
      SELECT ${groupExpr} AS key, ${selectMetrics.map((m) => m.sql).join(', ')}
        FROM latest ${joins.join(' ')}
       ${wheres.length ? 'WHERE ' + wheres.join(' AND ') : ''}
       GROUP BY 1
       ORDER BY ${order === 'key' ? 'key' : `"${order}"`} ${dir} NULLS LAST
       LIMIT $${params.length}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r: any) => {
      const out: any = { key: r.key };
      for (const m of selectMetrics) out[m.alias] = r[m.alias] === null ? null : Number(r[m.alias]);
      return out;
    });
  }

  // 派生属性参与的聚合：遍历实例现算派生值，再过滤/分组/聚合（数据量大时慎用）
  private async aggregateDerived(
    objectType: string,
    opts: AggregateQueryOptions,
    derivedProps: Set<string>,
    sandbox?: FunctionSandbox,
  ): Promise<AggregateQueryRow[]> {
    const all: Array<{ rid: string; props: Record<string, unknown> }> = [];
    let token: string | undefined;
    do {
      const page = await this.listInstances(objectType, { pageSize: 1000, pageToken: token });
      for (const d of page.data) all.push({ rid: d.objectRid, props: d.properties ?? {} });
      token = page.nextPageToken ?? undefined;
    } while (token);

    const derivedValues = new Map<string, Map<string, unknown>>();
    for (const prop of derivedProps) {
      const m = new Map<string, unknown>();
      for (const row of all) {
        try {
          const { value } = await this.computeDerived(objectType, prop, row.rid, sandbox);
          m.set(row.rid, value);
        } catch { /* 单实例失败忽略 */ }
      }
      derivedValues.set(prop, m);
    }
    const valueOf = (row: { rid: string; props: Record<string, unknown> }, prop: string): unknown =>
      derivedValues.has(prop) ? derivedValues.get(prop)!.get(row.rid) : row.props[prop];

    const cmp = (v: unknown, op: string, target: unknown): boolean => {
      if (op === 'isNull') return target ? v === null || v === undefined : v !== null && v !== undefined;
      if (v === null || v === undefined) return false;
      if (op === 'contains') return String(v).includes(String(target));
      const nv = Number(v), nt = Number(target);
      const numeric = Number.isFinite(nv) && Number.isFinite(nt);
      if (op === 'eq') return numeric ? nv === nt : String(v) === String(target);
      if (op === 'neq') return numeric ? nv !== nt : String(v) !== String(target);
      const l = numeric ? nv : String(v);
      const r = numeric ? nt : String(target);
      if (op === 'gt') return l > r;
      if (op === 'gte') return l >= r;
      if (op === 'lt') return l < r;
      if (op === 'lte') return l <= r;
      return false;
    };

    let rows = all.filter((row) => (opts.filter ?? []).every((f) => cmp(valueOf(row, f.property), f.operator, f.value)));
    if (opts.dateFilter) {
      const cutoff = Date.now() - opts.dateFilter.lastNDays * 86400000;
      rows = rows.filter((row) => {
        const t = Date.parse(String(valueOf(row, opts.dateFilter!.property) ?? ''));
        return Number.isFinite(t) && t >= cutoff;
      });
    }

    const bucket = (v: unknown, unit: 'day' | 'week' | 'month'): string | null => {
      const d = new Date(String(v ?? ''));
      if (Number.isNaN(d.getTime())) return null;
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      if (unit === 'month') return `${y}-${m}-01T00:00:00`;
      if (unit === 'week') {
        const day = (d.getDay() + 6) % 7;
        d.setDate(d.getDate() - day);
      }
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T00:00:00`;
    };

    const groups = new Map<string, Array<{ rid: string; props: Record<string, unknown> }>>();
    for (const row of rows) {
      let key: string | null = null;
      if (opts.groupBy?.kind === 'property') key = String(valueOf(row, opts.groupBy.property) ?? '');
      else if (opts.groupBy?.kind === 'date') key = bucket(valueOf(row, opts.groupBy.property), opts.groupBy.unit);
      groups.set(key ?? '', [...(groups.get(key ?? '') ?? []), row]);
    }
    if (!opts.groupBy) groups.set('', rows);

    const metrics = opts.metrics?.length ? opts.metrics : [{ fn: 'count' as const }];
    const result = [...groups.entries()].map(([key, items]) => {
      const out: AggregateQueryRow = { key: key === '' && !opts.groupBy ? null : key };
      for (const m of metrics) {
        const alias = sanitizeAlias(m.alias ?? `${m.fn}_${m.property ?? 'all'}`);
        if (m.fn === 'count') out[alias] = items.length;
        else {
          const vals = items.map((r) => valueOf(r, m.property!)).filter((v) => v !== null && v !== undefined);
          if (m.fn === 'countDistinct') out[alias] = new Set(vals.map(String)).size;
          else {
            const nums = vals.map(Number).filter((n) => Number.isFinite(n));
            if (!nums.length) out[alias] = null;
            else if (m.fn === 'sum') out[alias] = nums.reduce((a, b) => a + b, 0);
            else if (m.fn === 'avg') out[alias] = nums.reduce((a, b) => a + b, 0) / nums.length;
            else if (m.fn === 'min') out[alias] = Math.min(...nums);
            else out[alias] = Math.max(...nums);
          }
        }
      }
      return out;
    });

    const orderAlias = opts.orderBy ?? sanitizeAlias(`${metrics[0].fn}_${metrics[0].property ?? 'all'}`);
    const dir = opts.order === 'asc' ? 1 : -1;
    result.sort((a, b) => {
      const av = a[orderAlias] ?? a.key, bv = b[orderAlias] ?? b.key;
      const an = Number(av), bn = Number(bv);
      const numeric = Number.isFinite(an) && Number.isFinite(bn);
      return numeric ? (an - bn) * dir : String(av ?? '').localeCompare(String(bv ?? '')) * dir;
    });
    return result.slice(0, Math.min(Math.max(opts.limit ?? 100, 1), 1000));
  }

  async aggregateByProperty(
    objectType: string,
    property: string,
    topN = 20,
  ): Promise<{ key: string; count: number }[]> {
    if (await this.isDerivedProp(objectType, property)) {
      const vals = await this.collectDerivedValues(objectType, property);
      const map = new Map<string, number>();
      for (const v of vals) {
        if (v == null) continue;
        const k = String(v);
        map.set(k, (map.get(k) ?? 0) + 1);
      }
      return [...map.entries()]
        .map(([key, count]) => ({ key, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, topN);
    }
    const col = property.replace(/[^A-Za-z0-9_]/g, '');
    const { rows } = await this.pool.query(
      `SELECT (patch->>$1) AS k, count(*)::int AS n
         FROM (SELECT DISTINCT ON (object_rid) patch
                 FROM object_write WHERE object_type = $2
                ORDER BY object_rid, id DESC) t
        WHERE patch->>$1 IS NOT NULL
        GROUP BY k
        ORDER BY n DESC
        LIMIT $3`,
      [col, objectType, topN],
    );
    return rows.map((r: any) => ({ key: r.k ?? '(空)', count: r.n }));
  }

  /**
   * 数值属性的直方图分桶（用于数值属性的分布图）。
   * 自动计算 min/max，按 bucketCount 等分。
   * 若属性为派生属性，则实时计算各实例派生值后再分桶。
   */
  async histogramByProperty(
    objectType: string,
    property: string,
    bucketCount = 20,
  ): Promise<{ bucket: number; min: number; max: number; count: number }[]> {
    let values: number[] = [];
    if (await this.isDerivedProp(objectType, property)) {
      const raw = await this.collectDerivedValues(objectType, property);
      values = raw.filter((v): v is number => typeof v === 'number' && isFinite(v));
    }
    if (values.length > 0) {
      const mn = Math.min(...values);
      const mx = Math.max(...values);
      if (!isFinite(mn) || !isFinite(mx) || mn === mx) {
        return [{ bucket: 0, min: mn, max: mx, count: values.length }];
      }
      const width = (mx - mn) / bucketCount;
      const buckets: { bucket: number; min: number; max: number; count: number }[] = [];
      for (let i = 0; i < bucketCount; i++) {
        const bMin = mn + i * width;
        const bMax = mn + (i + 1) * width;
        const cnt = values.filter((v) =>
          v >= bMin && (i === bucketCount - 1 ? v <= bMax : v < bMax),
        ).length;
        buckets.push({ bucket: i, min: bMin, max: bMax, count: cnt });
      }
      return buckets;
    }
    const col = property.replace(/[^A-Za-z0-9_]/g, '');
    const { rows: ext } = await this.pool.query(
      `SELECT min((patch->>$1)::numeric) AS mn, max((patch->>$1)::numeric) AS mx
         FROM (SELECT DISTINCT ON (object_rid) patch
                 FROM object_write WHERE object_type = $2
                ORDER BY object_rid, id DESC) t
        WHERE patch->>$1 IS NOT NULL`,
      [col, objectType],
    );
    const mn = parseFloat(ext[0]?.mn ?? '0');
    const mx = parseFloat(ext[0]?.mx ?? '0');
    if (!isFinite(mn) || !isFinite(mx) || mn === mx) {
      return [{ bucket: 0, min: mn, max: mx, count: ext[0]?.mn != null ? 1 : 0 }];
    }
    const width = (mx - mn) / bucketCount;
    const buckets: { bucket: number; min: number; max: number; count: number }[] = [];
    for (let i = 0; i < bucketCount; i++) {
      const bMin = mn + i * width;
      const bMax = mn + (i + 1) * width;
      const { rows: b } = await this.pool.query(
        `SELECT count(*)::int AS n
           FROM (SELECT DISTINCT ON (object_rid) patch
                   FROM object_write WHERE object_type = $2
                  ORDER BY object_rid, id DESC) t
          WHERE (patch->>$1)::numeric >= $3 AND (patch->>$1)::numeric < $4`,
        [col, objectType, bMin, i === bucketCount - 1 ? mx + 1 : bMax],
      );
      buckets.push({ bucket: i, min: bMin, max: bMax, count: b[0]?.n ?? 0 });
    }
    return buckets;
  }

  async listInterfaces(): Promise<InterfaceDef[]> {
    const { rows } = await this.pool.query(`SELECT * FROM interface_def ORDER BY api_name`);
    return rows.map((r: any) => ({
      apiName: r.api_name,
      displayName: r.display_name,
      properties: r.properties,
      methods: r.methods ?? [],
      version: r.version,
    }));
  }

  async setObjectInterface(objectApi: string, interfaceApi: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO object_interface (object_api_name, interface_api_name) VALUES ($1,$2)
       ON CONFLICT DO NOTHING`,
      [objectApi, interfaceApi],
    );
  }

  async bindInterfaceMethod(
    objectApi: string,
    interfaceApi: string,
    methodApi: string,
    functionApi: string,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO interface_method_impl
         (object_api_name, interface_api_name, method_api_name, function_api_name)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (object_api_name, interface_api_name, method_api_name)
       DO UPDATE SET function_api_name = EXCLUDED.function_api_name`,
      [objectApi, interfaceApi, methodApi, functionApi],
    );
  }

  async resolveInterfaceMethod(objectApi: string, interfaceApi: string, methodApi: string): Promise<string | null> {
    const { rows } = await this.pool.query(
      `SELECT function_api_name FROM interface_method_impl
       WHERE object_api_name = $1 AND interface_api_name = $2 AND method_api_name = $3`,
      [objectApi, interfaceApi, methodApi],
    );
    return rows.length ? rows[0].function_api_name : null;
  }

  async getObjectsImplementing(interfaceApi: string): Promise<string[]> {
    const { rows } = await this.pool.query(
      `SELECT object_api_name FROM object_interface WHERE interface_api_name = $1`,
      [interfaceApi],
    );
    return rows.map((r: any) => r.object_api_name);
  }

  async createAction(def: ActionType): Promise<void> {
    const validationRules = def.validationRules ?? [];
    const preconditions = def.preconditions ?? [];
    await this.pool.query(
      `INSERT INTO action_type (api_name, display_name, parameters, validation_rules, preconditions, effect, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (api_name) DO NOTHING`,
      [def.apiName, def.displayName, JSON.stringify(def.parameters ?? []), JSON.stringify(validationRules), JSON.stringify(preconditions), JSON.stringify(def.effect), def.version ?? 1],
    );
  }

  async updateAction(apiName: string, patch: Partial<ActionType>): Promise<void> {
    const sets: string[] = [];
    const vals: any[] = [];
    let i = 1;
    const map: Record<string, string> = {
      displayName: 'display_name', parameters: 'parameters', validationRules: 'validation_rules', preconditions: 'preconditions', effect: 'effect', version: 'version',
    };
    for (const [k, col] of Object.entries(map)) {
      if (k in patch) {
        sets.push(`${col} = $${i++}`);
        const v = (patch as any)[k];
        vals.push(
          k === 'parameters' || k === 'validationRules' || k === 'preconditions' || k === 'effect'
            ? JSON.stringify(v)
            : v,
        );
      }
    }
    if (sets.length === 0) return;
    vals.push(apiName);
    await this.pool.query(`UPDATE action_type SET ${sets.join(', ')} WHERE api_name = $${i}`, vals);
  }

  async deleteAction(apiName: string): Promise<void> {
    await this.pool.query(`DELETE FROM action_type WHERE api_name = $1`, [apiName]);
  }

  async listActions(): Promise<ActionType[]> {
    const { rows } = await this.pool.query(`SELECT * FROM action_type ORDER BY api_name`);
    return rows.map((r) => ({
      apiName: r.api_name,
      displayName: r.display_name ?? r.api_name,
      kind: r.kind,
      parameters: r.parameters,
      validationRules: r.validation_rules,
      preconditions: r.preconditions ?? [],
      effect: r.effect,
      version: r.version,
    }));
  }

  // ---------- 通用列表检索（functions / actions / rules） ----------
  // 表名为内部常量，keyword 对若干列做 ILIKE；返回 total + 分页 items。
  private async searchTable<T>(
    table: string,
    kwCols: string[],
    mapper: (r: any) => T,
    opts?: { keyword?: string; limit?: number; offset?: number },
  ): Promise<{ total: number; items: T[] }> {
    const params: unknown[] = [];
    const wheres: string[] = [];
    const kw = (opts?.keyword ?? '').trim();
    if (kw) {
      params.push(`%${kw}%`);
      const ph = `$${params.length}`;
      wheres.push(`(${kwCols.map((c) => `${c} ILIKE ${ph}`).join(' OR ')})`);
    }
    const whereSql = wheres.length ? `WHERE ${wheres.join(' AND ')}` : '';
    const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), 500);
    const offset = Math.max(Number(opts?.offset) || 0, 0);
    const { rows: cnt } = await this.pool.query(
      `SELECT count(*)::int AS n FROM ${table} ${whereSql}`,
      params,
    );
    const { rows } = await this.pool.query(
      `SELECT * FROM ${table} ${whereSql} ORDER BY api_name
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return { total: cnt[0]?.n ?? 0, items: rows.map(mapper) };
  }

  async searchFunctions(opts?: { keyword?: string; limit?: number; offset?: number }) {
    return this.searchTable('ontology_function', ['api_name', 'display_name'], (r: any) => ({
      apiName: r.api_name,
      displayName: r.display_name ?? r.api_name,
      language: r.language,
      entry: r.entry,
      inputs: r.inputs,
      outputs: r.outputs,
      outputSpec: r.output_spec ?? undefined,
      kind: r.kind ?? 'edit',
      pure: r.pure ?? false,
      description: r.description ?? null,
      body: r.body,
      version: r.version,
    }), opts);
  }

  async searchActions(opts?: { keyword?: string; limit?: number; offset?: number }) {
    return this.searchTable('action_type', ['api_name', 'display_name'], (r: any) => ({
      apiName: r.api_name,
      displayName: r.display_name ?? r.api_name,
      kind: r.kind,
      parameters: r.parameters,
      validationRules: r.validation_rules,
      preconditions: r.preconditions ?? [],
      effect: r.effect,
      version: r.version,
    }), opts);
  }

  async searchRules(opts?: { keyword?: string; limit?: number; offset?: number }) {
    return this.searchTable('automation', ['api_name', 'display_name'], (r: any) => rowToRule(r), opts);
  }

  // 实例检索（用于 alerts 等）：关键字匹配 patch 全文，按 rid 去重取最新 patch
  async searchObjectProperties(
    objectType: string,
    opts?: { keyword?: string; limit?: number; offset?: number },
  ): Promise<{ total: number; items: { objectRid: string; properties: Record<string, unknown> }[] }> {
    const params: unknown[] = [objectType];
    const wheres: string[] = ['object_type = $1'];
    const kw = (opts?.keyword ?? '').trim();
    if (kw) {
      params.push(`%${kw}%`);
      wheres.push(`patch::text ILIKE $${params.length}`);
    }
    const whereSql = wheres.join(' AND ');
    const limit = Math.min(Math.max(Number(opts?.limit) || 100, 1), 500);
    const offset = Math.max(Number(opts?.offset) || 0, 0);
    const { rows: cnt } = await this.pool.query(
      `SELECT count(DISTINCT object_rid)::int AS n FROM object_write WHERE ${whereSql}`,
      params,
    );
    const { rows } = await this.pool.query(
      `SELECT DISTINCT ON (object_rid) object_rid, patch
         FROM object_write
        WHERE ${whereSql}
        ORDER BY object_rid, id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return {
      total: cnt[0]?.n ?? 0,
      items: rows.map((r: any) => ({ objectRid: r.object_rid, properties: r.patch ?? {} })),
    };
  }

  async createFunction(def: OntologyFunction): Promise<void> {
    await this.pool.query(
      `INSERT INTO ontology_function (api_name, display_name, language, entry, inputs, outputs, description, body, version, kind, pure, output_spec)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (api_name) DO NOTHING`,
      [def.apiName, def.displayName, def.language, def.entry, JSON.stringify(def.inputs), JSON.stringify(def.outputs), def.description ?? null, def.body ?? null, def.version ?? 1,
       def.kind ?? 'edit', def.pure ?? (def.kind === 'query'), JSON.stringify(def.outputSpec ?? null)],
    );
  }

  async updateFunction(apiName: string, patch: Partial<OntologyFunction>): Promise<void> {
    const sets: string[] = [];
    const vals: any[] = [];
    let i = 1;
    const map: Record<string, string> = {
      displayName: 'display_name', language: 'language', entry: 'entry',
      inputs: 'inputs', outputs: 'outputs', outputSpec: 'output_spec', kind: 'kind', pure: 'pure',
      description: 'description', body: 'body', version: 'version',
    };
    for (const [k, col] of Object.entries(map)) {
      if (k in patch) {
        sets.push(`${col} = $${i++}`);
        let v = (patch as any)[k];
        if (k === 'inputs' || k === 'outputs' || k === 'outputSpec') v = JSON.stringify(v);
        vals.push(v);
      }
    }
    if (sets.length === 0) return;
    vals.push(apiName);
    await this.pool.query(
      `UPDATE ontology_function SET ${sets.join(', ')} WHERE api_name = $${i}`,
      vals,
    );
  }

  async deleteFunction(apiName: string): Promise<void> {
    await this.pool.query(`DELETE FROM ontology_function WHERE api_name = $1`, [apiName]);
  }

  async listFunctions(): Promise<OntologyFunction[]> {
    const { rows } = await this.pool.query(`SELECT * FROM ontology_function ORDER BY api_name`);
    return rows.map((r) => ({
      apiName: r.api_name,
      displayName: r.display_name ?? r.api_name,
      language: r.language,
      entry: r.entry,
      inputs: r.inputs,
      outputs: r.outputs,
      outputSpec: r.output_spec ?? undefined,
      kind: r.kind ?? 'edit',
      pure: r.pure ?? false,
      description: r.description ?? null,
      body: r.body,
      version: r.version,
    }));
  }

  async getFunction(apiName: string): Promise<OntologyFunction | null> {
    const { rows } = await this.pool.query(`SELECT * FROM ontology_function WHERE api_name = $1`, [apiName]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      apiName: r.api_name,
      displayName: r.display_name ?? r.api_name,
      language: r.language,
      entry: r.entry,
      inputs: r.inputs,
      outputs: r.outputs,
      outputSpec: r.output_spec ?? undefined,
      kind: r.kind ?? 'edit',
      pure: r.pure ?? false,
      description: r.description ?? null,
      body: r.body,
      version: r.version,
    };
  }

  async getAction(apiName: string): Promise<ActionType | null> {
    const { rows } = await this.pool.query(`SELECT * FROM action_type WHERE api_name = $1`, [apiName]);
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      apiName: r.api_name,
      displayName: r.display_name ?? r.api_name,
      kind: r.kind,
      parameters: r.parameters,
      validationRules: r.validation_rules,
      preconditions: r.preconditions ?? [],
      effect: r.effect,
      version: r.version,
    };
  }

  async createRule(def: AutomationRule): Promise<void> {
    await this.pool.query(
      `INSERT INTO automation
        (api_name, display_name, enabled, trigger, condition_function, action_api_name, params, target_object_type, version, condition, effects, execution, description)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT (api_name) DO NOTHING`,
      [def.apiName, def.displayName, def.enabled, JSON.stringify(def.trigger), def.conditionFunction ?? null,
        def.actionApiName ?? null, JSON.stringify(def.params ?? {}), def.targetObjectType ?? '', def.version,
        def.condition ? JSON.stringify(def.condition) : null,
        JSON.stringify(def.effects ?? []), JSON.stringify(def.execution ?? {}), def.description ?? null],
    );
  }

  async listRules(): Promise<AutomationRule[]> {
    const { rows } = await this.pool.query(`SELECT * FROM automation ORDER BY api_name`);
    return rows.map(rowToRule);
  }

  async getRule(apiName: string): Promise<AutomationRule | null> {
    const { rows } = await this.pool.query(`SELECT * FROM automation WHERE api_name = $1`, [apiName]);
    return rows[0] ? rowToRule(rows[0]) : null;
  }

  async updateRule(apiName: string, patch: Partial<AutomationRule>): Promise<void> {
    const current = await this.getRule(apiName);
    if (!current) throw new Error(`自动化规则不存在: ${apiName}`);
    const merged: AutomationRule = {
      ...current,
      ...patch,
      apiName, // 主键不可改
      version: (current.version ?? 1) + 1,
    };
    await this.pool.query(
      `UPDATE automation SET
        display_name = $2, enabled = $3, trigger = $4,
        condition_function = $5, action_api_name = $6, params = $7,
        target_object_type = $8, version = $9, condition = $10,
        effects = $11, execution = $12, description = $13
       WHERE api_name = $1`,
      [apiName, merged.displayName, merged.enabled, JSON.stringify(merged.trigger),
        merged.conditionFunction || null, merged.actionApiName ?? null, JSON.stringify(merged.params ?? {}),
        merged.targetObjectType ?? '', merged.version,
        merged.condition ? JSON.stringify(merged.condition) : null,
        JSON.stringify(merged.effects ?? []), JSON.stringify(merged.execution ?? {}), merged.description ?? null],
    );
  }

  async deleteRule(apiName: string): Promise<void> {
    await this.pool.query(`DELETE FROM automation WHERE api_name = $1`, [apiName]);
  }

  // ---------- Automation 运行历史 ----------
  async createAutomationRun(run: AutomationRun): Promise<void> {
    await this.pool.query(
      `INSERT INTO automation_run
        (id, automation_api_name, trigger_kind, trigger_context, status, matched_count, effect_results, error, chain_id, depth, started_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [run.id, run.automationApiName, run.triggerKind, JSON.stringify(run.triggerContext ?? {}),
       run.status, run.matchedCount, JSON.stringify(run.effectResults ?? []), run.error ?? null,
       run.chainId ?? null, run.depth ?? 0, run.startedAt],
    );
  }

  async finishAutomationRun(id: string, patch: Partial<AutomationRun>): Promise<void> {
    const sets: string[] = [];
    const vals: any[] = [];
    let i = 1;
    const map: Record<string, string> = {
      status: 'status', matchedCount: 'matched_count', effectResults: 'effect_results',
      error: 'error', finishedAt: 'finished_at', durationMs: 'duration_ms', chainId: 'chain_id', depth: 'depth',
    };
    for (const [k, col] of Object.entries(map)) {
      if ((patch as any)[k] !== undefined) {
        sets.push(`${col}=$${i++}`);
        const v = (patch as any)[k];
        vals.push(k === 'effectResults' ? JSON.stringify(v) : v);
      }
    }
    if (!sets.length) return;
    vals.push(id);
    await this.pool.query(`UPDATE automation_run SET ${sets.join(',')} WHERE id=$${i}`, vals);
  }

  async listAutomationRuns(opts?: {
    automationApiName?: string; status?: string; triggerKind?: string; limit?: number; offset?: number;
  }): Promise<AutomationRun[]> {
    const params: unknown[] = [];
    const wheres: string[] = [];
    if (opts?.automationApiName) { params.push(opts.automationApiName); wheres.push(`automation_api_name=$${params.length}`); }
    if (opts?.status) { params.push(opts.status); wheres.push(`status=$${params.length}`); }
    if (opts?.triggerKind) { params.push(opts.triggerKind); wheres.push(`trigger_kind=$${params.length}`); }
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 500);
    params.push(limit);
    params.push(opts?.offset ?? 0);
    const { rows } = await this.pool.query(
      `SELECT * FROM automation_run ${wheres.length ? 'WHERE ' + wheres.join(' AND ') : ''}
        ORDER BY started_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows.map(rowToAutomationRun);
  }

  async getAutomationRun(id: string): Promise<AutomationRun | null> {
    const { rows } = await this.pool.query(`SELECT * FROM automation_run WHERE id=$1`, [id]);
    return rows[0] ? rowToAutomationRun(rows[0]) : null;
  }

  async createStagedEffect(input: {
    automationApiName: string; runId?: string; effect: any;
    flagged: Array<Record<string, unknown>>;
  }): Promise<StagedEffect> {
    const id = `SE-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await this.pool.query(
      `INSERT INTO automation_staged_effect (id, automation_api_name, run_id, effect, flagged)
       VALUES ($1,$2,$3,$4,$5)`,
      [id, input.automationApiName, input.runId ?? null, JSON.stringify(input.effect), JSON.stringify(input.flagged ?? [])],
    );
    const created = await this.getStagedEffect(id);
    return created!;
  }

  async listStagedEffects(status = 'pending'): Promise<StagedEffect[]> {
    const params: unknown[] = [];
    let where = '';
    if (status) { params.push(status); where = `WHERE status=$1`; }
    const { rows } = await this.pool.query(
      `SELECT * FROM automation_staged_effect ${where} ORDER BY created_at DESC LIMIT 200`, params,
    );
    return rows.map(rowToStagedEffect);
  }

  async getStagedEffect(id: string): Promise<StagedEffect | null> {
    const { rows } = await this.pool.query(`SELECT * FROM automation_staged_effect WHERE id=$1`, [id]);
    return rows[0] ? rowToStagedEffect(rows[0]) : null;
  }

  async finishStagedEffect(id: string, status: 'approved' | 'rejected'): Promise<void> {
    await this.pool.query(
      `UPDATE automation_staged_effect SET status=$1, decided_at=now() WHERE id=$2 AND status='pending'`,
      [status, id],
    );
  }

  async createNotification(n: NotificationItem): Promise<void> {
    await this.pool.query(
      `INSERT INTO notification (title, body, level, recipient, source, run_id) VALUES ($1,$2,$3,$4,$5,$6)`,
      [n.title, n.body ?? null, n.level ?? 'info', n.recipient ?? null, n.source ?? null, n.runId ?? null],
    );
  }

  async listNotifications(limit = 50): Promise<NotificationItem[]> {
    const { rows } = await this.pool.query(`SELECT * FROM notification ORDER BY id DESC LIMIT $1`, [limit]);
    return rows.map((r: any) => ({
      id: r.id, title: r.title, body: r.body ?? undefined, level: r.level,
      recipient: r.recipient ?? undefined, source: r.source ?? undefined, runId: r.run_id ?? undefined,
      createdAt: r.created_at,
    }));
  }

  // ---------- AIP Provider / Model / Agent 三层 ----------
  async upsertAIPProvider(p: AIPProvider): Promise<void> {
    await this.pool.query(
      `INSERT INTO aip_provider (id, name, base_url, api_key, protocol, is_default, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6, now(), now())
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, base_url = EXCLUDED.base_url, api_key = EXCLUDED.api_key,
         protocol = EXCLUDED.protocol, is_default = EXCLUDED.is_default, updated_at = now()`,
      [p.id, p.name, p.baseUrl, p.apiKey, p.protocol, p.isDefault ?? false],
    );
  }
  async getAIPProvider(id: string): Promise<AIPProvider | null> {
    const { rows } = await this.pool.query(`SELECT * FROM aip_provider WHERE id = $1`, [id]);
    return rows[0] ? rowToAIPProvider(rows[0]) : null;
  }
  async listAIPProviders(): Promise<AIPProvider[]> {
    const { rows } = await this.pool.query(`SELECT * FROM aip_provider ORDER BY created_at ASC`);
    return rows.map(rowToAIPProvider);
  }
  async deleteAIPProvider(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM aip_provider WHERE id = $1`, [id]);
  }

  async upsertAIPModel(m: AIPModel): Promise<void> {
    await this.pool.query(
      `INSERT INTO aip_model
        (id, provider_id, api_name, display_name, is_reasoning, context_window, max_tokens, extra, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now(), now())
       ON CONFLICT (id) DO UPDATE SET
         provider_id = EXCLUDED.provider_id, api_name = EXCLUDED.api_name,
         display_name = EXCLUDED.display_name, is_reasoning = EXCLUDED.is_reasoning,
         context_window = EXCLUDED.context_window, max_tokens = EXCLUDED.max_tokens,
         extra = EXCLUDED.extra, updated_at = now()`,
      [m.id, m.providerId, m.apiName, m.displayName, m.isReasoning ?? false,
        m.contextWindow ?? null, m.maxTokens ?? null,
        m.extra ? JSON.stringify(m.extra) : null],
    );
  }
  async getAIPModel(id: string): Promise<AIPModel | null> {
    const { rows } = await this.pool.query(`SELECT * FROM aip_model WHERE id = $1`, [id]);
    return rows[0] ? rowToAIPModel(rows[0]) : null;
  }
  async listAIPModels(providerId?: string): Promise<AIPModel[]> {
    const { rows } = providerId
      ? await this.pool.query(`SELECT * FROM aip_model WHERE provider_id = $1 ORDER BY created_at ASC`, [providerId])
      : await this.pool.query(`SELECT * FROM aip_model ORDER BY created_at ASC`);
    return rows.map(rowToAIPModel);
  }
  async deleteAIPModel(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM aip_model WHERE id = $1`, [id]);
  }

  async upsertAIPAgentConfig(cfg: AIPAgentConfig): Promise<void> {
    await this.pool.query(
      `INSERT INTO aip_agent
        (id, display_name, system_prompt, model_scope, default_model_id, temperature, enabled_tools, object_types, max_steps, version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE
       SET display_name = EXCLUDED.display_name,
           system_prompt = EXCLUDED.system_prompt,
           model_scope = EXCLUDED.model_scope,
           default_model_id = EXCLUDED.default_model_id,
           temperature = EXCLUDED.temperature,
           enabled_tools = EXCLUDED.enabled_tools,
           object_types = EXCLUDED.object_types,
           max_steps = EXCLUDED.max_steps,
           version = aip_agent.version + 1,
           updated_at = now()`,
      [cfg.id, cfg.displayName, cfg.systemPrompt, JSON.stringify(cfg.modelScope ?? []),
        cfg.defaultModelId, cfg.temperature, JSON.stringify(cfg.enabledTools ?? []),
        JSON.stringify(cfg.objectTypes ?? []),
        cfg.maxSteps, (cfg.version ?? 1)],
    );
  }

  async deleteAIPAgentConfig(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM aip_agent WHERE id = $1`, [id]);
  }

  async getAIPAgentConfig(id: string): Promise<AIPAgentConfig | null> {
    const { rows } = await this.pool.query(`SELECT * FROM aip_agent WHERE id = $1`, [id]);
    if (rows.length === 0) return null;
    return rowToAIPAgentConfig(rows[0]);
  }

  // ---------- AIP 会话管理 ----------
  async listConversations(agentId: string): Promise<AIPConversation[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM aip_conversation WHERE agent_id = $1 ORDER BY updated_at DESC`,
      [agentId],
    );
    return rows.map(rowToAIPConversation);
  }

  async getConversation(id: string): Promise<AIPConversation | null> {
    const { rows } = await this.pool.query(`SELECT * FROM aip_conversation WHERE id = $1`, [id]);
    if (rows.length === 0) return null;
    return rowToAIPConversation(rows[0]);
  }

  async createConversation(conv: AIPConversation): Promise<void> {
    await this.pool.query(
      `INSERT INTO aip_conversation (id, agent_id, title, created_at, updated_at)
       VALUES ($1,$2,$3,now(),now())`,
      [conv.id, conv.agentId, conv.title || '新会话'],
    );
  }

  async renameConversation(id: string, title: string): Promise<void> {
    await this.pool.query(
      `UPDATE aip_conversation SET title = $2, updated_at = now() WHERE id = $1`,
      [id, title],
    );
  }

  async touchConversation(id: string): Promise<void> {
    await this.pool.query(`UPDATE aip_conversation SET updated_at = now() WHERE id = $1`, [id]);
  }

  /** 保存自动压缩后的较早对话摘要及其覆盖边界。 */
  async setConversationCompaction(id: string, summary: string, throughMessageId: string | null): Promise<void> {
    await this.pool.query(
      `UPDATE aip_conversation
       SET context_summary = $2, compacted_through_message_id = $3, compacted_at = now(), updated_at = now()
       WHERE id = $1`,
      [id, summary, throughMessageId],
    );
  }

  /** 保存 AIP 会话累计 stats（token/速度/上下文）。 */
  async setConversationStats(id: string, stats: Record<string, unknown>): Promise<void> {
    await this.pool.query(
      `UPDATE aip_conversation SET session_stats = $2, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(stats)],
    );
  }

  async deleteConversation(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM aip_conversation WHERE id = $1`, [id]);
  }

  async listMessages(conversationId: string): Promise<AIPMessage[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM aip_message WHERE conversation_id = $1 ORDER BY created_at ASC`,
      [conversationId],
    );
    return rows.map(rowToAIPMessage);
  }

  async appendMessage(msg: AIPMessage): Promise<void> {
    await this.pool.query(
      `INSERT INTO aip_message (id, conversation_id, role, content, timeline, created_at)
       VALUES ($1,$2,$3,$4,$5,now())`,
      [msg.id, msg.conversationId, msg.role, msg.content, JSON.stringify(msg.timeline ?? [])],
    );
    await this.touchConversation(msg.conversationId);
  }
}

// 由源/目标基数推导旧 cardinality 列（兼容旧接口与数据库 NOT NULL 约束）
function legacyCardinality(s: 'one' | 'many', t: 'one' | 'many'): string {
  if (s === 'one' && t === 'one') return 'one-to-one';
  if (s === 'one') return 'one-to-many';
  if (t === 'one') return 'many-to-one';
  return 'many-to-many';
}

function rowToValueType(r: any): ValueType {
  return {
    apiName: r.api_name,
    displayName: r.display_name,
    baseType: r.base_type,
    description: r.description ?? undefined,
    allowedValues: r.allowed_values ?? undefined,
    constraint: r.constraint_def ?? undefined,
    failureMessage: r.failure_message ?? undefined,
    example: r.example ?? undefined,
    version: r.version,
  };
}

function rowToAIPProvider(r: any): AIPProvider {
  return {
    id: r.id,
    name: r.name,
    baseUrl: r.base_url,
    apiKey: r.api_key,
    protocol: r.protocol,
    isDefault: r.is_default,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function rowToAIPModel(r: any): AIPModel {
  return {
    id: r.id,
    providerId: r.provider_id,
    apiName: r.api_name,
    displayName: r.display_name,
    isReasoning: r.is_reasoning,
    contextWindow: r.context_window ?? undefined,
    maxTokens: r.max_tokens ?? undefined,
    extra: r.extra ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function rowToAIPAgentConfig(r: any): AIPAgentConfig {
  return {
    id: r.id,
    displayName: r.display_name,
    systemPrompt: r.system_prompt,
    modelScope: r.model_scope ?? [],
    defaultModelId: r.default_model_id,
    temperature: r.temperature,
    enabledTools: r.enabled_tools ?? [],
    objectTypes: r.object_types ?? [],
    maxSteps: r.max_steps,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function rowToAIPConversation(r: any): AIPConversation {
  return {
    id: r.id,
    agentId: r.agent_id,
    title: r.title,
    contextSummary: r.context_summary ?? null,
    compactedThroughMessageId: r.compacted_through_message_id ?? null,
    compactedAt: r.compacted_at ?? null,
    sessionStats: parseAIPSessionStats(r.session_stats),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
function parseAIPSessionStats(raw: any): any {
  if (!raw) return null;
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return null; }
  }
  if (!parsed || typeof parsed !== 'object' || Object.keys(parsed).length === 0) return null;
  return parsed;
}
function rowToAIPMessage(r: any): AIPMessage {
  let timeline: unknown[] = [];
  try {
    timeline = typeof r.timeline === 'string' ? JSON.parse(r.timeline) : (r.timeline ?? []);
  } catch { /* 容错 */ }
  return {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    timeline,
    createdAt: r.created_at,
  };
}

function rowToStagedEffect(r: any): StagedEffect {
  return {
    id: r.id,
    automationApiName: r.automation_api_name,
    runId: r.run_id ?? undefined,
    effect: r.effect,
    flagged: r.flagged ?? [],
    status: r.status,
    createdAt: r.created_at,
    decidedAt: r.decided_at ?? undefined,
  };
}

function rowToAutomationRun(r: any): AutomationRun {
  return {
    id: r.id,
    automationApiName: r.automation_api_name,
    triggerKind: r.trigger_kind,
    triggerContext: r.trigger_context ?? {},
    status: r.status,
    matchedCount: r.matched_count,
    effectResults: r.effect_results ?? [],
    error: r.error ?? undefined,
    chainId: r.chain_id ?? undefined,
    depth: r.depth ?? 0,
    startedAt: r.started_at,
    finishedAt: r.finished_at ?? undefined,
    durationMs: r.duration_ms ?? undefined,
  };
}

function rowToRule(r: any): AutomationRule {
  return {
    apiName: r.api_name,
    displayName: r.display_name,
    enabled: r.enabled,
    trigger: r.trigger,
    conditionFunction: r.condition_function ?? '',
    condition: r.condition ?? undefined,
    description: r.description ?? undefined,
    effects: r.effects ?? undefined,
    execution: r.execution ?? undefined,
    actionApiName: r.action_api_name ?? '',
    params: r.params,
    targetObjectType: r.target_object_type,
    version: r.version,
  };
}

function rowToSharedProperty(r: any): SharedProperty {
  return {
    apiName: r.api_name,
    displayName: r.display_name,
    type: r.type,
    description: r.description ?? undefined,
    valueType: r.value_type ?? undefined,
    allowedValues: r.allowed_values ?? undefined,
    unit: r.unit ?? undefined,
    format: r.format ?? undefined,
    defaultValue: r.default_value ?? undefined,
    version: r.version,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function sanitizeAlias(alias: string): string {
  const a = String(alias).replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(a) ? a : `m_${a}`;
}

// 生成实例过滤 SQL（patchExpr 如 latest.patch / rt.patch）
function buildFilterWhere(filter: any[], patchExpr: string, params: unknown[]): string[] {
  const where: string[] = [];
  for (const f of filter ?? []) {
    const col = String(f.property ?? '').replace(/[^A-Za-z0-9_]/g, '');
    if (!col) continue;
    const lhs = `${patchExpr}->>'${col}'`;
    if (f.operator === 'isNull') {
      where.push(`${lhs} IS ${f.value ? 'NOT ' : ''}NULL`);
      continue;
    }
    const ph = params.push(String(f.value));
    switch (f.operator) {
      case 'eq': where.push(`${lhs} = $${ph}`); break;
      case 'neq': where.push(`${lhs} <> $${ph}`); break;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte': {
        const op = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[f.operator as 'gt' | 'gte' | 'lt' | 'lte'];
        where.push(`(CASE WHEN ${lhs} ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (${lhs})::numeric END) ${op} ($${ph})::numeric`);
        break;
      }
      case 'contains':
        params[params.length - 1] = `%${String(f.value)}%`;
        where.push(`${lhs} LIKE $${ph}`);
        break;
      default: break;
    }
  }
  return where;
}
