# 数据同步配置（全量 / 增量 / 定期）

> 更新日期：2026-12-23  
> 相关代码：`apps/server/src/sync-config.ts`、`apps/server/src/index.ts`、`apps/web/src/pages/s1/SyncConfigs.vue`。  
> 入口：`/s1/sync`（左侧 Data Sources → Sync Config）。

## 1. 配置对象

同步配置保存在 `data_sync_config` 表：

| 字段 | 说明 |
|---|---|
| `target_kind` | `object` 对象类型 / `link` 关系类型 |
| `target_api_name` | 目标对象/关系类型 apiName |
| `mode` | `full` 全量 / `incremental` 增量 |
| `cursor_column` | 增量游标列（源表列名） |
| `cursor_type` | `number` / `date` / `timestamp` / `text` |
| `schedule_kind` | `interval` 固定间隔 / `cron` |
| `interval_seconds` | 固定间隔秒数，最小 5 秒 |
| `cron` | 5 字段 cron，如 `*/10 * * * *` |
| `batch_size` | 增量每批读取行数，1–50000 |
| `enabled` | 是否启用定时调度 |
| `last_run_at` | 上次运行开始时间 |
| `last_status` | `running` / `succeeded` / `failed` / `partial` |
| `last_read/written/skipped` | 上次读取/写入/跳过数量 |
| `last_cursor` | 增量游标，下一次 `> last_cursor` |
| `last_error` | 上次失败原因 |
| `last_duration_ms` | 上次耗时 |

## 2. 同步模式

### 全量

- 对象类型：先清空该对象类型的 `object_write`，再按源表全量写入；
- 关系类型：先清空该关系类型的 `link_instance`，再全量重建；
- 当前全量都采用“先清空再写入”，不是事务级原子切换。

### 增量

当前增量**仅支持对象类型**：

- 配置 `cursor_column`（必须存在于源表）；
- 每次只读取 `cursor_column IS NOT NULL AND cursor_column > last_cursor` 的行，按游标升序，最多 `batch_size` 行；
- 写入后把 `last_cursor` 更新为本次最后一行的**源表原始文本值**（时间戳列直接取数据库文本，不做 JS 时区转换）；
- 不清空已有实例，只按 RID 更新对象 patch；
- 首次运行为 `last_cursor = null`，从表的开头按批读取；如果数据量大，会由后续调度继续推进；
- 游标为 NULL 的行会被跳过，因为无法判断是否已经处理过；
- 仅适用于“新增/修改会推进游标”的表（如自增 ID、更新时间/记录时间），不能捕获没有修改游标的更新，也不能捕获源库删除；
- 游标值相同且超过批量上限时，可能跨批重复或遗漏同游标行，生产建议使用唯一递增的业务 ID 或“更新时间 + 主键”的复合游标。

关系类型暂不支持增量：关系边可能被更新/删除，当前采用全量重建更安全。

## 3. 对象同步联动关系

对象同步成功后，会自动重建以该对象类型为 `sourceType` 的源关系：

```text
对象同步成功
  → listLinkTypes()
  → 筛选 sourceType=当前对象 且 instanceSource=source 的关系
  → syncLinkInstances(linkApiName)
```

- 与对象同步使用同一个源 schema；
- `managed` 关系不参与自动重建；
- 关系重建失败不会回滚已经写入的对象，但会出现在对象同步结果的 `relatedLinks` 中；
- 当任何关联关系重建失败时，同步配置状态记为 `partial`，`last_error` 记录失败关系；
- 对象同步仍成功时，手动运行 API 返回 `ok:false`、`result.relatedLinks` 和 `error`；
- 同一关系已有自动/手动同步在运行时，会串行等待，避免 clear/insert 交错。

关系配置的定时任务仍保留，作为兜底：即使对象同步任务停用、失败，或者存在中间表/关系侧独立变化，关系仍可被定期全量校正。

## 4. 调度

- 服务启动时 `DataSyncService.start()` 启动调度器；
- 调度器每 10 秒检查一次启用的配置；
- 固定间隔：距离 `last_run_at` 超过 `interval_seconds` 才运行；
- Cron：使用 5 字段 cron，按分钟匹配；同一分钟内不会重复触发；
- 同一配置同时只允许一个运行实例；
- 定时运行会更新 `last_run_at`，运行结果写入 `last_status` 等字段；
- 手动“立即同步”不受 `enabled` 限制，但会更新同一组结果字段。

## 5. API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/s1/sync-configs` | 列表 |
| POST | `/api/s1/sync-configs` | 新建 |
| PUT | `/api/s1/sync-configs/:id` | 更新 |
| DELETE | `/api/s1/sync-configs/:id` | 删除 |
| POST | `/api/s1/sync-configs/:id/run` | 立即同步 |

示例：创建一个每 5 分钟增量同步 Person（按 `person_id`）的配置：

```json
{
  "name": "人员增量同步",
  "targetKind": "object",
  "targetApiName": "Person",
  "mode": "incremental",
  "cursorColumn": "person_id",
  "cursorType": "number",
  "scheduleKind": "interval",
  "intervalSeconds": 300,
  "batchSize": 5000,
  "enabled": true
}
```

## 6. 源表与 schema

- 对象类型的源连接、源表、属性 `sourceMapping` 决定读取范围；
- 对象同步未显式指定 schema 时，会使用源连接 `connection_meta.schema`（例如 bmapp 的 `bm`），不再默认写死 `public`；
- 关系同步同样优先使用源连接 schema；
- 增量游标列必须是源表的真实列；对象类型页面中可选择有 `sourceMapping` 的列。

## 7. UI

页面：`/s1/sync`  
代码：`apps/web/src/pages/s1/SyncConfigs.vue`

支持：

- 配置列表、启用/停用；
- 新建/编辑：对象/关系、全量/增量、游标列、调度方式、批量、启用开关；
- 立即同步；
- 展示上次状态、读取/写入/跳过数量、游标、错误。

## 8. 当前限制

- 对象增量不支持删除检测、跨表 join、多游标组合；
- 关系暂不支持增量；
- 全量/增量都没有源库事务快照；源的并发修改可能导致本次读取不一致；
- 没有同步运行历史表，只有每个配置的最近一次结果；若需审计/重试/回放，应增加 `data_sync_run`；
- 没有 S6 权限/审计；配置的新建/修改/运行目前是平台级操作；
- 没有“失败自动重试/指数退避”，下一次运行由调度间隔决定；
- 源库凭据当前仍为演示配置。

## 9. 当前已配置任务（BMAPP / 保密业务）

当前环境已启用以下 11 个配置，覆盖 4 个源映射对象类型和 3 个源映射关系类型。
`WcCountry`、`Fixture` 及其关系没有源表映射（Scenario 数据），因此没有创建源同步任务。

### 对象：增量（每 5 分钟）

| 配置 | 目标 | 游标列 |
|---|---|---|
| 保密业务-人员-增量 | Person | `recording_update_time` |
| 保密业务-机构-增量 | Org | `recording_update_time` |
| 保密业务-奖惩记录-增量 | PersonAssessment | `zhxgsj` |
| 保密业务-告警事件-增量 | AlarmEvent | `recording_update_time` |

增量游标取源表更新时间列；这些列当前 100% 非空。首次运行从空游标开始，已手动初始化到当前源表最大更新时间。

### 对象：每日全量

| 配置 | 目标 | Cron |
|---|---|---|
| 保密业务-人员-每日全量 | Person | `0 2 * * *` |
| 保密业务-机构-每日全量 | Org | `5 2 * * *` |
| 保密业务-奖惩记录-每日全量 | PersonAssessment | `10 2 * * *` |
| 保密业务-告警事件-每日全量 | AlarmEvent | `15 2 * * *` |

每日全量用于清理源端删除的数据、补齐游标列为 NULL 的记录，并校验增量结果。Cron 时间为服务端本地时间。

### 关系：全量（每 10 分钟）

| 配置 | 关系类型 | 关联 |
|---|---|---|
| 保密业务-人员所属单位-全量 | PersonOrg | Person → Org |
| 保密业务-奖惩记录所属人员-全量 | PersonAssessmentPerson | PersonAssessment → Person |
| 保密业务-告警事件涉及人员-全量 | AlarmEventSubjectPerson | AlarmEvent → Person |

关系当前没有增量模式；每次全量重建 `link_instance`。当前同时由对象同步成功自动触发，这 3 个定时任务作为 10 分钟兜底。
