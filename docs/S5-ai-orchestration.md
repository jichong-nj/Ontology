# S5 AI 决策编排子系统 — 实现文档

> 对标 Palantir：AIP（LLM 函数 / 语义搜索 / 智能体编排 / Ontology 增强生成）
> 定位：以 Ontology 语义为底座，提供本体感知的智能体、工具调用、多模型配置与评测/观测基础。

## 1. 概述

S5 把 LLM 能力深度融入 Ontology。当前实现不是把 AI 当作外挂聊天框，而是让模型通过工具直接访问本体：

- **智能体**：多步工具调用（查询对象、调用函数、触发 Action、跑自动化、建模、创建值类型/共享属性等）。
- **本体感知生成**：系统提示词 + 工具 schema + 对话历史；不把通用聊天当作主要形态。
- **语义搜索/文档 RAG**：当前以对象查询/工具检索为主；没有独立的向量检索服务与 `/api/s5/semantic-search` 端点。
- **自然语言问数（NL2Query）**：通过 `get_instances`、`aggregate`、`histogram`、`search_around`、受限 SQL 等工具落地。
- **多模型配置**：Provider → Model → Agent 三层；Agent 保存默认模型，AIP Chat 显示当前模型。

历史设计中的“LLM 函数（`language='llm'`）”“`LLMProvider` 抽象”没有作为独立功能落地；当前重点是 **AIPAgent + OpenAI 兼容网关 + 工具集合**。

## 2. 边界与依赖

### 上游
- **S2 Ontology 内核**：对象/关系/函数/Action/自动化/建模能力。
- **S1 数据接入**：源表探测、只读源查询（`run_sql` 启用时）。
- **S6 权限与治理**：**当前未实现运行时 RBAC/审计**。AIP 工具在平台进程身份下执行，没有按用户/角色过滤。

### 下游
- **S4 Apps**：当前没有把 AIP 决策组件嵌入应用；Apps 与 AIP Chat 是独立入口。
- **S3 探索**：AIP 可调用探索工具，AIP 结果不回写探索页上下文。

### 不在范围内
- ❌ 自研大模型/训练。
- ❌ 独立向量数据库与完整文档 RAG 管道。
- ❌ 完整多租户/权限审计。

## 3. 当前功能

### F5.1 多模型配置
- Provider：OpenAI 兼容 base URL、API Key、模型探测。
- Model：`apiName`、`contextWindow`、`maxTokens`、`isReasoning` 等。
- Agent：systemPrompt、modelScope、defaultModelId、temperature、enabledTools、objectTypes、maxSteps。
- 修复过模型保存回退问题：显式选择的默认模型如果不在旧 `modelScope` 中，会自动加入 `modelScope`，不再被强制改回旧模型。

### F5.2 AIP Chat
- `POST /api/aip/agent/:id/stream`：SSE 流式对话。
- 事件包括：`call`、`call_status`、`thought`、`reply_chunk`、`action`、`result`、`usage`、`context_compacted`、`session_stats`、`done`、`error`。
- `POST /api/aip/agent/:id/run`：非流式兼容。
- 前端 AIP 页面显示：
  - 当前 Agent 和当前模型
  - 思考、工具调用、结果、回复
  - 会话列表、历史消息、草稿创建卡片
  - 上下文占用/token/缓存/速度观测栏

### F5.3 AIP 工具组
当前 Agent 通过工具组启用能力：

```text
functions, actions, rules, explore, alerts, sql, modeling, delete,
shared_properties, workflows
```

默认工具数为 **41**（启用 `sql` 后为 **42**）。主要工具：

- 函数：`list_functions` / `invoke_function`
- 动作：`list_actions` / `trigger_action`
- 自动化：`list_rules` / `run_rules`（兼容入口；运行时表已演进为 Automation）
- 对象查询：`list_object_types` / `inspect_object_type` / `get_instances` / `get_object_links` / `search_around` / `aggregate` / `histogram`
- 建模：`create_object_type` / `create_link_type` / `add_object_type_property` / `create_function` / `delete_function` / `compute_derived`
- 值类型/共享属性：
  - `list_value_types` / `create_value_type` / `update_value_type` / `delete_value_type`
  - `list_shared_properties` / `create_shared_property` / `update_shared_property` / `delete_shared_property`
  - 对象属性可设置 `valueType` 或 `sharedRef`；服务端校验引用存在
- 数据源：`list_source_connections` / `list_source_tables` / `inspect_source_table`
- 实例/关系同步：
  - 对象类型同步由 API `POST /api/s2/object-types/:apiName/sync` 提供
  - 关系类型同步由 API `POST /api/s2/link-types/:apiName/sync` 提供
  - AIP 的 `create_link_type` 默认在创建后尝试同步，外键模式使用 `foreignKey + targetKeyProperty`，中间表模式使用 `junctionTable + sourceColumn/targetColumn`
- `run_sql`：仅 `sql` 工具组启用时可用的受限只读 SELECT；不是所有 Agent 默认能力。

### F5.4 流式工具调用与模型兼容
- `OpenAICompatibleLLM.chatStream` 支持原生 `tool_calls`。
- 对部分模型把工具调用输出为 XML/DSML 文本的情况，`parseXmlToolCalls` 兜底解析：
  - 标准 XML：`<tool_call><function=...>`
  - DeepSeek DSML：`<｜｜DSML｜｜ invoke name="...">...`
- 流式输出会在出现 `<tool_call` 或 `<｜｜DSML｜｜` 标记时停止把后续内容当作正文推送，避免工具调用文本泄漏给用户。
- DSML wrapper（`<｜｜DSML｜｜ calls>`）会被清理。
- 单次调用支持 `usage` 解析（OpenAI / DeepSeek / cache 字段归一化），并发出 usage 事件。

### F5.5 本地语音输入
- 浏览器端 16kHz 采集、能量 VAD 分句、每句即时转写；
- 后端本地 SenseVoiceSmall INT8 + Silero VAD；
- 停止后调用当前 AIP Agent 默认模型做去口头禅/标点整理，失败回退原文；
- 录音条右侧显示麦克风/停止，单行字幕自动滚动；
- 模型文件位于 `apps/server/models/voice/`（约 239MB，`.gitignore`），不需要 DSH 服务；
- 详见 [AIP-VOICE.md](AIP-VOICE.md)。

### F5.6 自动上下文压缩
- 服务端读取完整会话历史；接近模型窗口时把较早消息压缩为摘要并持久化；
- 摘要 + 最近消息继续对话；压缩事件通过 SSE 推送，前端有提示和会话“已自动压缩”标记；
- 失败回退到 `trimHistory` 滑动窗口；
- 详见 [AIP-AUTOCOMPACT.md](AIP-AUTOCOMPACT.md)。

### F5.7 会话观测
- 上下文占用环 + 构成面板（系统提示词/工具定义/对话消息）；
- 会话累计轮/步、token、缓存命中、tok/s；
- 会话级 `session_stats` 持久化；
- 详见 [AIP-OBSERVABILITY.md](AIP-OBSERVABILITY.md)。

### F5.8 MCP
- `POST /mcp` 使用与内置 Agent 同一套工具（默认 41 个，启用 sql 为 42 个）；
- 支持 Streamable HTTP 与 `apps/server/mcp-stdio.mjs` stdio 桥；
- 可配置 `MCP_TOOL_GROUPS` 与 `MCP_TOKEN`；
- 详见 [MCP.md](MCP.md)。

## 4. LLM 网关契约（当前实现）

`packages/ai-orchestration/src/llm-gateway.ts` 当前导出的是：

```ts
interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
}
interface LLMRequest {
  model: string;
  messages: ChatMessage[];
  temperature: number;
  maxTokens?: number;
  tools?: ToolSpec[];
  toolChoice?: 'auto' | 'none' | { type: 'function'; function: { name: string } };
}
interface LLMResponse {
  content: string | null;
  reasoningContent?: string;
  finishReason?: string | null;
  usage?: LLMUsage;
  toolCalls: ToolCall[];
}
```

`OpenAICompatibleLLM` 是当前唯一实现；通过 `fetch` 调 `/chat/completions`，支持流式 SSE 与 usage 解析。不存在独立的 `LLMProvider` 类/接口。

## 5. 工具与模型边界

- AIP 工具有模型可见的 JSON Schema；参数错误/工具失败会以结果返回给模型继续推理。
- 旧版 S5 设计里的 `/api/s5/*` 路由没有实现；实际前缀为 `/api/aip/*` 与 `/api/voice/*`。
- 语义搜索没有独立 REST/向量检索实现，当前能力通过对象查询和工具调用完成。
- NL2Query 没有独立端点，通过工具调用落地。

## 6. 与 Palantir 的裁剪说明

| Palantir 能力 | 本系统处理 |
|---|---|
| AIP 智能体 / 工具编排 | ✅ 核心已实现：OpenAI 兼容工具调用、多步 Agent、SSE |
| AIP Logic（可视化编排） | ⚠️ 尚未实现独立 Logic 可视化；Workflow Builder 提供图式流程编排，AIP 是可调用者 |
| 语义搜索 / Ontology RAG | ⚠️ 以工具查询为主；没有独立向量检索与文档 RAG 管道 |
| 自然语言问数 | ✅ 通过对象查询工具落地 |
| 多模型配置 | ✅ Provider/Model/Agent 三层；OpenAI 兼容网关 |
| 权限与审计 | ❌ 当前无运行时 RBAC/审计（S6 未实现） |
| 本地语音输入与整理 | ✅（非 Palantir 对应项，是本平台新增能力） |
