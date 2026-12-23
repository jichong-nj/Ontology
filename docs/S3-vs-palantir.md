# 对标 Palantir Foundry Ontology（公开资料）实现差距分析

> 依据 Palantir 公开资料（Foundry Ontology 五原语 / 三层级：Semantic、Kinetic、Dynamic；
> Action Types、Functions、Interfaces、AIP Logic、OSDK、Ontology MCP 等）对当前实现做差距盘点。
> 结论先行：**核心建模能力（对象/关系/派生/动作/函数/接口）与原语一一对应，方向正确；
> 差距集中在"生产级完备性"而非"架构概念"**——即 Palantir 把这些原语做成平台能力，
> 而我们目前是单租户、内存沙箱、单库落地的可运行原型。

## 1. 原语映射对照（已实现 vs Palantir）

| Palantir 原语 | 我们的实现 | 状态 | 备注 |
|---|---|---|---|
| Object Types | `ObjectType` + `object_write`（可写侧）/ 源表（只读侧） | ✅ 对应 | 区分只读源端与本体制可写侧，符合"源端只读、动作不回写"约束 |
| Properties / Derived Properties | `PropertyDef.derived` + `reducer`（`countLinks`/`avgLinks`） | ✅ 对应 | Palantir 派生属性同样由函数/聚合计算、不落库；我们已实现 avgLinks 聚合对端属性 |
| Link Types | `LinkType` + `link_instance` | ✅ 对应 | 支持 one-to-one/one-to-many/many-to-one/many-to-many；外键与中间表模式；自选主键仍未实现 |
| Action Types | `ActionType` + `effect{kind:function\|write}` + preconditions | ⚠️ 部分 | 已支持 preconditions 前置校验；仍缺 `validationNotifications`、`formedFrom`、完整表单回填/审计 |
| Functions | `OntologyFunction` + `TypeScriptFunctionSandbox` | ⚠️ 部分 | 仅 TS 可执行；缺 Python 运行时、缺"函数即本体一等公民"的 UI/版本治理 |
| Interfaces | `InterfaceDef` + 接口方法 | ✅ 框架在 | 多态运行时引擎在，但无实际接口/实现样例落地 |
| Scheduling / Automation | `automation` + `RuleScheduler` + ChangeBus 事件 + staged effects | 🆕 新增 | 支持 cron/interval、对象写入事件、多 effect、通知/webhook、级联防护、运行历史与人工审批；无源端 CDC |

## 2. 关键差距（按重要性排序）

### G1. 派生属性的"实时性"与 Palantir 有差异
- Palantir 派生属性是**查询时计算**（物化视图/函数式），始终最新。
- 我们 `avgWorkHours` 在 `computeDerived` 时实时算（✅），但离职风险标记 `dimissionRisk`
  是**被函数写入 `object_write` 的快照值**，不会随 `workHours` 变化自动失效。
- **问题**：快照属性与源数据可能不一致（脏读风险）。
- **建议**：要么把 `dimissionRisk` 也做成派生属性（`expression`/`function` 算子），要么在源数据
  变更时触发函数重算（需要 CDC / 写入钩子，目前没有）。

### G2. 事件覆盖范围有限
- 当前已实现 ChangeBus：平台写入（同步 / 动作 / 函数）后可触发 automation / workflow 的事件节点；
- 仍不支持源库直接变更的 CDC；源库改动必须先同步进本体才可被感知；
- 事件只区分 created/updated/deleted，没有完整的字段级 CDC 语义。

### G3. 函数沙箱安全边界不足
- Palantir Functions 运行在强隔离（受限 IO、受限资源、禁止任意网络/文件系统）。
- 我们 `TypeScriptFunctionSandbox` 用 `new Function` 动态执行，**未限制 IO/资源/网络**，且无超时熔断。
- **风险**：一个恶意/失控函数可拖垮服务；生产不可用。
- **建议**：加执行超时、禁用 `require`/网络、资源配额，或迁入独立 worker 进程（已是 F2.6 二期规划）。

### G4. Action 的治理与回填仍有差距
- 当前已支持 `preconditions`（requiredProperty/minValue/maxValue/notEmpty）；
- 仍缺 `validationNotifications`、`parameters` 默认值/级联、`formedFrom` 从对象预填、
  `webhooks`、版本历史与 S6 审计；
- UI 中的 Action 触发表单/回填仍不完整。

### G5. 多租户 / 权限 / 版本治理
- Palantir 是强多租户 + 列级权限（S6）+ 对象版本时间旅行。
- 我们单库、`object_type.version` 仅占位、无权限校验、无时间旅行。
- **建议**：权限与版本是"企业级"底线，原型阶段可接受，但需在设计文档明确"不在范围内"。

### G6. 可观测与编排
- 当前已有 automation_run / automation_staged_effect / notification、workflow_run / workflow_version 和 AIP 会话统计；
- 仍缺统一跨子系统的执行链路追踪、AIP Action 审计、完整可观测平台；
- 过程编排已有 Workflow Builder，但和 AIP/Scenario 的整合仍有限。

## 3. 已做到位、且对标正确的部分
1. **源端只读、本体可写侧分离**：`object_write` 不回写 S1 映射源，符合 Palantir "Ontology 是操作层、源是只读真相源"的约束。
2. **Action/Functions 解耦 + 规则化调度**：`Automation`（通用自动化）通过 trigger/condition/effects 解耦触发、条件与动作，逻辑与调度分离——与 Foundry "Action 调用 Function、Schedule 驱动"及 Watchdog + Action Type 一致。告警仅是动作产物之一，规则引擎本身通用。
3. **派生属性不落库、聚合对端**：`avgLinks` 跨 `link_instance` 聚合对端 `workHours`，是 Palantir 派生属性的标准形态。
4. **告警对象落本体可写侧**：生成 `Alert` 实例而非改源数据，符合"动势层(Kinetic)产生新对象"的语义。

## 4. 优先级建议
- P0（正确性）：G1 派生/快照一致性、G3 沙箱超时与隔离。
- P1（生产化）：G2 事件驱动、G4 Action 校验/回填、G6 执行日志。
- P2（企业级）：G5 多租户/权限/版本、Python 运行时、可视化编排。

> 一句话：架构概念对齐 Palantir 无问题；问题在"原型 → 生产"的工程化完备度，
> 尤其函数隔离、事件驱动、Action 治理三点。
