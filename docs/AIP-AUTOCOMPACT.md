# AIP 自动上下文压缩（autocompact）

AIP Chat 的长会话不再只依赖“保留最近 20 条消息”的窗口：

- 服务端按会话从数据库读取完整历史；
- 历史接近当前模型的上下文预算时，自动把较早内容压缩成一份摘要；
- 摘要持久化在会话上，后续请求复用；
- 最近若干轮原始消息保留，当前用户消息不参与压缩；
- 摘要生成失败时安全降级到原有的滑动窗口裁剪。

## 触发

在 `apps/server/src/aip-compaction.ts` 中：

```text
触发阈值 = 模型 contextWindow × 0.45 - systemPrompt/当前消息预算
保留最近 ≈ 模型 contextWindow × 0.20，最多 8000 tokens、最少 1200 tokens
```

触发条件：

- 摘要 + 未被摘要覆盖的原始消息超过阈值；
- 至少有可拆分出来的较早消息；
- 当前模型可解析。

摘要生成与对话使用同一个 Agent 模型；摘要请求只发系统提示和历史文本，不携带工具。

## 存储

`aip_conversation` 新增字段：

```sql
context_summary TEXT
compacted_through_message_id TEXT
compacted_at TIMESTAMPTZ
```

- `context_summary`：压缩后的摘要
- `compacted_through_message_id`：摘要覆盖到的最后一条消息 id
- `compacted_at`：最后一次压缩时间

已有数据库执行：

```bash
psql "$DATABASE_URL" -f packages/ontology-core/sql/aip-compaction.sql
```

`schema.sql` 也已包含这些字段，供新数据库使用。

## 请求流程

1. 收到 `/api/aip/agent/:id/stream`；
2. 在追加当前用户消息前，读取该会话的完整消息历史和已有压缩状态；
3. 追加当前用户消息；
4. 基于历史 + 模型上下文预算判断是否需要压缩；
5. 需要时调用当前模型生成摘要，保存摘要和覆盖边界；
6. 把“摘要（system）+ 最近消息”交给 AIP Agent；
7. 摘要失败时退回原来的 `trimHistory` 滑动窗口。

前端仍会传最近 20 条作为兜底，但服务端在会话存在时优先使用数据库历史。这样不会因为前端窗口太小而丢失可供压缩的较早内容。

## 界面表现

- 压缩发生时，SSE 推送 `context_compacted` 事件，AIP Chat 弹出提示；
- 会话列表中会显示“已自动压缩”标记；
- 旧消息仍保留在聊天记录中，不会从数据库删除；
- 模型看到的是摘要 + 最近轮次，而不是全部旧消息。

## 相关文件

- `apps/server/src/aip-compaction.ts`
- `apps/server/src/index.ts`（stream 路由接入）
- `packages/ontology-core/sql/aip-compaction.sql`
- `packages/ontology-core/src/types.ts`
- `packages/ontology-core/src/metadata-repository.pg.ts`
- `apps/web/src/pages/AIPPage.vue`
