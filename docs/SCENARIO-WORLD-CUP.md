# Scenario 情景推演 + World Cup 2026 预测

> 实现日期：2026-12-18
>
> 后续说明：专用 ScenarioWorkbench 前端已移除，被通用 Apps Builder 取代；本文保留 Scenario/Step 后端设计、World Cup 模型与测试说明。
> 目标：在现有 Ontology 平台上实现 Scenario/Step 沙盒，并用“世界杯排名与得分预测”做一次完整的预测验证。

## 1. 背景

参考了以下两段 Palantir Scenario 示例：

1. **图书折扣 Scenario**  
   `Building your First What If Scenario in Foundry`
   - 对象：`ScenarioDemoBook`（price、cost、discountPercentage、monthlyUnitsSold、priceElasticity 等）
   - 函数：`projectedRevenue`
   - Action：修改 `discountPercentage`
   - 关键点：对象表必须读取 scenario 数据；函数输入也必须来自 scenario 变量，否则读到的是主 Ontology。

2. **世界杯 Simulator**  
   `Build a 2026 World Cup Simulator in Palantir Foundry with Scenarios`
   - 对象：`WcCountry`、`Fixture`
   - Action：修改比赛比分
   - 函数：读取当前 scenario 中的 fixtures，计算小组排名、第三名竞争和总体排名
   - 视频里明确说明：它本身不是机器学习预测，而是用户输入比分后的 what-if 推演；可以额外加模型。

本次实现聚焦第二个案例，并加入一个可复现的自动预测步骤。

---

## 2. 最终实现的能力

```
Scenario 沙盒
  ├─ 创建 / 选择 / 删除 Scenario
  ├─ Step 顺序执行；每一步是逻辑快照
  ├─ asOfStep 查询历史步骤状态
  ├─ 每个 Step 的计算结果保存为 metric snapshot
  ├─ 从任意 Step 分支
  └─ 手动修改比分 / 自动预测剩余赛程

World Cup 模型
  ├─ WcCountry：48 支演示球队
  ├─ Fixture：72 场小组赛
  ├─ Action：modifyFixtureScore、predictRemainingFixtures
  └─ Function：computeWorldCupStandings
```

界面上可以：

- 新建 Scenario
- 查看基线（Step 0）
- 选择 Fixture 手动修改比分
- 自动预测剩余比赛（FIFA 积分 → 泊松进球模型）
- 点击任意 Step 查看该步骤的赛程、对象变化和排名
- 查看小组排名、第三名竞争、总体排名
- 从历史 Step 分支

![Scenario Workbench](images/scenario-world-cup.png)

---

## 3. 数据模型

新增文件：`packages/ontology-core/sql/scenario.sql`

### 3.1 scenario

```sql
scenario (
  id, name, description, status,
  metric_function,          -- 规划中的步骤指标函数，如 computeWorldCupStandings
  created_by, created_at, updated_at,
  expires_at, merged_at
)
```

### 3.2 scenario_step

```sql
scenario_step (
  id, scenario_id, seq,
  parent_step_id,
  label,
  trigger_kind,             -- manual / auto
  action_api_name,
  action_args jsonb,
  status,                   -- running / succeeded / failed
  actor, started_at, finished_at, error
)
```

每个 Step 是一次 Action 执行；执行过程中的对象/关系编辑都归属该 Step。

### 3.3 scenario_edit

```sql
scenario_edit (
  id, scenario_id, step_id,
  kind,                     -- object_create / object_update / object_delete / link_add / link_remove
  object_type, object_rid, patch jsonb,
  link_type, source_rid, target_rid,
  actor, source_action, created_at
)
```

不复制全量数据，只存 delta。

### 3.4 scenario_metric_snapshot

```sql
scenario_metric_snapshot (
  id, scenario_id, step_id,
  function_api_name, value jsonb,
  created_at
)
```

Step 成功后再运行 `scenario.metric_function`，把结果保存为快照，供后续分析。

---

## 4. 状态语义

```
S0 = 主 Ontology（base）
S1 = S0 + Step 1 的所有 edits
S2 = S1 + Step 2 的所有 edits
...
Sn = base + edits where step.seq <= n 且 step 状态为 succeeded/running
```

查询接口支持 `asOfStep=N`：

```http
GET /api/scenarios/:id/instances/Fixture?asOfStep=2
```

- `asOfStep=0`：基线，不应用任何 scenario edits
- `asOfStep=1`：只看第 1 步
- 不传：当前 Scenario 的最新状态

读取顺序必须是：

```
base 数据
  → 叠加 scenario edits
  → 再执行 filter / sort / 分页 / 聚合
```

不能先分页再叠加 overlay。

---

## 5. 隔离与安全

### 5.1 不写主 Ontology

Scenario 中的对象写入通过 `ScenarioRepository` 代理落到 `scenario_edit`，不调用主 `repo.writeObjectPatch`。

因此：

- 不修改 `object_write`
- 不修改 `link_instance`
- 不触发 `onObjectWrite`
- 不触发生产 Automation
- 不发送通知 / Webhook

`qa:scenario` 的断言验证了：预测和手动修改之后，主 Ontology 的 Fixture 数量、已赛比分都保持不变。**

### 5.2 Scenario 中禁止的操作

当前 Scenario 执行环境通过代理禁止：

- 修改 / 删除 object type、link type、function、action、rule
- `createNotification`、`createStagedEffect`、automation run
- 修改共享属性
- `aggregateQuery` / `searchAround` / 派生计算等尚未实现 scenario 语义的查询

这些调用会显式报错，而不是悄悄读取 base 数据。

### 5.3 每次执行使用独立 sandbox

服务器原来的共享 `TypeScriptFunctionSandbox` 只有一个可变 ctx；如果直接在 Scenario 中使用，会让并发请求互相串上下文。

本次实现为每次 scenario 执行创建新的 `TypeScriptFunctionSandbox`，并把 scenario-aware repository 注入其中。`ctx.objects()`、`ctx.links()` 返回的也是 asOfStep 之后的有效状态。

---

## 6. 核心代码

### 6.1 `ScenarioService`

文件：`packages/ontology-core/src/scenario.ts`

职责：

- Scenario CRUD
- Step 创建 / 状态更新
- edit log 追加
- 有效对象 / 有效关系计算
- Step diff
- metric snapshot
- 分支
- 基础 merge

关键方法：

```ts
listEffectiveObjects(scenarioId, objectType, asOfStepSeq?)
listEffectiveLinks(scenarioId, linkType, asOfStepSeq?)
listInstances(scenarioId, objectType, opts)
diffStep(scenarioId, stepSeq)
branchScenario(scenarioId, fromStepSeq, name?)
mergeScenario(scenarioId, upToStepSeq?)
```

### 6.2 Scenario API

文件：`apps/server/src/index.ts`

```http
GET    /api/scenarios
POST   /api/scenarios
GET    /api/scenarios/:id
DELETE /api/scenarios/:id

GET    /api/scenarios/:id/steps
POST   /api/scenarios/:id/steps
GET    /api/scenarios/:id/steps/:stepId/diff
GET    /api/scenarios/:id/steps/:stepId/metrics

GET    /api/scenarios/:id/instances/:objectType?asOfStep=N
POST   /api/scenarios/:id/functions/:fnApiName/invoke

POST   /api/scenarios/:id/branch
POST   /api/scenarios/:id/merge
```

`POST /api/scenarios/:id/steps` 请求示例：

```json
{
  "actionApiName": "modifyFixtureScore",
  "args": {
    "fixtureRid": "Fixture:GC-1-2-4",
    "homeScore": 3,
    "awayScore": 0
  },
  "label": "手动修改巴西-摩洛哥比分为 3-0"
}
```

响应包含：

- `step`：创建的 Step
- `result`：Action 函数的返回
- `metrics`：如果 scenario 配置了 metric function，则自动计算的指标

失败时：

- 删除该 Step 已产生的 edits
- 将 Step 标记为 `failed`
- 返回错误信息

---

## 7. World Cup 模型

文件：`scripts/seed-world-cup.ts`

### 7.1 对象类型

`WcCountry`

| 属性 | 类型 | 说明 |
|---|---|---|
| teamId | string | 球队 ID |
| name | string | 球队名称 |
| groupName | string | 小组 A-L |
| fifaRanking | integer | FIFA 排名 |
| fifaPoints | float | FIFA 积分 |
| confederation | string | 足联 |
| founded | integer | 成立年份 |

`Fixture`

| 属性 | 类型 | 说明 |
|---|---|---|
| fixtureId | string | 赛程 ID |
| groupName | string | 小组 |
| homeTeamId | string | 主队 |
| awayTeamId | string | 客队 |
| homeScore | integer | 主队进球，可为空 |
| awayScore | integer | 客队进球，可为空 |
| kickoff | string | 开赛时间 |
| matchday | integer | 轮次 |
| stage | string | 阶段 |

同时创建关系类型：

- `FixtureHomeTeam`
- `FixtureAwayTeam`

> 说明：演示数据使用 48 支球队、12 个小组的**非官方演示分组**，不是真实 FIFA 抽签结果。

### 7.2 初始数据

- 48 支球队
- 12 个小组，每组 4 队
- 每组 6 场比赛，共 72 场
- 初始有 3 场已录入比分（用于展示“基线”）
- 剩余 69 场等待手动输入或自动预测

### 7.3 函数：`computeWorldCupStandings`

类型：query

逻辑：

1. 读取当前 scenario 的 `Fixture` 和 `WcCountry`
2. 对每场有比分的比赛更新双方：
   - 场次
   - 胜 / 平 / 负
   - 进球 / 失球
   - 净胜球
   - 积分
3. 组内排序：
   - 积分
   - 净胜球
   - 进球数
   - 同分时看相互战绩（小循环积分 → 净胜球 → 进球数）
   - 再用 FIFA 排名打破平局
4. 每组前两名直接出线
5. 12 个小组第三名按积分 / 净胜球 / 进球数排序，前 8 名出线
6. 总体排名按层级：
   - `winner` 小组第一
   - `runner_up` 小组第二
   - `qualified_third` 出线的小组第三
   - `missed` 未出线

返回结构：

```json
{
  "summary": {
    "teams": 48,
    "groups": 12,
    "fixtures": 72,
    "played": 72,
    "unplayed": 0,
    "qualifiedTeams": 32,
    "thirdPlaceQualified": 8
  },
  "groupStandings": [...],
  "thirdPlace": [...],
  "overall": [...]
}
```

当前实现默认没有卡牌数据，因此公平竞赛分没有使用，最后用 FIFA 排名打破平局。

### 7.4 函数：`modifyFixtureScore`

类型：edit

参数：

- `fixtureRid`
- `homeScore`
- `awayScore`

校验 0-20 的整数，然后通过 `ctx.repo.writeObjectPatch` 写入当前 scenario。

### 7.5 函数：`predictRemainingFixtures`

类型：edit

参数：

- `seed`（可选，默认 2026）
- `force`（可选，默认 false）

模型：

```
积分差 = (主队 fifaPoints - 客队 fifaPoints) / 100

主队期望进球 = clamp(1.35 + 0.25 × 积分差, 0.2, 4.0)
客队期望进球 = clamp(1.15 - 0.25 × 积分差, 0.2, 4.0)

主队进球 ~ Poisson(主队期望进球)
客队进球 ~ Poisson(客队期望进球)
```

- 只预测没有比分的场次；`force=true` 时覆盖已有比分
- 用 mulberry32 生成确定性随机数
- 同一个 `seed` 和同样的初始状态可复现相同预测
- 预测结果只写入当前 scenario
- 返回 `seed`、`updated`、`skipped` 和 `predictions`

本次演示运行结果：

- 初始已赛 3 场
- 预测更新 69 场，跳过 3 场已录入比分
- 预测后 72 场全部有比分
- 共 48 队、12 组，32 队出线（24 个小组前二 + 8 个最佳第三）

---

## 8. UI 实现

文件：`apps/web/src/pages/scenario/ScenarioWorkbench.vue`
路由：`/s2/scenarios`
导航：左侧 Ontology 菜单中的 **Scenario Lab**

页面组件：

- Scenario 选择 / 新建 / 删除
- 赛程表：
  - 支持按小组筛选
  - 显示主队、客队、比分、赛程 ID
  - 点击一行作为当前选中比赛
- Step 时间线：
  - Baseline + 所有 Steps
  - 显示 Action、状态、编辑数量
  - 点击切换 asOfStep
- 修改选中比赛：
  - 主客队比分输入
  - 生成新 Step
- 自动预测剩余赛程：
  - seed 输入
  - 调用 `predictRemainingFixtures`
- 本 Step 变化：
  - 显示 created / updated / deleted 对象和 changed fields
  - 预测 Step 显示 69 个对象变化
- 计算结果：
  - 已赛 / 未赛 / 球队数 / 出线数 / 出线第三名
  - 小组排名表
  - 第三名竞争表
  - 总体排名表
- 历史 Step 只读：
  - 查看历史 Step 时操作区禁用
  - 可以点击“从当前 Step 分支”创建新 Scenario

![Scenario Step](images/scenario-world-cup-step.png)

---

## 9. 运行方式

### 9.1 初始化数据库

```bash
npm run scenario:init
npm run seed:world-cup -- --reset
```

`scenario:init` 只创建 scenario 相关表；`seed:world-cup -- --reset` 会重建 World Cup 演示数据。

### 9.2 启动服务

```bash
npm run dev --workspace=apps/server
npm run dev --workspace=apps/web
```

访问：

```
http://localhost:5173/s2/scenarios
```

### 9.3 手工验证

1. 新建 Scenario
2. 基线显示：3 场已赛、69 场未赛
3. 点击“预测剩余比赛”（seed 2026）
4. 看到 Step 1 生成，赛程表 72 场全部有比分
5. 选择一场比赛，修改比分，生成 Step 2
6. 点击 Step 1 / Step 2，查看不同状态的赛程和排名
7. 点击“第三名竞争”“总体排名”查看排名
8. 点击历史 Step，再点“从当前 Step 分支”

---

## 10. 自动化测试

### 10.1 后端端到端测试

脚本：`scripts/qa-scenario.mjs`

```bash
npm run qa:scenario
```

脚本会：

1. 检查主 Ontology 的 72 场 Fixture、48 支 WcCountry
2. 创建 Scenario
3. 在 baseline 调 `computeWorldCupStandings`
4. 执行 `predictRemainingFixtures`
5. 检查 72 场 scenario 比赛全部有比分
6. 检查主 Ontology 已赛数量不变
7. 手动修改一场比分生成 Step 2
8. 检查 Step 1 快照不被 Step 2 影响
9. 检查 Step 2 diff 只有该场比赛
10. 检查 Step 2 metric snapshot
11. 从 Step 1 分支并检查分支只有 Step 1
12. 清理测试 Scenario

本次运行结果：

```json
{
  "ok": true,
  "baselinePlayed": 3,
  "predictedUpdated": 69,
  "predictedSkipped": 3,
  "steps": [
    { "seq": 1, "status": "succeeded", "edits": 69 },
    { "seq": 2, "status": "succeeded", "edits": 1 }
  ],
  "branch": { "steps": 1 },
  "baseUnchanged": true
}
```

### 10.2 UI 浏览器测试

用 Playwright 打开 `/s2/scenarios` 验证：

- 页面标题、Scenario 选择器正常
- 赛程表 72 行
- Step 时间线显示
- 点击“新建 Scenario”可创建
- 点击“预测剩余比赛”生成新 Step
- 预测后统计显示“已赛 72 / 72，未赛 0，出线 32”
- 第三名竞争表 12 行
- 总体排名表 48 行
- 控制台无页面级 JS 异常

---

## 11. 已知边界与后续事项

本次实现是 Scenario/Step 内核 + 世界杯演示版的第一个完整闭环，以下能力尚未完全实现：

1. **预测是单次确定性模拟**
   - 当前是单次泊松采样，`seed` 决定结果
   - 还没有 Monte Carlo 出线概率分布
   - 下一步可增加 `simulateWorldCupQualification` 之类的查询函数，多次采样后按球队统计出线概率

2. **Scenario-aware 查询范围有限**
   - 已支持：对象列表、对象属性、关系列表、对象写入、关系写入
   - 尚未支持：聚合查询、Search Around、派生属性等在 scenario 中的语义
   - 这些方法目前被显式禁止，避免读到错误的主 Ontology 数据

3. **合并与并发**
   - `mergeScenario` 目前是基础版：按序重放 edits 到主 Ontology，没有 Palantir 那套自动 rebase 和冲突检测
   - Step 序号生成没有做并发锁，适合当前单用户演示；生产需加事务锁/幂等
   - 未实现 31 天过期清理的定时器（Scenario 有 expires_at，但需要外部调度或启动清理任务）

4. **权限与审计**
   - 当前没有引入 RBAC；Scenario 的创建者字段已保留
   - merge 权限、scenario-aware Action submission criteria 还没有接入身份系统

5. **AIP / Workflow 集成**
   - 本次没有把 Scenario 暴露成 AIP 工具
   - 没有实现 Workflow 的 `executionContext=scenario`
   - 这两项是下一步最自然的扩展：AIP 负责生成假设和解释步骤，Workflow 负责自动连续步骤

6. **前端目前是 World Cup 专用工作台**
   - 后端 ScenarioService/API 是通用的
   - 前端页面按 World Cup 模型定制
   - 图书 Scenario 可以直接复用这套 API，只需新增对象、函数和 Action，并在 UI 上增加一个表格/指标组件

7. **公平竞赛分**
   - 与视频一致：没有卡牌数据时，组内最后用 FIFA 排名打破平局，而不是公平竞赛分

---

## 12. 参考

- [Palantir Ontology Scenarios Overview](https://www.palantir.com/docs/foundry/ontology/overview-ontology-scenario/)
- [Temporary Scenarios](https://www.palantir.com/docs/foundry/ontology/temporary-scenario/)
- [Merge Scenarios](https://www.palantir.com/docs/foundry/ontology/merge-scenario/)
- [Workshop Scenarios Core Concepts](https://www.palantir.com/docs/foundry/workshop/scenarios-concepts/)
- [Functions on Models](https://www.palantir.com/docs/foundry/functions/functions-on-models/)
- [Vertex Scenarios Overview](https://www.palantir.com/docs/foundry/vertex/scenarios-overview/)

本地视频参考：

- `Building your First What If Scenario in Foundry [HOWlZmnxQvo].webm`
- `Build a 2026 World Cup Simulator in Palantir Foundry with Scenarios [K0DMTkWVkaw].webm`
