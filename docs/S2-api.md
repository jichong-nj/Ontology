# S2 Ontology 内核 — 接口文档（实现态）

> 本文件描述 S2 当前**已实现**的 SDK 接口（代码见 `packages/ontology-core/src`）。
> 需求背景见 `docs/S2-ontology-core.md`；存储表见 `docs/S0-storage-design.md`。

## 1. 包结构

```
packages/ontology-core/src/
├── types.ts                     # 核心类型 + MetadataRepository / 运行时引擎契约
├── metadata-repository.pg.ts    # PostgresMetadataRepository（真实 PG 实现）
├── interface-method-engine.ts   # DefaultInterfaceMethodEngine（多态分派）
├── function-sandbox.ts          # TypeScriptFunctionSandbox（第一期 TS 沙箱）
├── rule-scheduler.ts            # RuleScheduler / Automation 执行
├── rule-condition.ts            # 条件求值
├── automation-context.ts        # 自动化链路上下文
├── change-bus.ts                # 对象写入事件总线
├── cron.ts                      # 5 字段 cron
├── application.ts               # S4 ApplicationService
├── scenario.ts                  # ScenarioService / Step 沙盒
├── rid.ts                       # RID 规范化
└── index.ts                     # 公共导出
```

## 2. 核心类型（节选）
详见 `types.ts`：`ObjectType` / `LinkType` / `InterfaceDef` / `InterfaceMethod` / `ActionType` / `OntologyFunction` / `PropertyDef` / `PropertyType`。
关键约束：
- `ObjectType.implementsInterfaces` 反查由 `object_interface` 表维护。
- `OntologyFunction.language: 'typescript' | 'python'`（python 仅占位，见 §5）。
- `ActionType.effect: { kind: 'function' | 'write'; ref }`，`write` 落 `object_write`。

## 3. MetadataRepository（统一 PG 邻接表）
存储抽象接口，当前唯一实现 `PostgresMetadataRepository`。

| 方法 | 签名 | 说明 |
|---|---|---|
| 对象类型 | `listObjectTypes()` / `getObjectType(apiName)` / `createObjectType(def)` | CRUD；读取自动聚合 `implementsInterfaces` |
| 关系类型 | `listLinkTypes()` / `createLinkType(def)` | — |
| 关系实例 | `createLinkInstance(linkType, sourceRid, targetRid)` / `listLinkInstances(linkType, sourceRid?)` | 本体侧图拓扑（`link_instance`） |
| 可写侧 | `writeObjectPatch(objectType, objectRid, patch, actor)` | Action `effect.kind='write'` 落 `object_write` |
| 接口 | `listInterfaces()` / `setObjectInterface(objectApi, interfaceApi)` | 对象↔接口绑定 |
| 方法多态 | `bindInterfaceMethod(obj, iface, method, fn)` / `resolveInterfaceMethod(obj, iface, method): string\|null` | 绑定/解析实现函数 |
| 影响分析 | `getObjectsImplementing(interfaceApi): string[]` | 查实现某接口的所有对象 |
| 动作/函数 | `createAction(def)` / `createFunction(def)` / `getFunction(apiName)` | 落库 + 按名取函数（含语言） |
| 规则/调度 | `createRule(def)` / `updateRule(def)` / `listRules()` / `getRule(apiName)` | 兼容方法名；实际运行时表为 `automation`（含 trigger/effects/execution） |
| 派生属性 | `computeDerived(objectType, property, objectRid?, opts?)` | 实时聚合 `link_instance` 计算 `countLinks`/`avgLinks`/`sumLinks` 等（不落库） |
| 调度器 | `RuleScheduler`（`ruleScheduler.startScheduler()` / `stopScheduler()`） | schedule/cron 轮询 + ChangeBus 事件触发；支持多 effect、staged effects、运行历史和通知 |

**初始化**
```ts
import { Pool } from 'pg';
import { PostgresMetadataRepository } from '@ontology/ontology-core';
const repo = new PostgresMetadataRepository(new Pool({ connectionString: process.env.DATABASE_URL }));
```

## 4. 接口方法运行时引擎
`DefaultInterfaceMethodEngine`：解析多态绑定 → 沙箱执行。
```ts
interface InterfaceMethodEngine {
  invoke(ctx: MethodInvocationContext): Promise<MethodInvocationResult>;
  resolve(ctx: MethodInvocationContext): Promise<string | null>; // 仅解析（供 S5 规划）
}
```
- `MethodInvocationContext`: `{ objectType, objectRid, interfaceApi, methodApi, args }`
- `MethodInvocationResult`: `{ ok, value?, error?, executedFunction? }`
- 未绑定实现 → `{ ok:false, error:"No implementation bound..." }`

**使用**
```ts
const engine = new DefaultInterfaceMethodEngine(repo, sandbox);
const res = await engine.invoke({
  objectType: 'Person', objectRid: 'p1', interfaceApi: 'Named', methodApi: 'greet', args: { name: 'Bob' },
});
```

## 5. 函数运行时分期（见 S2 F2.6 / S5 F5.2）
- `TypeScriptFunctionSandbox`：第一期唯一可执行运行时，按 `apiName` 注册 TS 函数。
- `language='python'`：`engine.invoke` 在解析后、执行前检查语言，python 返回
  `{ ok:false, error:"Python 函数暂未实现（第一期仅支持 TypeScript 沙箱）" }`；
  `resolve` 仍返回其 `apiName`（可见、可规划，供智能体编排）。

```ts
const sandbox = new TypeScriptFunctionSandbox();
sandbox.register('Person.greet', (args) => `hi ${args.name}`);
```

## 6. 测试覆盖（真实 PostgreSQL）
见 `packages/ontology-core/src/metadata-repository.pg.test.ts`（当前 6 用例）：
1. 对象类型创建/读取（含接口反查）
2. 对象类型父子明细映射（childTableMappings）读写往返
3. 关系类型 + 关系实例（图拓扑维护）
4. 本体可写侧 `object_write`（动作 write 落库）
5. 接口方法多态绑定与 `getObjectsImplementing`
6. 运行时引擎：python 返回未实现 / typescript 可执行

另外：`packages/data-integration/src/mapping-service.test.ts` 覆盖源连接只读门禁与映射质量门禁；`apps/server/src/server.integration.test.ts` 覆盖服务端集成。

## 7. 建表
DDL：`packages/ontology-core/sql/schema.sql`（执行：`npm run db:init`，需 `DATABASE_URL`）。

## 8. 实现状态

S2 Ontology 内核已完整实现（schema + `PostgresMetadataRepository` + TS 沙箱 + `RuleScheduler`）：

- 对象/关系建模：`object_type` / `link_type` 全 CRUD；字段内嵌 S1 映射；共享属性（提升/复用）、值类型、接口。
- 函数：`OntologyFunction` 的 TS 函数体存库后可在线编辑，`TypeScriptFunctionSandbox` 以 `new Function` 运行时编译注册（python 仅占位，未实现；非生产级隔离）。
- 动作：`ActionType.effect: { kind:'function' | 'write' }`；支持 preconditions、手动执行、自动化触发。
- 自动化：当前运行时表为 `automation` / `automation_run` / `automation_staged_effect` / `notification`；支持 cron/事件触发、多 effect、级联防护、运行历史与 staged effects；旧 `/api/s2/rules` 路由保留兼容。
- 派生属性：`computeDerived` 实时聚合 `link_instance`，不落库。
- 后端路由：`apps/server/src/index.ts` 的 `/api/s2/*`（object-types / link-types / functions / actions / automations / explore / value-types / shared-properties / derived 等）。
- 前端页面：`apps/web/src/pages/s2/` 下 ObjectTypes / ObjectTypeDetail / LinkTypes / Functions / FunctionHelp / Actions / Alerts（Automation）/ Explore / SharedProperties / ValueTypes。
- S4 `Application` 已实现：`application` 表、`/api/apps`、AppList/AppBuilder/AppRuntime；`ObjectView` / `Dashboard` 仍只存在契约层。
- AI 相关接口在 `/api/aip/*`、`/api/voice/*`，详见 S5 / [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md)。
