# Ontology Platform

对标 Palantir（Foundry + AIP 裁剪版）的**本体驱动企业数据分析 / 决策平台**。

> 设计边界：本系统是 **Ontology 层**，不是数据中台层。数据治理与管道编排由下层数据中台负责；本平台以只读方式接入已治理的数据源，在本体层做建模、实例同步、分析、应用与 AI 编排。地图可视化与 Apollo 式独立部署运维本期不做。

## 子系统导航

| 子系统 | 文档 | 对标 Palantir | 定位 |
|---|---|---|---|
| S0 存储设计 | [S0-storage-design.md](docs/S0-storage-design.md) | — | 统一 PostgreSQL、实例/关系/元数据存储与初始化 |
| S1 数据接入与映射 | [S1-data-integration.md](docs/S1-data-integration.md) | Foundry Data Connection（只读） | 连接数据源、探测表结构、对象↔源映射、实例同步与同步配置 |
| 数据同步配置 | [SYNC-CONFIG.md](docs/SYNC-CONFIG.md) | — | 全量/增量、游标、固定间隔/Cron、运行状态 |
| S2 Ontology 内核 | [S2-ontology-core.md](docs/S2-ontology-core.md) | Ontology（Object/Link/Action/Function） | 语义中枢：对象/关系/值类型/共享属性/函数/动作/自动化 |
| S3 分析与探索 | [S3-analysis-explorer.md](docs/S3-analysis-explorer.md) | Object Explorer / Quiver / Vertex | 实例浏览、搜索、图谱、聚合、直方图 |
| S4 应用构建 | [S4-app-builder.md](docs/S4-app-builder.md) / [APP-BUILDER.md](docs/APP-BUILDER.md) | Workshop / Object Views / Dashboards | 低代码 Apps、组件、发布与运行、Scenario 上下文 |
| S5 AI 决策编排 | [S5-ai-orchestration.md](docs/S5-ai-orchestration.md) | AIP | 多模型配置、Agent、工具调用、流式对话、语义检索式工具 |
| Scenario 情景推演 | [SCENARIO-WORLD-CUP.md](docs/SCENARIO-WORLD-CUP.md) | Ontology Scenario / Branching | Scenario/Step 沙盒、asOfStep 快照、分支与合并 |
| Workflow Builder | [WORKFLOW-BUILDER.md](docs/WORKFLOW-BUILDER.md) | Automate / Workflow 编排 | 图式工作流、定时/事件触发、人工节点、版本与运行历史 |
| 应急响应（示例业务） | [EMERGENCY-RESPONSE.md](docs/EMERGENCY-RESPONSE.md) | 业务应用 | 应急对象模型、案件处置、核查任务、AI 抽取与研判 |
| S6 权限与治理 | [S6-governance.md](docs/S6-governance.md) | Foundry Security / Ontology Manager | 设计目标为 RBAC、对象级授权、评审与审计；**当前未实现运行时** |
| S7 技术栈选型 | [S7-tech-stack.md](docs/S7-tech-stack.md) | — | 当前语言/框架/运行时 |
| 实现基线与差异 | [IMPLEMENTATION-STATUS.md](docs/IMPLEMENTATION-STATUS.md) | — | **当前实现状态；与旧设计冲突时以本文为准** |
| S1 接口文档（实现态） | [S1-api.md](docs/S1-api.md) | — | 源连接/映射 SDK 与质量门禁 |
| S2 接口文档（实现态） | [S2-api.md](docs/S2-api.md) | — | 元数据仓库 / 方法运行时 |
| MCP 接口 | [MCP.md](docs/MCP.md) | Ontology MCP | Streamable HTTP / stdio 桥、工具组、鉴权 |
| 自动压缩 | [AIP-AUTOCOMPACT.md](docs/AIP-AUTOCOMPACT.md) | — | 长会话自动摘要与持久化 |
| 会话观测 | [AIP-OBSERVABILITY.md](docs/AIP-OBSERVABILITY.md) | — | 上下文占用、token、缓存、tok/s |
| 语音输入 | [AIP-VOICE.md](docs/AIP-VOICE.md) | — | 本地 SenseVoice、流式分句、停止后整理 |
| 主键/关系对标 | [PALANTIR-PK-ALIGNMENT.md](docs/PALANTIR-PK-ALIGNMENT.md) | Ontology 主键与 Link Type | 自选主键仍待实现；外键/中间表已实现 |
| 待办与技术债 | [BACKLOG.md](docs/BACKLOG.md) | — | 已知体验/技术债 |

## 架构

```
Vue 3 + Vite + Element Plus + Pinia + Axios + ECharts
                     │
                     │ /api
                     ▼
Express 4 + TypeScript + tsx
  ├─ S1/S2 元数据、同步、同步配置与探索 API
  ├─ S4 Apps / Scenario API
  ├─ S5 AIP API（/api/aip/*、/api/voice/*）
  ├─ Automation / RuleScheduler
  ├─ Workflow Builder API
  └─ Emergency Response API
                     │
                     ▼
PostgreSQL
  ├─ ontology        # 元数据 + 同步后的对象/关系实例 + 应用/场景/工作流/AIP/自动化
  ├─ enterprise_biz  # 示例只读业务源（旧的人事域示例）
  └─ bmapp           # 示例只读业务源（bm schema）
```

- **元数据驱动**：S2 以“定义即数据”方式建模，所有子系统复用同一份元数据。
- **统一 PostgreSQL**：图模型以邻接表（`link_instance`）表达，不引入独立图数据库；派生属性按需聚合 `link_instance`。
- **实例同步**：源映射型对象通过 `/api/s2/object-types/:apiName/sync` 全量同步到 `object_write`；源映射型关系通过 `/api/s2/link-types/:apiName/sync` 同步到 `link_instance`。
- **当前不是零副本架构**：本体层持有同步后的实例副本；源库仍只读。
- **AI 重点投入**：S5 通过工具调用（functions / actions / rules / explore / alerts / modeling / shared_properties / workflows 等）让 LLM 多步完成任务，并以 SSE 流式推送到前端。
- **前端技术**：Vue 3 + Element Plus；工作流编辑使用 Vue Flow；图表使用 ECharts。

## 目录结构

```
ontology/
├── docs/                    # 设计文档、实现基线、接口说明、场景与演示说明
├── packages/
│   ├── ontology-core/       # 类型、PostgresMetadataRepository、函数沙箱、接口方法、Automation、Application、Scenario
│   ├── data-integration/    # S1：源连接、表探测、映射、质量门禁
│   ├── ai-orchestration/    # S5：LLM 网关、AIPAgent、工具、上下文管理
│   ├── workflow-builder/    # Workflow 图引擎、版本、运行历史
│   ├── emergency-response/  # 应急响应领域模型、服务、AI 能力
│   ├── enterprise-biz/      # 旧版人事域示例 bootstrap（非启动必需）
│   ├── analysis-explorer/   # S3 契约占位
│   ├── app-builder/         # S4 契约占位
│   └── governance/          # S6 契约占位
├── apps/
│   ├── server/              # Express 聚合服务（4000）
│   └── web/                 # Vue 3 前端（5173）
├── scripts/                 # seed / sync / QA 脚本
└── package.json             # npm workspaces
```

## 已实现功能（当前状态）

| 能力 | 状态 | 说明 |
|---|---|---|
| S1 数据源接入 | ✅ | 源连接 CRUD、连接测试、schema/表探测、表预览；支持 PostgreSQL / MySQL |
| S1 同步配置 | ✅ | 对象/关系全量、对象增量、固定间隔/Cron、手动运行、上次状态和游标；对象同步成功后自动重建源关系 |
| S2 对象/关系建模 | ✅ | 对象类型/关系类型 CRUD；属性内嵌源映射；支持值类型、共享属性、接口 |
| S2 实例同步 | ✅ | 源映射型对象/关系支持全量；对象增量与定时由同步配置驱动；源库只读 |
| S2 函数 | ✅ | TypeScript 沙箱；Python 仅保留占位 |
| S2 动作 | ✅ | ActionType（function / write 效果、preconditions 前置校验） |
| S2 自动化 | ✅ | Automation：定时/cron/事件触发、多 effect、级联防护、运行历史、通知、staged effects |
| S2 派生属性 | ✅ | 基于 `link_instance` 的实时聚合；函数/表达式派生 |
| S3 探索 | ✅ | 实例浏览、条件查询、关系图谱、聚合、直方图（ECharts） |
| S4 Apps | ✅ | 页面/组件/发布/运行；Markdown、对象表、指标、函数、Action；Scenario 上下文 |
| S4 ObjectView / Dashboard | ❌ | 仍为设计目标，未做成独立页面 |
| Scenario | ✅ | Scenario/Step、分支、asOfStep、合并；通用 Apps Runtime 可启用 Scenario |
| S5 AIP | ✅ | Provider/Model/Agent、SSE 对话、工具调用、模型选择持久化、语音输入、autocompact、上下文/ token 观测 |
| AIP 值类型/共享属性工具 | ✅ | 可创建、更新、删除、列出值类型和共享属性；对象属性可引用 `valueType/sharedRef` |
| Workflow Builder | ✅ | 图式工作流、定时/事件触发、节点执行、人工节点、版本/回滚、运行历史 |
| Emergency Response | ✅ | 应急对象模型、案件处置、候选实体、核查任务、AI 抽取/研判/结案草稿 |
| MCP | ✅ | 内置 Agent 同一套工具，默认 41 个（启用 `sql` 后 42 个） |
| S6 权限 | 🔲 | 仅契约层；无 RBAC、对象级授权、审计运行态 |

## 快速开始

### 1. 前置依赖

- Node.js ≥ 18（建议 LTS）
- PostgreSQL ≥ 14
- 至少创建 `ontology` 元数据库；`enterprise_biz`、`bmapp` 是示例源库，可按需要创建/接入

```sql
CREATE DATABASE ontology;
-- 示例源库（需要时）：
CREATE DATABASE enterprise_biz;
CREATE DATABASE bmapp;
```

### 2. 安装依赖

```bash
npm install
```

### 3. 初始化元数据/应用/场景/AIP/自动化/工作流表

```bash
DATABASE_URL="postgresql://<user>:<pass>@localhost:5432/ontology" npm run db:init
```

`db:init` 会执行：`schema.sql`、`scenario.sql`、`application.sql`、`aip-compaction.sql`、`aip-conversation-stats.sql`、`automation.sql`、`packages/workflow-builder/sql/schema.sql`、`sync-config.sql`。

### 4. 启动后端（端口 4000）

```bash
# 使用默认连接（postgresql://ontology:ontology@localhost:5432/ontology）时可直接启动
npm run dev --workspace=@ontology/server
```

- 开发脚本使用 `tsx watch`，改代码后自动重载。
- 启动时**不再自动 bootstrap 示例业务数据**。
- 旧版人事域示例 bootstrap（可选）：
  ```bash
  npm run bootstrap --workspace=@ontology/enterprise-biz
  ```

### 5. 启动前端（端口 5173）

```bash
npm run dev --workspace=@ontology/web
```

浏览器打开 `http://localhost:5173`。

### 6. 示例/演示数据

```bash
npm run seed:world-cup          # World Cup 模型/数据
npm run seed:sample-apps        # 当前只创建 World Cup 示例应用
npm run seed:emergency          # 应急响应示例
npm run seed:emergency-workflow # 应急 + 工作流示例
npm run sync:all                # 同步所有源映射对象类型（当前不含关系类型）
```

### 7. 测试

```bash
npm test                  # Vitest（需要本地 PostgreSQL）
npm run qa:scenario       # Scenario QA
npm run qa:apps           # Apps QA
npm run qa:automation     # Automation API QA
npm run qa:automation:ui  # Automation UI QA
```

## 当前数据模型要点

- 对象实例：`object_write`（每个 `object_type + object_rid` 一条最新 patch）
- 关系实例：`link_instance`（`link_type, source_rid, target_rid`）
- RID：`${objectType}:${源主键值}`；当前**不支持自选主键属性**
- 源映射：对象类型内嵌 `source_connection_id/source_table/properties[].sourceMapping`
- 同步配置：`data_sync_config`（对象/关系全量、对象增量、游标、间隔/Cron、最近运行状态）
- 关系类型：
  - 外键模式：`foreignKey` + `targetKeyProperty` 或 `primaryKey`
  - 中间表模式：`junctionTable` + `sourceColumn` + `targetColumn`
  - 兼容旧参数：`joinType/sourceColumn/targetColumn`
- 当前支持的对象类型/关系类型由平台数据决定；可以通过 `/api/s2/object-types`、`/api/s2/link-types` 查看。

## 主要 API 分组

| 分组 | 路径 | 说明 |
|---|---|---|
| S1 | `/api/s1/connections` | 源连接 GET/POST/PUT/DELETE、test、probe、schemas、tables、rows |
| S1 | `/api/s1/sync-configs` | 同步配置 CRUD、`/run` 立即运行 |
| S2 | `/api/s2/object-types[/:apiName]` | 对象类型 CRUD、schema 详情、from-draft、sync、derived |
| S2 | `/api/s2/link-types[/:apiName]` | 关系类型 CRUD、from-draft、sync |
| S2 | `/api/s2/functions`、`/actions`、`/automations` | 函数、动作、自动化 CRUD / invoke / trigger / run |
| S2 | `/api/s2/explore/...` | 实例、关系、聚合、直方图 |
| S2 | `/api/s2/value-types`、`/api/s2/shared-properties` | 值类型 / 共享属性 CRUD、convert、apply |
| S4 | `/api/apps`、`/api/apps/:id/publish` | 应用、发布 |
| Scenario | `/api/scenarios`、`/api/scenarios/:id/steps` | Scenario/Step、分支、合并 |
| Workflow | `/api/workflows`、`/api/workflow-runs` | 工作流、运行、版本、恢复 |
| Emergency | `/api/emergency/...` | 案件、候选实体、任务、分析、结案 |
| AIP | `/api/aip/providers`、`/models`、`/agents` | Provider / Model / Agent 配置 |
| AIP | `/api/aip/agent/:id/stream`、`/api/aip/agent/:id/run` | 流式/非流式对话 |
| AIP | `/api/aip/conversations/:cid/messages` | 对话历史 |
| Voice | `/api/voice/status`、`/transcribe`、`/polish` | 语音状态、本地转写、整理 |
| MCP | `/mcp` | Streamable HTTP（stdio 桥见 `apps/server/mcp-stdio.mjs`） |

## 已知边界与实现说明

- **S6 未实现**：当前是单租户、内部可信假设；RBAC、对象级策略、审计日志、定义评审为后续迭代项。
- **实例是同步副本**：源端只读，但对象/关系同步后会写入本体 `object_write` / `link_instance`，不是纯虚拟化查询。
- **同步支持全量与对象增量**：对象全量清空重建；对象增量按配置的游标列读取（`> last_cursor`）；关系同步仍为全量。定时调度由 `data_sync_config` + `DataSyncService` 负责。
- **凭据为演示配置**：`source_connection.connection_meta` 当前可含连接参数（包括密码）；生产应接 Vault/权限系统。`secret_ref` 字段尚未接入托管。
- **同步运行历史**：当前只保留每个配置的最近一次结果（`last_*`），暂无独立运行历史表。
- **AIP 语音模型**：本地 SenseVoice / Silero 模型文件约 239MB，放在 `apps/server/models/voice/`，已 `.gitignore`，需部署环境准备。
- **AIP 权限边界**：当前 Agent 可调用平台工具（含建模写工具）；没有运行时 RBAC/审计拦截。
- **Workflow 与 Emergency AI**：默认通过 `AIP_BASE_URL` / `AIP_MODEL` 环境变量直连 OpenAI 兼容服务，不走 AIP Provider 配置。
- **S4 ObjectView / Dashboard**：仍为设计目标，未实现独立页面。

详见：

- [当前实现基线](docs/IMPLEMENTATION-STATUS.md)
- [各子系统设计文档](docs/README.md)
