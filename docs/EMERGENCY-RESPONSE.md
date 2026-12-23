# 应急响应（Emergency Response）实现态

> 更新日期：2026-12-23
> 代码：`packages/emergency-response` + `/api/emergency/*` + `apps/web/src/pages/emergency/*`。
> 该模块是平台上的一个示例业务域，不是独立的权限/租户域。

## 1. 领域模型

`packages/emergency-response/src/definitions.ts` 定义了一套应急对象类型和关系类型，主要包括：

- 事件/案件：`PublicOpinionEvent`、`EmergencyResponse`
- 文档：`Document`、`DispatchRecord`、`BorrowRecord`、`TransferRecord`、`PublishRecord`
- 案件与任务：`DocumentCandidate`、`CaseEntityRef`、`VerificationTask`、`VerificationResponse`、`InspectionTask`、`InspectionReport`
- 分析结果：`ExtractedEntity`、`ClosureReport`、`AnalysisRun`、`RiskFinding`
- 关系包括 DispatchRecord→Document、BorrowRecord→Document、VerificationTask→Case/Org/Document、InspectionTask→Case/Org/Document 等。

这些对象主要存储在 `object_write`，关系存储在 `link_instance`；应急包不额外创建业务表。

## 2. 能力

- 业务系统上报事件并创建应急响应案件；
- 文档候选、案件数据池成员、人工加入实体；
- 核查任务/检查任务的全流程：下发、接收、提交、单位回复、检查报告；
- 风险实体与实体引用状态处理；
- AI 能力：
  - `extractFromText`：从事件/文档文本抽取单位、人员、文档、线索；
  - `analyzeCaseText`：案件研判、风险目标、建议动作；
  - `generateClosureDraftText`：生成结案草稿。
- 应急 AI 默认使用环境变量：
  - `AIP_BASE_URL`（默认 `http://127.0.0.1:8731/v1`）
  - `AIP_MODEL`（默认 `halogen-qwen3.8-flash-next`）
  - `AIP_API_KEY`
  - 不经过 AIP Provider/Agent 配置；网络/模型失败时降级为空结果或人工处理提示。

## 3. API 分组

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/api/emergency/events` | 上报事件并创建案件 |
| GET | `/api/emergency/cases` | 案件列表 |
| GET | `/api/emergency/cases/:id` | 案件详情 |
| GET | `/api/emergency/cases/:id/graph` | 案件关系图 |
| GET | `/api/emergency/cases/:id/candidates` | 文档/实体候选 |
| POST | `/api/emergency/candidates/:id/accept` / `reject` | 接受/拒绝候选 |
| GET | `/api/emergency/inbox` | 业务端待办 |
| GET | `/api/emergency/cases/:id/tasks` | 任务列表 |
| POST | `/api/emergency/tasks/:id/receive` / `submit` | 接收/提交任务 |
| GET | `/api/emergency/cases/:id/analysis` | 最新研判 |
| POST | `/api/emergency/cases/:id/analyze` | 执行分析 |
| POST | `/api/emergency/cases/:id/manual-entity` | 手工加入实体 |
| POST | `/api/emergency/cases/:id/inspection-task` | 创建检查任务 |
| GET | `/api/emergency/cases/:id/extracted` | 抽取候选实体 |
| POST | `/api/emergency/extracted/:id/accept` / `reject` | 接受/拒绝抽取结果 |
| POST | `/api/emergency/cases/:id/ref-status` | 设置实体引用状态 |
| POST | `/api/emergency/cases/:id/closure-draft` | 生成结案草稿 |
| POST | `/api/emergency/cases/:id/close` | 结案 |

## 4. 前端页面

- `/emergency`：案件列表
- `/emergency/inbox`：模拟业务端待办/核查任务
- `/emergency/:id`：案件详情、关系图、候选、任务、AI 研判、结案

## 5. Seed / bootstrap

```bash
npm run seed:emergency
npm run seed:emergency-workflow
```

`seed:emergency` 使用应急包内的对象类型/自动化定义和示例数据；`seed:emergency-workflow` 另外创建工作流示例。

## 6. 当前边界

- 没有独立 RBAC/租户隔离；
- AI 判断用于辅助，最终采纳/结案由人工接口完成；
- 应急对象和关系仍在主 Ontology 中，没有单独 schema；
- 业务端“接收/提交”是平台内模拟界面，不是真实外部业务系统集成；
- 当前没有独立审计日志；AI 抽取/研判结果以本体对象/字段保存，具体取决于 seed 与调用流程。
