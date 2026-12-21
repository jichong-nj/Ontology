# Apps Builder — Workshop 风格的低代码应用框架

> 目标：不是为某个业务做专用页面，而是提供一套通用的“页面 + 组件 + 数据绑定 + 发布/运行”框架，让用户自己搭应用。
>
> 实现日期：2026-12-18

## 1. 为什么替换了专用 Scenario Lab

上一版实现了一个 World Cup 专用的 Scenario 前端页面。它验证了 Scenario/Step 后端，但不符合“用户自己建应用”的方向。因此本次：

- 移除专用页面 `ScenarioWorkbench.vue` 及其路由
- 保留 Scenario / Step 后端 API
- 新增通用 **Apps** 框架
- Scenario 变成 App 的一个可配置运行上下文

应用、页面、组件都通过用户配置生成，没有针对 World Cup 的前端硬编码。

![Apps 列表](images/apps-list.png)

---

## 2. 整体设计

### 2.1 三个层次

```
App Definition（JSON 配置）
  ├─ pages：页面
  │    └─ widgets：组件
  │          ├─ markdown
  │          ├─ object-table
  │          ├─ metric
  │          ├─ action
  │          └─ function
  ├─ scenarioEnabled：是否启用 Scenario 上下文
  └─ 发布快照 publishedDefinition

Builder：用户配置 Definition
Runtime：按 Definition 渲染页面和组件

运行时数据全部来自现有 API：
  ├─ S2 Ontology API：对象类型、实例、Action、Function
  └─ Scenario API：场景、Step、asOfStep、Step 写入、Scenario 函数调用
```

### 2.2 数据表

文件：`packages/ontology-core/sql/application.sql`

```sql
application (
  id,
  name,
  description,
  status,                -- draft / published
  definition jsonb,      -- 当前编辑中的定义
  published_definition,  -- 发布时快照
  created_by,
  created_at,
  updated_at,
  published_at
)
```

- 用户通过 Builder 保存 `definition`
- 点击发布时把 `definition` 复制到 `published_definition`
- Runtime 默认读取 `published_definition`；`?preview=1` 读取草稿
- 发布后继续编辑草稿不会改变已发布快照

### 2.3 后端 API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/apps` | 应用列表 |
| POST | `/api/apps` | 新建应用 |
| GET | `/api/apps/:id` | 读取应用（包括草稿和发布快照） |
| PUT | `/api/apps/:id` | 保存 name / description / definition |
| DELETE | `/api/apps/:id` | 删除应用 |
| POST | `/api/apps/:id/publish` | 提交当前 definition 为发布快照 |

实现文件：

- `packages/ontology-core/src/application.ts`：`ApplicationService`
- `packages/ontology-core/sql/application.sql`
- `apps/server/src/index.ts`：`/api/apps` 路由
- `apps/web/src/api.ts`：`apps` API 客户端

---

## 3. 支持的组件

文件：`apps/web/src/appBuilder.ts`

```ts
interface AppWidget {
  id: string;
  type: 'markdown' | 'object-table' | 'metric' | 'action' | 'function';
  title?: string;
  width?: 'full' | 'half';
  config: Record<string, any>;
}
```

运行时布局：

- 两列网格
- `width = full` 占整行
- `width = half` 占半行
- 页面内组件顺序 = 渲染顺序

组件目前支持：

### 3.1 Markdown / 文本

```json
{
  "type": "markdown",
  "config": {
    "content": "# 标题\n\n- 支持 Markdown\n- 支持表格"
  }
}
```

用途：说明、操作指引、标题、静态看板文字。

### 3.2 对象列表 object-table

```json
{
  "type": "object-table",
  "config": {
    "objectType": "Organization",
    "columns": ["orgName", "orgType", "orgHierarchy", "orgAddress"],
    "filter": [
      { "property": "orgHierarchy", "operator": "eq", "value": "省级" }
    ],
    "pageSize": 20
  }
}
```

支持：

- 任意 Ontology 对象类型
- 指定显示列
- 简单过滤条件
- 客户端分页大小限制
- Scenario 启用且选择了场景时读取 Scenario 有效状态
- 自动按对象类型属性加载列名和显示名

过滤操作符：

```
eq / neq / contains / gt / gte / lt / lte / isNull
```

多个过滤条件之间是 AND。

### 3.3 指标卡 metric

```json
{
  "type": "metric",
  "config": {
    "objectType": "Organization",
    "aggregation": "count",
    "property": "",
    "filter": []
  }
}
```

聚合方式：

- `count`
- `sum`
- `avg`
- `min`
- `max`

指标基于对象列表同样的有效数据（base 或当前 Scenario / Step）。

### 3.4 动作按钮 action

```json
{
  "type": "action",
  "config": {
    "actionApiName": "predictRemainingFixtures",
    "args": { "seed": 2026 }
  }
}
```

行为：

- 应用未启用 Scenario：调用 `POST /api/s2/actions/:apiName/trigger`
- 应用启用 Scenario 且已选择场景：
  - 调用 `POST /api/scenarios/:id/steps`
  - 生成一个 Scenario Step
  - 不直接修改主 Ontology
- 历史 Step 只读时按钮禁用

### 3.5 函数结果 function

```json
{
  "type": "function",
  "config": {
    "functionApiName": "computeWorldCupStandings",
    "args": {}
  }
}
```

行为：

- 未启用 Scenario：`POST /api/s2/functions/:apiName/invoke`
- 启用 Scenario：`POST /api/scenarios/:id/functions/:apiName/invoke`，带 `asOfStep`
- 结果展示：
  - JSON 数组对象 → 表格
  - 其他对象/标量 → JSON 视图

![Apps Builder](images/apps-builder.png)

---

## 4. Scenario 集成

App 定义中有一个配置项：

```json
{
  "scenarioEnabled": true
}
```

启用后 Runtime 顶部显示 Scenario 工具条：

- 选择已有 Scenario
- 新建 Scenario
- 选择 Step（基线 / 第 1 步 / 第 2 步……）
- 显示当前是最新状态还是历史只读状态

运行时行为：

| 组件 | Scenario 启用且已选场景 | Scenario 禁用或未选场景 |
|---|---|---|
| object-table | 读取 `/api/scenarios/:id/instances/:objectType?asOfStep=N` | 读取主 Ontology |
| metric | 基于 Scenario 有效对象计算 | 基于主 Ontology 计算 |
| function | 带 Scenario / Step 调用 | 直接调用主 Ontology 函数 |
| action | 创建 Scenario Step | 直接触发 Action |

Scenario 只影响配置了它的 App；同一个应用可以通过顶部选择器切换不同 Scenario / Step。

![启用 Scenario 的应用运行时](images/apps-scenario-runtime.png)

---

## 5. Builder UI

路由：

```
/apps                        应用列表
/apps/:id/builder            Builder
/apps/:id/run                Runtime
/apps/:id/run?preview=1      预览草稿
```

Builder 能力：

- 新建 / 编辑 / 删除应用
- 应用名称、描述、Scenario 开关
- 页面列表：
  - 新增页面
  - 重命名
  - 删除
  - 切换
- 组件列表：
  - 添加组件
  - 编辑组件
  - 上移 / 下移
  - 删除
- 组件类型选择与配置
- 保存草稿
- 发布
- 预览草稿

Builder 使用卡片列表呈现组件，不做拖拽画布；顺序通过上移/下移调整。这是当前“少功能但框架完整”的取舍。

发布状态提示：

- 已发布但草稿有改动时，Apps 列表和 Builder 显示「有未发布修改」
- Runtime 顶部提示“当前运行使用上次发布快照”，提醒用户需要重新发布
- 预览使用草稿，运行使用发布快照

Runtime 能力：

- 多页面切换
- 两列 / 整行布局
- Markdown 渲染
- 对象表格
- 指标卡
- 函数结果
- Action 按钮
- Scenario / Step 工具条

---

## 6. 示例应用

可以通过下面的脚本创建/同步两个通过通用 Apps API 配置的示例应用（已发布）：

```bash
npm run seed:sample-apps
```

当前数据库里创建了两个示例应用：

### 6.1 保密业务概览（示例应用）

- 组件：
  - Markdown 说明
  - 机构总数（Organization count）
  - 人员总数（Person count）
  - 机构列表（Organization 表格）
- 作用：验证通用对象表格和指标，不依赖 Scenario

### 6.2 World Cup 情景分析（示例应用）

- `scenarioEnabled: true`
- 组件：
  - Markdown 说明
  - Fixture 对象表格
  - Action：`predictRemainingFixtures`
  - Metric：Fixture count
  - Function：`computeWorldCupStandings`
- 作用：验证 Scenario 上下文、Step 切换、函数返回

这些应用的定义都在 `application.definition` 的 JSON 中，不需要改前端代码。

---

## 7. 验证

### 7.1 Apps CRUD / 发布测试

```bash
npm run qa:apps
```

结果：

```json
{
  "ok": true,
  "pages": 2,
  "widgets": 5,
  "publishedSnapshot": true,
  "draftIsolation": true
}
```

覆盖：

- 创建应用
- 保存多页面、多组件 definition
- 发布生成 published snapshot
- 发布后改草稿不改发布快照
- 列表查询
- 删除

### 7.2 UI 测试

用 Playwright 验证：

- `/apps` 显示应用卡片
- 新建应用并进入 Builder
- Builder 添加 Markdown 组件
- 编辑组件标题
- 保存后组件持久化
- 示例应用 Runtime 显示：
  - 机构总数 20
  - 人员总数 100
  - 机构列表 20 行
- Scenario 示例 Runtime 显示：
  - Scenario 工具条
  - 当前场景
  - 72 行 Fixture
  - Prediction 按钮
  - 排名函数 JSON 输出
- 控制台无页面级 JS 异常

### 7.3 构建 / 类型

```bash
npm run typecheck --workspace=packages/ontology-core
npm run build --workspace=apps/web
```

均通过。

> `npm run typecheck --workspace=apps/web` 仍会报告 `EmergencyDetail.vue` 两处既有错误；与本次 Apps 改动无关。

---

## 8. 当前边界

这是一版**基础框架**，支持少的组件，但保留扩展结构：

- 不是拖拽式画布；使用组件列表 + 上移下移
- 组件不支持行内编辑和逐行选择；
- Action 按钮使用固定 JSON 参数，不支持“点击表格行后带当前对象”；
- 不支持图表、对象详情、地图、时间线等 Workshop 组件
- 过滤和指标在浏览器端计算，适合中小对象集
- 没有组件显示条件 / 组件间联动 / 事件编程
- 没有应用级角色权限和分享发布流程
- 发布只保留一个快照，没有版本历史和回滚
- Scenario 工具条目前提供选择/新建/Step 切换；没有分支、合并、删除
- 只支持 Scenario 全局列表，不按应用隔离场景
- 没有应用模板、导入导出和布局持久化的自由坐标
- 没有 AIP 自动生成应用

### 后续最自然的扩展

1. **行选择 + 行内 Action**：表格选中一行，Action 参数通过上下文注入
2. **Object Detail / Chart 组件**
3. **组件联动**：一个组件选择变化，另一个组件过滤
4. **页面级 Scenario 选择**：当前 Scenario / Step 传给所有组件
5. **版本化发布**：发布历史、回滚、差异
6. **权限**：谁可以编辑/发布/运行应用
7. **App 模板**：从 JSON 导入/导出 Definition
8. **AIP 生成 App 草案**：模型生成 pages/widgets JSON，用户在 Builder 确认后发布

### 如何新增一个 Widget 类型

1. 在 `apps/web/src/appBuilder.ts` 的 `WidgetType` / `WIDGET_TYPE_META` 增加类型
2. 在 `AppBuilder.vue` 添加对应的配置表单
3. 新建 `pages/apps/widgets/WidgetXxx.vue`
4. 在 `AppRuntime.vue` 的 `widgetComponents` 映射中注册
5. 如需后端支持，新增/复用已有 API，避免在组件里硬编码复杂逻辑

---

## 9. 相关文件

- `packages/ontology-core/src/application.ts`
- `packages/ontology-core/sql/application.sql`
- `apps/server/src/index.ts`
- `apps/web/src/api.ts`
- `apps/web/src/appBuilder.ts`
- `apps/web/src/pages/apps/AppList.vue`
- `apps/web/src/pages/apps/AppBuilder.vue`
- `apps/web/src/pages/apps/AppRuntime.vue`
- `apps/web/src/pages/apps/widgets/WidgetMarkdown.vue`
- `apps/web/src/pages/apps/widgets/WidgetObjectTable.vue`
- `apps/web/src/pages/apps/widgets/WidgetMetric.vue`
- `apps/web/src/pages/apps/widgets/WidgetAction.vue`
- `apps/web/src/pages/apps/widgets/WidgetFunction.vue`
- `scripts/qa-apps.mjs`
- `scripts/qa-scenario.mjs`

## 10. 运行

```bash
npm run app:init          # 创建 application 表
npm run scenario:init     # 如尚未创建 scenario 表
npm run seed:world-cup    # 如需 World Cup 示例数据
npm run seed:sample-apps  # 创建/更新两个示例应用
npm run dev --workspace=apps/server
npm run dev --workspace=apps/web
```

访问：

```
http://localhost:5173/apps
```
