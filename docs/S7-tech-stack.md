# S7 技术栈选型（当前实现）

> 更新日期：2026-12-23
> 本文记录当前代码实际采用的工程栈；早期设计中的 Fastify/NestJS/Bun/Prisma/zod 等选型未采用。

## 1. 总体原则

- **后端与类型层统一 TypeScript**：核心类型在 `packages/ontology-core`，前后端共享类型定义。
- **数据库统一 PostgreSQL**：统一 `ontology` 元数据/实例库；示例业务源库 `enterprise_biz`、`bmapp` 是只读 PostgreSQL 源。图结构使用邻接表 + SQL 聚合，不引入 Neo4j。
- **前端使用 Vue 3**：Element Plus + Pinia + Vite。
- **单仓库 npm workspaces**：不是 pnpm workspace。

## 2. 后端技术栈

| 维度 | 当前选型 | 说明 |
|---|---|---|
| 语言 | TypeScript | 后端、类型包、脚本统一 TS |
| 运行时 | Node.js ≥ 18 | 不使用 Bun |
| 服务框架 | **Express 4** | 不是 Fastify/NestJS |
| 开发运行 | `tsx watch` | 开发脚本 `apps/server` 的 `dev` 为 `tsx watch src/index.ts` |
| 生产运行 | `tsx src/index.ts` | `apps/server` 的 `start` |
| 数据库访问 | **`pg` + 手写 SQL** | 没有 Prisma/Drizzle |
| 校验 | 手写业务校验 | 没有 zod schema 运行时 |
| 函数沙箱 | `new Function` + 受限注册 | 仅 TypeScript；Python 仅占位；**没有真正进程/资源隔离** |
| 自动化 | `RuleScheduler` | interval/cron 轮询 + ChangeBus 事件触发 |
| Workflow | `workflow-builder` 包 | 图执行、版本、运行历史 |
| MCP | `@modelcontextprotocol/sdk` | Streamable HTTP + stdio 桥 |
| 语音识别 | `sherpa-onnx-node` | 本地 SenseVoice + Silero VAD |
| 关系库 MySQL 源 | `mysql2` | 仅源连接读取；主元数据仍为 PostgreSQL |
| 测试 | Vitest / Node QA 脚本 / Playwright | 见根目录 scripts |

## 3. 前端技术栈

| 维度 | 当前选型 | 说明 |
|---|---|---|
| 框架 | **Vue 3** + Vite 5 + TypeScript | Composition API |
| UI | **Element Plus** | 不是 Naive UI |
| 状态 | **Pinia** | 用于全局状态 |
| 请求 | **axios** | 不是 TanStack Query |
| 路由 | Vue Router v4 | |
| 图表 | **ECharts / vue-echarts** | 属性图表、应急关系图 |
| Markdown | `markdown-it` | AIP Chat 渲染 |
| 工作流编辑器 | `@vue-flow/core` | 仅 Workflow Builder 使用图编辑画布 |
| 样式 | 自定义 CSS + Element Plus | 不使用 Tailwind |
| 表单校验 | Element Plus 表单 + 手写规则 | 不使用 VeeValidate/zod |

## 4. 函数运行时分期决策

- `OntologyFunction.language` 保留 `typescript` 和 `python` 枚举；
- 一期只执行 TypeScript；Python 仅占位，`invoke`/执行返回未实现；
- 当前 `TypeScriptFunctionSandbox` 使用 `new Function`，**不是生产级隔离**；生产应替换为 `@isolated-vm`、worker 或独立进程。

## 5. 图与可视化

- 本体图拓扑：PostgreSQL `link_instance` 邻接表；
- 关系图谱：前端 ECharts Graph（应急等页面）和对象链接查询 API；
- 工作流图编辑：`@vue-flow/core`；
- 没有 Neo4j / G6 / Cytoscape 运行时依赖。

## 6. 工作区结构（npm workspaces）

```
ontology/
├── docs/
├── packages/
│   ├── ontology-core/       # 类型、元数据仓库、函数沙箱、Automation、Application、Scenario
│   ├── data-integration/    # S1 源连接/映射/探测
│   ├── ai-orchestration/    # LLM 网关、AIPAgent、工具
│   ├── workflow-builder/    # Workflow 引擎
│   ├── emergency-response/  # 应急响应领域服务
│   ├── enterprise-biz/      # 旧人事域示例
│   ├── analysis-explorer/   # 契约占位
│   ├── app-builder/         # 契约占位
│   └── governance/          # 契约占位
├── apps/
│   ├── server/              # Express 聚合服务（4000）
│   └── web/                 # Vue 3 前端（5173）
├── scripts/                 # seed / sync / QA
└── package.json
```

## 7. 选型取舍

- 原型阶段优先“少依赖、可直接运行”：Express + raw `pg` + Vite + Element Plus；
- 没有采用 Fastify/NestJS/Bun/Prisma 等替代方案；
- 如果进入生产，优先补：
  1. 函数执行隔离与超时；
  2. S6 RBAC/审计；
  3. 前端查询缓存/状态管理规范化；
  4. 数据库迁移体系（当前主要靠 SQL 文件和手工执行）。
