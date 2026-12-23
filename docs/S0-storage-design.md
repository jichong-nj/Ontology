# S0 存储设计总纲（实现态）

> 更新日期：2026-12-23
> 决策：主存仍统一使用 **PostgreSQL**，不引入独立图数据库。
> 早期设计中的“本体层不持有实例、零副本虚拟化、S6 审计表、AIP 运行日志表”等表述已被当前实现取代；详见 [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md)。

## 1. 当前结论

- `ontology` 库同时存放：
  - S1 源连接与映射元数据；
  - S2 元数据、函数/动作、关系类型；
  - **同步后的对象实例**（`object_write`）和关系实例（`link_instance`）；
  - S4 Apps、Scenario、Automation、Workflow；
  - S5 AIP Provider/Model/Agent/Conversation/Message。
- 业务源库仍是外部 PostgreSQL（示例为 `enterprise_biz`、`bmapp`），以只读方式通过 S1 连接读取。
- 当前对象实例不是“零副本虚拟化”：同步 API 会把源表行写入 `object_write`；关系同步把边写入 `link_instance`。
- 没有 Neo4j；图遍历通过 `link_instance` 查询和递归 CTE / 多跳查询完成。
- S6 RBAC/审计表尚未落地。
- 当前没有 `object_view`、`dashboard`、`agent_run`、`semantic_search_log` 等旧设计中的表。

## 2. 存储拓扑

```
              ┌───────────────────────────────────────┐
              │             Ontology API              │
              └──────────────────┬────────────────────┘
                                 │
                 ┌───────────────▼────────────────┐
                 │        PostgreSQL: ontology     │
                 │  元数据 + 对象/关系同步副本      │
                 │  Apps / Scenario / Automation   │
                 │  Workflow / AIP 会话            │
                 └───────────────┬────────────────┘
                                 │ 只读查询
              ┌──────────────────┴───────────────────┐
              │ PostgreSQL: enterprise_biz (示例源)   │
              │ PostgreSQL: bmapp (bm schema 示例源)  │
              └──────────────────────────────────────┘
```

## 3. 当前表清单

以 `ontology` 库实际表为准：

### 3.1 数据接入（S1）

- `source_connection`：源连接；`connection_meta`、`secret_ref`、`read_only`、status 等。
- `object_mapping`：兼容保留的映射表；当前对象类型的主要数据来源/字段映射内嵌在 `object_type.properties[].sourceMapping`，源映射型对象类型直接保存 `source_connection_id` / `source_table`。
- `data_sync_config`：对象/关系的同步配置、增量游标、调度方式、最近运行状态。

### 3.2 Ontology 元数据与本体（S2）

- `object_type`：`api_name`、`display_name`、`description`、`properties JSONB`、`version`、`source_connection_id`、`source_table`、`title_property`、`explore_config`、`child_table_mappings`。
- `link_type`：两端类型、`source_cardinality/target_cardinality`、`foreign_key`、`primary_key`、`junction_table/source_column/target_column`、`instance_source`。
- `link_instance`：关系实例（link type、source/target RID）。
- `object_write`：对象实例当前 patch（object type、RID、patch JSONB、actor、写入时间）。
- `shared_property`、`value_type`：公共属性/值类型。
- `interface_def`、`object_interface`、`interface_method_impl`：接口与方法多态绑定。
- `ontology_function`：函数定义（TS 可执行、Python 仅占位）。
- `action_type`：动作类型及 `effect`、`preconditions` 等。
- `validation_issue`：质量/校验问题记录。

### 3.3 自动化

- `automation`：自动化定义（trigger、condition/condition_function、effects、execution、target_object_type 等）。
- `automation_run`：运行历史（状态、触发上下文、命中数、effect 结果、链信息、耗时）。
- `automation_staged_effect`：人工确认暂存的 effect、flagged 项和处理状态。
- `notification`：站内通知。

> `schema.sql` 中仍有历史 `alert_rule` DDL；当前运行时 Automation 使用 `automation` 等表。

### 3.4 应用/场景/工作流

- `application`：应用定义、草稿/发布定义、状态、创建人、发布时间。
- `scenario`、`scenario_step`、`scenario_edit`、`scenario_metric_snapshot`：场景沙盒/分支/指标快照。
- `workflow`、`workflow_run`、`workflow_version`：工作流、运行记录、发布/回滚版本。

### 3.5 AI（S5）

- `aip_provider`、`aip_model`、`aip_agent`：Provider / Model / Agent 配置与默认模型。
- `aip_conversation`：会话；包含自动压缩字段 `context_summary`、`compacted_through_message_id`、`compacted_at` 和 `session_stats`。
- `aip_message`：消息正文与 timeline JSON。

### 3.6 未落地表（设计项）

- `rbac_role`、`policy`、`audit_log`：S6 设计项，当前无运行时。
- `object_view`、`dashboard`：S4 设计项；当前只有通用 `application`。
- `agent_run`、`semantic_search_log`：旧 S5 设计中的日志表；当前会话在 `aip_conversation` / `aip_message`，没有独立运行日志/语义搜索日志表。

## 4. RID、同步与关系语义

- 对象 RID：`${objectType}:${源主键值}`；当前主键来源由同步时的源表主键或对象属性的 `required` 源映射推导，**不支持自选主键属性**。
- 对象实例：`object_write` 保存最新 patch；同一 `object_type + object_rid` 是一行最新状态，同步/动作会覆盖写入。
- 关系实例：`link_instance` 保存 `source_rid/target_rid`。
- 关系来源：
  - 外键模式：`foreignKey`（源表持有外键的列）→ 目标 RID；
  - 中间表模式：`junction_table` + `source_column` / `target_column`；
  - `instance_source` 仍区分 `source` / `managed`；当前同步 API 默认生成 source 型关系。
- 关系同步默认使用源连接配置中的 schema（例如 `bm`），不写死 `public`。

## 5. 凭据与安全边界

- 当前是单租户、内部可信原型；没有运行时 RBAC、对象级策略、审计日志。
- 源连接 `connection_meta` 在演示环境中可包含数据库连接参数/密码；`secret_ref` 字段保留但未接 Vault。
- `object_write` / `link_instance` 是本体层的实例副本，源库只读。

## 6. 初始化

当前 `npm run db:init` 执行：

```text
schema.sql
scenario.sql
application.sql
aip-compaction.sql
aip-conversation-stats.sql
automation.sql
packages/workflow-builder/sql/schema.sql
sync-config.sql
```

迁移/初始化文件位于：

- `packages/ontology-core/sql/`
- `packages/workflow-builder/sql/`

运营时还需要为目标源库配置只读连接，再创建带 `sourceTable` / `sourceMapping` 的对象类型并手动同步。

## 7. 与 Palantir 的存储取舍

| Palantir | 本系统 |
|---|---|
| 多存储（数据集/图/对象存储） | 统一 PostgreSQL 主库 |
| Ontology 元数据与关系图 | PostgreSQL JSONB + 邻接表 `link_instance` |
| 独立图数据库 | 未引入；当前规模足够 |
| 实例零副本/虚拟化 | **当前为同步副本**；源端只读 |
| 生产级权限/审计 | 设计目标，尚未实现 |

> 当前架构优先保证“可运行、可演示、可迭代”；生产化还需要补权限、审计、同步调度、函数隔离和实例版本治理。
