# S1 数据接入与映射子系统 — 实现文档

> 更新日期：2026-12-23
> 对标 Palantir：Foundry Data Connection（只读裁剪版）
> 代码：`packages/data-integration`、`apps/server` 的 `/api/s1/*`、`apps/web/src/pages/s1/Connections.vue`。

## 1. 定位

S1 负责“接入已治理数据源 + 建立对象与源表的映射”，不做数据治理、ETL/DAG、写回源库：

- 只读连接 PostgreSQL / MySQL 源；
- 探测 schema、表、字段、主键、可空性；
- 预览源表样例；
- 支持对象类型内嵌源表/字段映射；
- 通过对象/关系同步 API 把数据写入本体层实例副本。

历史设计中的 `ObjectMapping` 独立管理层在当前实现中已弱化：**映射主要内嵌在 `object_type` 和 `properties[].sourceMapping` 中**；`object_mapping` 表保留兼容，当前数据为空。

## 2. 当前能力

### 2.1 源连接

- CRUD：`/api/s1/connections`；
- 连接测试：`POST /api/s1/connections/:id/test`、`POST /api/s1/connections/test`；
- 数据库列表：`POST /api/s1/connections/databases`；
- Schema 列表：`GET /api/s1/connections/:id/schemas`；
- 表列表：`GET /api/s1/connections/:id/tables`；
- 表预览：`GET /api/s1/connections/:id/tables/:table/rows`；
- 结构探测：`GET /api/s1/connections/:id/probe`。

### 2.2 对象/关系映射

- 对象类型保存 `source_connection_id`、`source_table`、`title_property`、`child_table_mappings`；
- 属性保存 `sourceMapping`（列名）；
- 关系类型保存外键/中间表映射：`foreign_key`、`primary_key`、`junction_table`、`source_column`、`target_column`；
- 关系同步的 schema 优先取源连接 `connection_meta.schema`，来源 `bmapp` 时使用 `bm`。

### 2.3 同步

| API | 作用 |
|---|---|
| `POST /api/s2/object-types/:apiName/sync` | 按对象类型的源表/sourceMapping 全量重建对象实例 |
| `POST /api/s2/link-types/:apiName/sync` | 按外键/中间表配置全量重建关系实例 |

- 对象同步：先清空该对象的 `object_write`，再按源行写入当前 patch；成功后自动重建以该对象为 sourceType 的源关系；
- 关系同步：先清空该 `link_type` 的 `link_instance`，再按外键或 join 表写入边；
- 源端只读，不修改源库；
- 基础同步 API 仍是**全量覆盖**；增量和定时由 [同步配置](SYNC-CONFIG.md) 驱动；
- 源表主键缺失时，对象同步回退到对象类型 `required` 属性的 `sourceMapping` 列，再回退到 `id`；
- 当前**没有**血缘查询 API；`object_mapping.incremental_meta` 字段仍保留，但增量配置现在使用 `data_sync_config`；
- 当前 `child_table_mappings` 会在对象类型上保存，但同步尚未执行父子明细聚合（设计中的主表+明细表展开仍是后续项）。

### 2.4 同步配置

`data_sync_config` 把同步方式变成可配置、可调度的工作流：

- 目标：对象类型或关系类型；
- 模式：对象支持 full / incremental；关系当前只支持 full；
- 对象增量：配置 `cursorColumn` / `cursorType` / `batchSize`，使用 `> last_cursor` 读取；
- 调度：固定间隔（最小 5 秒）或 5 字段 cron，由 `DataSyncService` 每 10 秒检查；
- 立即运行：`POST /api/s1/sync-configs/:id/run`；
- 状态：最近一次读取/写入/跳过、耗时、游标、错误；
- 页面：`/s1/sync`。

详见 [SYNC-CONFIG.md](SYNC-CONFIG.md)。

### 2.5 质量门禁

- `MappingService.createObjectTypeWithMapping` 校验字段映射的 property 是否在对象类型属性中；
- 返回：字段全部命中 → `passed`；存在字段未命中 → `warning`；
- 当前没有 `qualityStatus='failed'` 的运行时路径；也不会阻止对象类型创建；
- 源连接 `readOnly=false` 会在注册时被拒绝。

## 3. 关键类型（当前实现）

```ts
type SourceKind = 'database' | 'warehouse' | 'api' | 'file';
type DbType = 'postgres' | 'mysql';

interface SourceConnection {
  id: string;
  displayName: string;
  kind: SourceKind;
  readOnly: true;
  connectionMeta: {
    host?: string; port?: string | number; database?: string;
    user?: string; password?: string; dbType?: DbType; schema?: string;
  };
  secretRef: string;
  status: 'connected' | 'error' | 'pending';
  createdAt: string;
  updatedAt: string;
}
```

> 当前演示环境可把连接参数（含密码）存于 `connection_meta`；`secret_ref` 字段存在但尚未接 Vault。生产需改为密钥托管。

## 4. 使用路径

1. 在前端 `/s1/connections` 新建只读数据源；
2. 探测 schema/表/字段；
3. 在对象类型建模中选择源表和字段映射（或在创建对象类型时使用 from-draft/with-mapping）；
4. 调用对象同步 API 写入 `object_write`；
5. 配置关系类型（外键或 junction），调用关系同步 API 写入 `link_instance`。

## 5. 当前边界

- 不支持 DAG/管道编排、清洗、增量抽取、CDC、定时同步；
- 支持 PostgreSQL/MySQL 只读；不包含 API/文件型数据源的专门管道；
- 凭据的管理仍是演示级；
- 血缘图/目录端点未实现；
- 不写回源库；
- 没有数据源权限/审计。

## 6. 与 Palantir 的裁剪

| Palantir | 本平台 |
|---|---|
| Data Connection 多源接入 | 只读 PostgreSQL/MySQL；示例为 `enterprise_biz`、`bmapp` |
| Pipeline Builder | 不做 |
| 数据预览 | 支持 schema/表/列/样例 |
| 质量检查 | 轻量映射 property 校验，无完整质量平台 |
| 血缘 | 映射元数据可反推，但没有独立血缘服务 |
| 同步调度 | 支持全量/对象增量、游标与固定间隔/Cron 配置 |
