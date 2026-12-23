# Ontology MCP 接口

把系统内智能体的工具集通过 **MCP（Model Context Protocol）** 暴露给外部客户端；工具与内置智能体**同一套实现**。

> 当前实现（2026-12）：默认暴露 **41 个工具**，启用 `sql` 工具组后为 **42 个工具**。
> 本文件描述 `apps/server` 的实际行为；如与旧版截图或旧文档冲突，以本文件为准。

## 端点

### Streamable HTTP

- 地址：`POST http://127.0.0.1:4000/mcp`
- 模式：无状态、JSON 响应
- 能力：只声明 `tools`，不提供 `resources` / `prompts`
- `GET /mcp`、`DELETE /mcp` 返回 `405 Method Not Allowed`
- 工具调用结果以 MCP `content: [{ type: "text", text }]` 返回；工具内部异常会返回 `isError: true` 和 `ERROR: ...` 文本

### stdio 桥

给只支持 stdio 的桌面客户端（例如 Claude Desktop）：

```bash
cd apps/server
MCP_URL=http://127.0.0.1:4000/mcp node mcp-stdio.mjs
```

设置 `MCP_TOKEN` 时同时传入：

```bash
MCP_URL=http://127.0.0.1:4000/mcp MCP_TOKEN=xxx node mcp-stdio.mjs
```

## 工具组与工具数量

当前工具组：

| 工具组 | 说明 |
|---|---|
| `functions` | 列出与调用 Ontology 函数 |
| `actions` | 列出与触发 Action |
| `rules` | 列出与手动运行自动化规则 |
| `explore` | 对象类型、实例、关系、聚合、直方图 |
| `alerts` | 查询 Alert 对象 |
| `sql` | 受限 NL2SQL（只读 SELECT + 表白名单）；**默认关闭** |
| `modeling` | 数据源探测、对象/关系类型、函数、Action、规则、派生属性、值类型创建/更新等 |
| `delete` | 删除对象类型/关系/动作/规则/值类型/共享属性/工作流 |
| `shared_properties` | 列出、创建、更新共享属性 |
| `workflows` | 列出工作流 |

默认值：

```text
functions, actions, rules, explore, alerts, modeling, delete, shared_properties, workflows
```

因此默认是 **41 个唯一工具**；加入 `sql` 后是 **42 个唯一工具**。

可用环境变量覆盖：

```bash
MCP_TOOL_GROUPS=explore,functions   # 只读场景建议
MCP_TOOL_GROUPS=functions,actions,rules,explore,alerts,sql,modeling,delete,shared_properties,workflows  # 全部
```

> 注意：`modeling` 组包含 `list_functions` 和 `invoke_function`，与 `functions` 组有重复。这是当前工具组定义的实际行为。

## 鉴权

- 设置 `MCP_TOKEN` 后，HTTP 端点要求：

```text
Authorization: Bearer <MCP_TOKEN>
```

- 未设置 `MCP_TOKEN` 时不做鉴权，仅适合可信的本机开发环境。

## 客户端配置

### Claude Desktop（stdio）

将路径替换成实际项目路径：

```json
{
  "mcpServers": {
    "ontology": {
      "command": "node",
      "args": ["/home/jichong/Projects/Ontology/apps/server/mcp-stdio.mjs"],
      "env": { "MCP_URL": "http://127.0.0.1:4000/mcp" }
    }
  }
}
```

如设置了 HTTP token：

```json
{
  "mcpServers": {
    "ontology": {
      "command": "node",
      "args": ["/home/jichong/Projects/Ontology/apps/server/mcp-stdio.mjs"],
      "env": {
        "MCP_URL": "http://127.0.0.1:4000/mcp",
        "MCP_TOKEN": "xxx"
      }
    }
  }
}
```

### Streamable HTTP 客户端

```text
url: http://127.0.0.1:4000/mcp
headers: Authorization: Bearer <MCP_TOKEN>   # 如已设置
```

每种客户端的配置字段略有差异；以客户端支持的 Streamable HTTP 配置为准。

## 安全提示

- MCP 默认工具组包含 `modeling`、`delete`、`create_*`、`trigger_action` 等管理与写入能力；
- 默认**没有** RBAC、工具级审批和独立 MCP 审计；
- 后端当前通过 `app.listen(PORT)` 监听端口，实际会绑定网络接口；不要直接暴露到公网；
- 外部接入建议：
  - 至少设置 `MCP_TOKEN`；
  - 用 `MCP_TOOL_GROUPS` 限制工具组；
  - 只读 Agent 使用 `explore`（必要时加 `functions`）；
  - 通过防火墙/反向代理限制访问来源；
- 外部 Agent 不读取系统内部 AIP 的系统提示词；服务端校验（值类型、query/edit 只读隔离等）仍然生效，但“创建前确认”等提示词级约束不会自动生效；
- MCP 服务本身不调用 LLM；模型、提示词、对话循环由外部 Agent 负责。

## 当前运行态提醒

当前开发环境中后端进程未设置 `MCP_TOKEN`，因此本机 `/mcp` 可以匿名访问。这只适合作开发和调试使用；对外提供前应先设置 token 并限制工具组。

## 自测

```bash
# 查看工具数量与工具名
node -e "import('@modelcontextprotocol/sdk/client/index.js').then(async ({Client})=>{const {StreamableHTTPClientTransport}=await import('@modelcontextprotocol/sdk/client/streamableHttp.js');const c=new Client({name:'t',version:'1'});await c.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:4000/mcp')));const r=await c.listTools();console.log(r.tools.length, r.tools.map(t=>t.name).join(','));await c.close();})"
```

当前实测结果：`tools/list` 返回 41 个工具（未启用 `sql`），调用 `list_object_types` 正常返回 Ontology 对象类型。
