# Workflow Builder（实现态）

> 更新日期：2026-12-23
> 代码：`packages/workflow-builder` + `apps/web/src/pages/workflow` + `/api/workflows` 路由。

## 1. 定位

Workflow Builder 是在 Ontology 与 Automation 之上的一层**图式流程编排**：

- 将 Trigger、Action、Function、条件分支、循环、子流程、LLM、人工节点串成一个流程；
- 支持定时/对象事件触发；
- 支持版本发布/回滚、运行历史和人工节点恢复；
- 与 Automation 分开存储和运行，互不覆盖。

## 2. 节点类型

| 类型 | 说明 |
|---|---|
| `trigger` | 流程起点；config 支持 schedule（interval / cron）或 event（objectType/changeTypes/debounceMs/batchMode） |
| `action` | 触发 Ontology Action |
| `function` | 调用 Ontology Function |
| `fork` | 条件分支；支持内联 condition 或 conditionFunction |
| `join` | 分支汇合 |
| `llm` | 调用 OpenAI 兼容 LLM；默认读取 `AIP_BASE_URL` / `AIP_MODEL` / `AIP_API_KEY` |
| `loop` | 遍历 items 或对象查询结果，执行 action/function |
| `subgraph` | 调用另一个 Workflow |
| `human` | 人工节点；运行进入 waiting，后续可恢复 |

## 3. 执行语义

- 一个流程 = `trigger + action/function/fork/join/loop/llm/subgraph/human` 图；
- 流程按 `workflow.graph` 顺序执行；节点失败会记录 node run，并停止/标记失败；
- `human` 节点进入 `waiting`，运行记录保存等待节点；
- 通过 `POST /api/workflow-runs/:id/resume` 提交人工输入后恢复；
- 流程发布后，运行时使用**发布快照**（`workflow_version`），编辑草稿不会直接影响运行；
- 定时调度由 `WorkflowRuntime` 以 10 秒 tick 轮询，支持 interval 与 5 字段 cron；
- 事件触发通过平台 ChangeBus 的对象写入事件触发，支持 changeTypes / debounce / batchMode（按对象或按类型合并）。

## 4. 数据表

DDL：`packages/workflow-builder/sql/schema.sql`

- `workflow`：apiName、displayName、description、status、graph、version、published_version
- `workflow_run`：运行状态、触发上下文、节点运行结果、等待节点、context/graph 快照
- `workflow_version`：发布版本快照与回滚记录

## 5. API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET/POST | `/api/workflows` | 列表/创建 |
| GET/PUT/DELETE | `/api/workflows/:apiName` | 详情/保存草稿/删除 |
| POST | `/api/workflows/:apiName/validate` | 校验图定义 |
| POST | `/api/workflows/:apiName/run` | 手动运行 |
| POST | `/api/workflows/:apiName/publish` | 发布当前草稿 |
| GET | `/api/workflows/:apiName/versions` | 版本列表 |
| POST | `/api/workflows/:apiName/versions/:version/rollback` | 回滚到指定版本 |
| GET | `/api/workflows/:apiName/runs` | 运行历史 |
| GET | `/api/workflow-runs/:id` | 运行详情 |
| POST | `/api/workflow-runs/:id/resume` | 恢复人工节点 |

## 6. 前端

- `/s2/workflows`：工作流列表
- `/s2/workflows/:apiName`：Vue Flow 编辑器；节点配置在右侧面板编辑
- 运行时/历史通过运行接口查看
- 节点类型与 `WorkflowNodeType` 一致

## 7. 当前边界

- 没有 Workflow 级 RBAC/审计；执行使用平台身份；
- 没有 Scenario 上下文绑定（Workflow 运行使用主本体数据）；
- LLM 节点使用独立 env 配置，不走 AIP Provider/Agent 配置；
- 没有可视化运行轨迹回放，仅有运行记录与节点结果；
- 人工节点没有通知中心集成；
- `subgraph`、`loop`、`join` 等高级节点的错误与超时策略属于当前基础实现，生产需要补齐。
