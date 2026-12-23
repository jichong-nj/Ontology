# S1 数据接入与映射 — 接口文档（实现态）

> 更新日期：2026-12-23
> 本文件描述 S1 当前**已实现**的 SDK 与 HTTP 接口；需求/边界见 [S1-data-integration.md](S1-data-integration.md)。

## 1. 包结构

```text
packages/data-integration/src/
├── mapping-model.ts        # SourceConnection / ObjectMapping / FieldMapping / ConnectionMeta
├── mapping-store.pg.ts     # PostgresMappingStore
├── mapping-service.ts      # MappingService
└── index.ts                # 公共导出
```

DDL 在 `packages/ontology-core/sql/schema.sql`（不是 `packages/data-integration/sql`）。

## 2. 当前类型

```ts
interface SourceConnection {
  id: string;
  displayName: string;
  kind: 'database' | 'warehouse' | 'api' | 'file';
  readOnly: true;
  connectionMeta: {
    host?: string; port?: string | number; database?: string;
    user?: string; password?: string; dbType?: 'postgres' | 'mysql'; schema?: string;
  };
  secretRef: string;
  status: 'connected' | 'error' | 'pending';
  createdAt: string; updatedAt: string;
}
```

`ObjectMapping` 仍由 SDK 支持并落 `object_mapping`，但当前对象类型建模的主要映射方式是：

```text
object_type.source_connection_id / source_table
object_type.properties[].sourceMapping
```

所以 `object_mapping` 当前用于兼容/旧接口，主数据源在对象类型定义内。

## 3. PostgresMappingStore 实际方法

| 方法 | 说明 |
|---|---|
| `createSourceConnection(c)` | 落 `source_connection`，`read_only` 强制 TRUE |
| `listSourceConnections()` / `getSourceConnection(id)` | 列表/读取 |
| `updateSourceConnection(c)` / `deleteSourceConnection(id)` | 更新/删除 |
| `testSourceConnection(meta)` | 使用连接参数测试 |
| `listSourceDatabases(meta)` | 列出可访问数据库 |
| `createObjectMapping(m)` / `getMapping(id)` / `listObjectMappings()` / `updateObjectMapping(m)` / `deleteObjectMapping(id)` / `deleteObjectMappingsByType(objectType)` | 兼容的映射表操作 |
| `updateQualityStatus(id, status)` | 更新映射质量 |
| `listSourceSchemas(conn)` | 列出 schema |
| `probeSourceTables(conn, schema='public')` | 表/列/主键/可空性探测 |
| `previewSourceTable(conn, {schema, table, limit, offset})` | 预览数据 |
| `listSourceTableNames(conn, schema='public')` | 仅表名 |
| `readSourceTable(conn, {schema, table, limit})` | 读取行（用于全量同步） |
| `readSourceTableSince(conn, {schema, table, cursorColumn, after, limit})` | 按游标读取增量批次；返回数据行和源表原始游标文本 |

## 4. MappingService 实际方法

```ts
class MappingService {
  registerSourceConnection(c): Promise<void>;
  getSourceConnection(id);
  updateConnection(c): Promise<void>;
  deleteConnection(id): Promise<void>;
  testConnection(connId);
  testSourceConnection(meta);
  listSourceDatabases(meta);
  probeSourceTables(connId, schema?);
  listSourceSchemas(connId);
  previewSourceTable(connId, opts);
  createObjectTypeWithMapping(input): Promise<{ qualityStatus }>;
}
```

`createObjectTypeWithMapping` 当前行为：

- 把 `sourceConnectionId/sourceTable` 和 `childTableMappings` 内嵌到 `object_type`；
- property 全部命中对象属性 → `passed`；否则 → `warning`；
- 若提供 `sourceConnectionId`，同时写一条兼容 `object_mapping`；
- 没有 `failed` 路径。

## 5. HTTP 路由

| 方法 | 路径 | 作用 |
|---|---|---|
| GET/POST | `/api/s1/connections` | 列表/创建 |
| GET/PUT/DELETE | `/api/s1/connections/:id` | 详情/更新/删除 |
| POST | `/api/s1/connections/:id/test` | 测试已保存连接 |
| POST | `/api/s1/connections/test` | 用连接参数测试 |
| POST | `/api/s1/connections/databases` | 列数据库 |
| GET | `/api/s1/connections/:id/schemas` | 列 schema |
| GET | `/api/s1/connections/:id/probe` | 探测表 |
| GET | `/api/s1/connections/:id/tables` | 表清单 |
| GET | `/api/s1/connections/:id/tables/:table/rows` | 表预览 |

对象/关系同步 HTTP 路由挂在 S2：

```text
POST /api/s2/object-types/:apiName/sync
POST /api/s2/link-types/:apiName/sync
```

对象同步成功后会返回 `relatedLinks`，并自动重建以该对象为 `sourceType` 的源关系；关系重建失败时对象同步仍成功，但结果中对应项为 `ok:false`。

## 6. 前端

- 数据源页面：`apps/web/src/pages/s1/Connections.vue`
- 对象类型映射：`apps/web/src/pages/s2/ObjectTypeDetail.vue`
- 没有独立的 `MappingPage.vue` 或 `ConnectionsPage.vue`。

## 7. 同步配置接口

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/s1/sync-configs` | 同步配置列表 |
| POST | `/api/s1/sync-configs` | 新建同步配置 |
| PUT | `/api/s1/sync-configs/:id` | 更新同步配置 |
| DELETE | `/api/s1/sync-configs/:id` | 删除同步配置 |
| POST | `/api/s1/sync-configs/:id/run` | 立即执行一次 |

配置字段、增量规则与限制见 [SYNC-CONFIG.md](SYNC-CONFIG.md)。运行状态通过配置的 `lastRead/lastWritten/lastSkipped/lastCursor/lastStatus/lastError` 返回。

## 8. 当前限制

- `incrementalMeta` 字段存在，但同步实际按全量模式处理；
- 没有血缘查询、自动定时同步、CDC；
- `childTableMappings` 可保存，但同步尚未展开父子明细聚合；
- 源连接凭据当前可在 `connection_meta` 中保存明文（演示配置），无 Vault 集成；
- `read_only` 在连接注册/更新时强制，源端不被修改。
