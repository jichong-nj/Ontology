# AIP 会话观测：上下文、轮数、步数、tok/s、缓存命中

AIP Chat 输入框上方新增了一条与 DSH 类似的观测栏，包含：

- 上下文占用环与百分比
- 点击环打开上下文构成面板：
  - 系统提示词
  - 工具定义
  - 对话消息
- 本轮/会话累计轮数和步数
- 解码速度 tok/s
- 累计 token 消耗
- 缓存命中率

## 数据来源

### 上下文占用

每轮请求开始时，服务端估算：

```text
系统提示词 = fullCfg.systemPrompt 的 token 估算
工具定义   = buildAgentTools(...).specs 的 JSON 长度估算
对话消息   = 实际传给模型的 trimmedHistory + 当前用户消息
```

模型返回后，使用供应商 usage 中的 `prompt_tokens` 校准 `usedTokens` 和百分比。百分比按当前模型 `contextWindow` 计算；没有配置窗口时显示 `--%`。

### 轮数 / 步数

- 轮数：该会话中的用户消息数；当前请求算一轮。
- 步数：本次会话中 AIP Agent 发起模型调用的次数，包含工具调用后的后续模型调用。

### token / 速度 / 缓存

`OpenAICompatibleLLM` 会把以下供应商字段统一成内部 `LLMUsage`：

- `prompt_tokens` / `input_tokens`
- `completion_tokens` / `output_tokens`
- `total_tokens`
- `prompt_tokens_details.cached_tokens`
- `prompt_cache_hit_tokens`
- `cache_read_input_tokens`
- `completion_tokens_details.reasoning_tokens`

AIP Agent 的每次模型调用会发出 `usage` 事件，包含本次调用的 token 与耗时：

```ts
{ type: 'usage', step, usage, elapsedMs, ttftMs, decodeMs }
```

服务端据此累计：

- `inputTokens`、`outputTokens`、`cachedTokens`
- `decodeMs`、`decodeTokens`（用来算 tok/s）
- 总 token = input + output
- 缓存命中 = cached / input
- tok/s = decodeTokens / decodeMs

这些累计值写入 `aip_conversation.session_stats`，刷新页面、切换会话后仍能显示。SSE 每轮还会发送 `session_stats` 事件，让观测栏实时更新。

## 存储

`aip_conversation` 增加：

```sql
session_stats JSONB NOT NULL DEFAULT '{}'::jsonb
```

迁移：

```bash
psql "$DATABASE_URL" -f packages/ontology-core/sql/aip-conversation-stats.sql
```

## 主要代码

- `apps/server/src/index.ts`：stream 路由中计算 context、累计 stats、持久化
- `packages/ai-orchestration/src/llm-gateway.ts`：解析供应商 usage
- `packages/ai-orchestration/src/agent.ts`：发出 usage 事件与计时
- `apps/web/src/pages/AIPPage.vue`：观测栏和上下文构成浮层
- `apps/web/src/api.ts`：DTO 类型

## 说明

- 上下文构成中的 system/tools/messages 是估算值；已消耗 token 和缓存命中来自供应商 usage。
- 部分本地模型不返回 usage 时，会保留上下文估算和轮/步统计，但 token/s 与缓存命中不会显示。
- `usage` 只统计对话模型的调用；自动压缩摘要调用暂不计入会话 stats。
