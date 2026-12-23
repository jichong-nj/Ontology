# 当前实现基线（与设计文档对齐）

> 更新日期：2026-12-23
> 本文是**当前代码与数据库实现**的基线说明。`S0~S7` 等文档保留设计目标与历史决策；
> 与本文冲突时，以代码、实际路由和 `schema.sql` 为准。

## 1. 运行架构

```
Vue 3 + Vite + Element Plus + Pinia + Axios + ECharts
                     │ /api
                     ▼
Express 4 + TypeScript + tsx（开发用 tsx watch）
  ├─ S1 / S2 元数据与实例 API
  ├─ S3 探索 API（挂在 /api/s2/explore/*）
  ├─ S4 Apps / Scenario API
  ├─ S5 AIP API（/api/aip/*、/api/voice/*）
  ├─ Automation / RuleScheduler
  ├─ Workflow Builder API
  └─ Emergency Response API
                     │
                     ▼
PostgreSQL
  ├─ ontology：元数据 + 同步后的对象实例 + 关系实例 + 应用/场景/工作流/AIP/自动化
  ├─ enterprise_biz（示例源库）
  └─ bmapp（示例源库）
```

- Monorepo：**npm workspaces**（不是 pnpm workspace）。
- 后端框架：**Express 4**，开发脚本为 `tsx watch src/index.ts`，生产脚本为 `tsx src/index.ts`。
- 数据访问：直接使用 `pg` + 手写 SQL；没有 Prisma / Drizzle。
- 前端：Vue 3 + Vite 5 + TypeScript，Element Plus，Pinia，Axios，ECharts / vue-echarts，markdown-it；Workflow 编辑器使用 `@vue-flow/core`。
- 测试：Vitest（部分包）+ 根目录 QA 脚本（Playwright / Node）。
- 服务端口：后端 4000，前端 5173，Vite `/api` 代理到后端。

## 2. 当前包与职责

| 包 | 职责 | 状态 |
|---|---|---|
| `packages/ontology-core` | 类型、PostgresMetadataRepository、对象/关系/值类型/共享属性、函数沙箱、接口方法引擎、Automation、ApplicationService、ScenarioService、ChangeBus、RuleScheduler | 已实现 |
| `packages/data-integration` | 源连接、schema/表探测、表预览、兼容的 ObjectMapping 存储、质量门禁 | 已实现 |
| `packages/ai-orchestration` | OpenAI 兼容 LLM 网关、AIPAgent、工具声明/执行、上下文裁剪、XML/DSML 工具调用兜底 | 已实现 |
| `packages/workflow-builder` | Workflow 图定义、运行引擎、版本、运行历史、触发运行时 | 已实现 |
| `packages/emergency-response` | 应急响应对象类型/关系/自动化、AI 抽取与分析服务 | 已实现 |
| `packages/enterprise-biz` | 旧版 enterprise_biz 示例场景 seed/bootstrap | 保留，非启动必需 |
| `packages/analysis-explorer` | S3 契约占位 | 仅契约 |
| `packages/app-builder` | S4 契约占位 | 仅契约 |
| `packages/governance` | S6 契约占位 | 仅契约 |

> 注意：S3/S4 的实际实现位于 `ontology-core` 和 `apps/server`，不是 `analysis-explorer` / `app-builder` 包。

## 3. 当前数据库表

`ontology` 库当前核心表（以实际 `pg_tables` 为准）：

- 元数据与本体：`object_type`、`link_type`、`link_instance`、`object_write`、`shared_property`、`value_type`、`interface_def`、`object_interface`、`interface_method_impl`、`ontology_function`、`action_type`、`validation_issue`
- 数据接入：`source_connection`、`object_mapping`、`data_sync_config`
- 自动化：`automation`、`automation_run`、`automation_staged_effect`、`notification`
- 应用：`application`
- Scenario：`scenario`、`scenario_step`、`scenario_edit`、`scenario_metric_snapshot`
- AIP：`aip_provider`、`aip_model`、`aip_agent`、`aip_conversation`、`aip_message`
- Workflow：`workflow`、`workflow_run`、`workflow_version`

关键事实：

- `object_type` 内嵌 S1 映射字段：`source_connection_id`、`source_table`、`title_property`、`child_table_mappings`；`properties` 是 JSONB。
- `link_type` 同时支持 `source_cardinality/target_cardinality`、`foreign_key`、`primary_key`、`junction_table/source_column/target_column`。
- `aip_conversation` 额外包含自动压缩字段 `context_summary`、`compacted_through_message_id`、`compacted_at` 以及观测字段 `session_stats`。
- **当前没有** `object_view`、`dashboard`、`rbac_role`、`policy`、`audit_log`、`agent_run`、`semantic_search_log` 表；这些是设计文档中的规划表。
- `schema.sql` 仍保留历史 `alert_rule` 表 DDL；当前运行时 Automation 使用 `automation` 等表。

## 4. 当前实现与设计文档的差异

| 主题 | 设计文档原表述 | 当前实现 |
|---|---|---|
| 实例存储 | 本体层不持有实例，按需虚拟化查询 | **同步后实例落入 `object_write`**；关系实例落入 `link_instance`；源表仍是只读外部源 |
| S1 映射 | `ObjectMapping` 独立表 | ObjectType 内嵌 `sourceConnectionId/sourceTable/properties[].sourceMapping`；`object_mapping` 保留兼容（示例库中当前为空） |
| 凭据 | `secretRef` 仅存引用，不存明文 | 演示环境连接参数（含密码）在 `connection_meta`；`secret_ref` 字段保留，生产需接 Vault |
| 同步 | S1 不负责同步，增量元数据 | 提供对象/关系全量同步、对象增量同步和同步配置调度；无 CDC、无源库血缘查询端点 |
| S3 探索 | `/api/s3/*` 路径 | 实际在 `/api/s2/explore/*`；前端 `s2/Explore.vue` |
| S4 | `Application` 未实现 | `application` 表、`/api/apps`、Builder/Runtime 页面、发布快照已实现；ObjectView/Dashboard 仍未独立页面 |
| S5 | 仅基础 Agent 工具调用 | 已增加本地语音、自动压缩、会话观测、值类型/共享属性工具、关系类型工具、MCP、模型保存修复 |
| S6 | RBAC/审计 | 仍为契约层，无 `/api/s6/*`、无治理表和运行时 RBAC |
| 持久化任务 | 无工作流/应急 | 已增加 Workflow Builder、Automation、Emergency Response |
| 前端 | Vue + Element Plus + ECharts | 同样；另使用 Pinia、Vue Flow（工作流编辑） |
| S7 技术栈 | Bun/Fastify/Prisma/Naive UI | Node + Express + pg + Element Plus + Vite |

## 5. 功能现状速览

### 已实现

- S1 源连接 CRUD、连接测试、schema/表清单、表预览、字段探测；对象/关系全量同步；对象增量同步；对象同步成功自动重建 source 关系；同步配置与定时调度；质量门禁。
- S2 对象/关系/值类型/共享属性/接口/函数/动作/自动化；TS 函数沙箱；接口方法多态；派生属性；对象可写侧。
- S3 对象实例浏览、条件查询、关系查询、聚合、直方图；ECharts 图表；Explore 页面。
- S4 Apps：页面/组件/发布/运行；组件包括 Markdown、对象表格、指标、函数、Action；支持 Scenario 运行时。
- S5 AIP：Provider/Model/Agent、SSE 对话、工具调用、模型信息、Agent 模型持久化、本地语音输入与整理、上下文自动压缩、上下文/token 观测、MCP。
- 自动化：多 effect、cron、事件触发、级联防护、运行历史、通知、staged effects 审批。
- Workflow Builder：节点类型 trigger/action/function/fork/join/llm/loop/subgraph/human；定时/事件触发；发布、版本、运行历史、人工节点恢复。
- Emergency Response：应急对象模型、案件处理、候选实体、核查任务、AI 抽取/研判/结案草稿、应急页面。
- AIP 工具：默认 41 个（含值类型/共享属性创建更新），启用 `sql` 工具组为 42 个；MCP 共用同一工具集。

### 未实现或有限

- S6 RBAC、对象级授权、定义评审、审计日志。
- 自选对象主键（`primaryKeyProperty`）。
- Python 函数运行时（仅占位）。
- S1 源库 CDC、同步运行历史表、源库血缘查询端点。
- ObjectView / Dashboard 独立配置页面。
- Apps 的行选择、组件联动、应用级权限、发布版本历史/回滚。
- Workflow/Scenario 的权限、审计；复杂 Scenario 查询语义仍有限。
- AIP 本地语音模型文件（约 239MB）不入 Git，需部署环境单独准备。
- 自动化/应急 AI 默认直连 `AIP_BASE_URL` 环境变量，不经过 AIP Provider 配置。

## 6. 初始化与启动

```bash
npm install
# 需要先创建 ontology；示例源库为 enterprise_biz、bmapp
npm run db:init
npm run dev --workspace=@ontology/server
npm run dev --workspace=@ontology/web
```

`db:init` 当前包含：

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

注意：

- 启动时不再自动 bootstrap 示例业务数据（旧行为已关闭）。
- 旧版演示 bootstrap 可单独执行：
  ```bash
  npm run bootstrap --workspace=@ontology/enterprise-biz
  ```
- 示例数据脚本：
  - `npm run seed:world-cup`
  - `npm run seed:sample-apps`（当前只创建 World Cup 示例应用）
  - `npm run seed:emergency`
  - `npm run seed:emergency-workflow`
  - `npm run sync:all`
  - `/s1/sync`：同步配置页面（全量/增量、固定间隔/Cron、立即同步）
- 当前数据库中的 BMAPP 实例可通过 `/api/s2/object-types/:apiName/sync` 与 `/api/s2/link-types/:apiName/sync` 全量重建。
