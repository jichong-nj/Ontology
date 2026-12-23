# 文档索引

本目录包含项目各子系统的需求、设计、实现基线与接入文档。`IMPLEMENTATION-STATUS.md` 是当前实现的对照基线；旧的 S0~S7 文档保留设计背景，与实现冲突处以实现基线和代码为准。

| 文档 | 子系统 | 一级功能 |
|---|---|---|
| [S0-storage-design.md](S0-storage-design.md) | 存储设计总纲 | 统一 PG 单一事实库 · 邻接表图拓扑 · 表结构示意 |
| [S1-data-integration.md](S1-data-integration.md) | 数据接入与映射 | F1.1 数据源连接 · F1.2 数据映射 · F1.3 质量校验 · F1.4 血缘目录 |
| [SYNC-CONFIG.md](SYNC-CONFIG.md) | 数据同步配置（实现态） | 全量/增量 · 游标 · 固定间隔/Cron · 运行状态 |
| [S2-ontology-core.md](S2-ontology-core.md) | Ontology 内核 | F2.1 对象类型 · F2.2 关系类型 · F2.3 属性/派生 · F2.4 接口 · F2.5 动作 · F2.6 函数 · F2.7 接口方法运行时引擎 |
| [SCENARIO-WORLD-CUP.md](SCENARIO-WORLD-CUP.md) | Scenario 情景推演 | Scenario/Step 沙盒 · World Cup 预测模型 · asOfStep 快照 · 分支 · 演示工作台 |
| [S3-analysis-explorer.md](S3-analysis-explorer.md) | 分析与探索 | F3.1 对象浏览器 · F3.2 图表分析 · F3.3 图谱探索 |
| [APP-BUILDER.md](APP-BUILDER.md) | Apps Builder（实现态） | 页面 + 组件 + 数据绑定 + 发布/运行 · Scenario 上下文 |
| [S4-app-builder.md](S4-app-builder.md) | 应用构建 | F4.1 低代码应用 · F4.2 对象视图 · F4.3 仪表盘看板 |
| [S5-ai-orchestration.md](S5-ai-orchestration.md) | AI 决策编排 | F5.1 语义搜索 · F5.2 LLM 函数 · F5.3 智能体 · F5.4 NL2Query |
| [WORKFLOW-BUILDER.md](WORKFLOW-BUILDER.md) | Workflow Builder | 图式工作流 · 定时/事件触发 · 人工节点 · 版本/运行历史 |
| [EMERGENCY-RESPONSE.md](EMERGENCY-RESPONSE.md) | 应急响应 | 应急对象模型 · 案件/核查任务 · AI 抽取研判 |
| [S6-governance.md](S6-governance.md) | 权限与治理 | F6.1 角色权限 · F6.2 定义治理 · F6.3 审计日志（当前仅契约） |
| [MCP.md](MCP.md) | MCP 接口 | Streamable HTTP · stdio 桥 · 工具组 · 鉴权 |
| [AIP-VOICE.md](AIP-VOICE.md) | AIP 语音输入 | 本地 SenseVoice · 流式分段 · 实时字幕 · 停止后整理 |
| [AIP-AUTOCOMPACT.md](AIP-AUTOCOMPACT.md) | AIP 自动压缩 | 长会话摘要 · 持久化 · 摘要+最近消息 |
| [AIP-OBSERVABILITY.md](AIP-OBSERVABILITY.md) | AIP 会话观测 | 上下文占用 · 轮/步 · tok/s · 缓存命中 |
| [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md) | 当前实现基线 | 当前包/表/功能 · 与设计文档的差异 · 已知缺口 |

> 总纲与项目说明见根目录 [../README.md](../README.md)。
