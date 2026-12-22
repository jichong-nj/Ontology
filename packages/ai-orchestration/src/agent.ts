// AIP Agent 运行时 —— 单一多能力 Agent
// 设计：一个 Agent 通过 function-calling 承载本体的全部能力（函数/动作/规则/探索/告警）。
// 与具体 HTTP 解耦：由 server 注入 Runtime（进程内直接调用 repo / sandbox / 调度器 / pool）。

import { OpenAICompatibleLLM, type ChatMessage, type ToolSpec, type ToolCall, type LLMUsage } from './llm-gateway';
import { parseXmlToolCalls, stripToolCallXml } from './xml-tool-calls';
import type { AIPAgentConfig } from '@ontology/ontology-core';

// 运行时激活的模型引用：包含模型名与其所属 provider 的接入点
export interface ActiveModelRef {
  apiName: string;       // 调用 API 用的模型名
  baseUrl: string;       // provider 的 base_url
  apiKey?: string;
  accessToken?: string;  // 预留：部分 provider 用 Bearer
  isReasoning?: boolean;
  maxTokens?: number;
}

// 进程内能力执行器（由 server 注入，避免 Agent 自己拼 SQL）
export interface AgentRuntime {
  listFunctions(opts?: { keyword?: string; limit?: number; offset?: number }): Promise<unknown>;
  listActions(opts?: { keyword?: string; limit?: number; offset?: number }): Promise<unknown>;
  listRules(opts?: { keyword?: string; limit?: number; offset?: number }): Promise<unknown>;
  listObjectTypes(opts?: { objectTypes?: string[]; keyword?: string; limit?: number; offset?: number }): Promise<unknown>;
  invokeFunction(name: string, args: Record<string, unknown>): Promise<unknown>;
  triggerAction(name: string, args: Record<string, unknown>): Promise<unknown>;
  runRules(): Promise<unknown>;
  listAlerts(opts?: { keyword?: string; limit?: number; offset?: number }): Promise<unknown>;
  getInstances(objectType: string, opts?: {
    filter?: unknown[];
    dateFilter?: { property: string; lastNDays: number };
    relatedFilter?: unknown[];
    orderBy?: string; order?: 'asc' | 'desc';
    pageSize?: number; pageToken?: string;
  }): Promise<unknown>;
  getObjectLinks(objectType: string, objectRid: string): Promise<unknown>;
  aggregate(objectType: string, property: string, topN?: number): Promise<unknown>;
  aggregateQuery(objectType: string, opts: Record<string, unknown>): Promise<unknown>;
  searchAround(objectType: string, opts: Record<string, unknown>): Promise<unknown>;
  histogram(objectType: string, property: string, buckets?: number): Promise<unknown>;
  // 受限 NL2SQL：仅允许只读 SELECT，在 S1 源库执行；allowTables 为白名单（来自 S2 元数据的真实表名）
  runSql(sql: string, allowTables: string[], limit?: number): Promise<unknown>;
  // 数据源建模：列出已接入的 S1 数据源（供"引入某表建对象类型"流程选源）
  listSourceConnections(): Promise<Array<{ id: string; displayName: string; dbType?: string; database?: string }>>;
  // 关系建模：关系类型列表 / 单个对象类型完整定义（含属性映射）
  listLinkTypes(opts?: { keyword?: string; limit?: number; offset?: number }): Promise<unknown>;
  getObjectType(apiName: string): Promise<unknown>;
  // 对象类型建模：创建对象类型（含属性与数据源映射）
  createObjectType(def: {
    apiName: string; displayName: string; description?: string;
    properties?: Array<Record<string, unknown>>;
    sourceConnectionId?: string; sourceTable?: string;
    titleProperty?: string;
  }): Promise<unknown>;
  // 关系类型建模：创建关系类型
  createLinkType(def: {
    apiName: string; displayName: string; description?: string;
    sourceType: string; targetType: string;
    cardinality?: 'one_to_one' | 'one_to_many' | 'many_to_one' | 'many_to_many';
    sourceCardinality?: 'one' | 'many'; targetCardinality?: 'one' | 'many';
    // 外键模式：通过源表的外键列关联目标对象。
    foreignKey?: string; targetKeyProperty?: string; primaryKey?: string;
    pluralName?: string;
    // 旧兼容入口：joinType + sourceColumn/targetColumn。
    joinType?: 'foreign_key' | 'junction_table';
    sourceColumn?: string; targetColumn?: string;
    // 中间表模式。
    junctionTable?: string; junctionSourceColumn?: string; junctionTargetColumn?: string;
    /** 是否在创建后尝试从源表同步关系实例，默认 true */
    sync?: boolean;
  }): Promise<unknown>;
  // 派生/函数建模：注册函数、给对象类型加属性、计算派生属性验证
  createFunction(def: {
    apiName: string; displayName: string; description?: string; body: string;
    kind?: 'query' | 'edit'; pure?: boolean;
    inputs?: Array<Record<string, unknown>>; outputSpec?: Array<Record<string, unknown>>;
  }): Promise<unknown>;
  deleteFunction(apiName: string): Promise<unknown>;
  upsertObjectTypeProperty(apiName: string, property: Record<string, unknown>): Promise<unknown>;
  computeDerived(objectType: string, property: string, rid: string): Promise<unknown>;
  // 平台生成型对象的实例删除（带关系级联）
  deleteInstance(objectType: string, objectRid: string): Promise<unknown>;
  // 删除对象类型（含映射与实例）
  deleteObjectType(apiName: string): Promise<unknown>;
  // 删除关系类型（含关系实例）
  deleteLinkType(apiName: string): Promise<unknown>;
  // 删除动作
  deleteAction(apiName: string): Promise<unknown>;
  // 删除规则
  deleteRule(apiName: string): Promise<unknown>;
  // 删除值类型
  deleteValueType(apiName: string): Promise<unknown>;
  // 删除共享属性
  deleteSharedProperty(apiName: string): Promise<unknown>;
  // 删除工作流
  deleteWorkflow(apiName: string): Promise<unknown>;
  // 共享属性管理
  listSharedProperties(): Promise<unknown>;
  createSharedProperty(def: {
    apiName: string; displayName: string; type: string;
    description?: string; valueType?: string; allowedValues?: unknown;
    unit?: string; format?: string; defaultValue?: unknown;
  }): Promise<unknown>;
  updateSharedProperty(apiName: string, patch: Record<string, unknown>): Promise<unknown>;
  // 工作流管理
  listWorkflows(): Promise<unknown>;
  listValueTypes(): Promise<unknown>;
  createValueType(def: {
    apiName: string; displayName: string; baseType: string;
    description?: string; allowedValues?: unknown; constraint?: unknown;
    failureMessage?: string; example?: string;
  }): Promise<unknown>;
  updateValueType(apiName: string, patch: Record<string, unknown>): Promise<unknown>;
  // 自动化：创建动作（effect 指向已注册函数）与规则（触发 + 条件函数 + 动作）
  createAction(def: {
    apiName: string; displayName: string; description?: string; effectFunction: string;
    parameters?: Array<Record<string, unknown>>;
    preconditions?: Array<Record<string, unknown>>;
  }): Promise<unknown>;
  createRule(def: {
    apiName: string; displayName: string; enabled?: boolean;
    trigger: { kind: 'schedule'; intervalSeconds: number } | { kind: 'event'; on: 'object_write'; objectType: string };
    conditionFunction: string; actionApiName: string;
    params?: Record<string, unknown>; targetObjectType?: string;
  }): Promise<unknown>;
  // 数据源建模：列出某 schema 下的全部表名（只读）
  listSourceTables(connId: string, schema?: string): Promise<unknown>;
  // 数据源建模：读取某数据源中一张表的完整结构 + 样例行（不落库，只供分析）
  inspectSourceTable(connId: string, schema: string, table: string): Promise<unknown>;
}

export interface AgentRunResult {
  reply: string;
  steps: Array<{ tool: string; args: unknown; result: unknown }>;
}

// 流式事件：让前端逐步展示「调用模型 → 思考 → 查询 → 动作 → 完成」
export type AgentEvent =
  | { type: 'call'; step: number; model: string }          // 即将向某模型发起第 step 次调用
  | { type: 'call_status'; step: number; ok: boolean; message?: string } // 该次调用成功/失败
  | { type: 'usage'; step: number; usage: LLMUsage; elapsedMs: number; ttftMs: number | null; decodeMs: number | null } // 单次模型调用 token/耗时
  | { type: 'thought'; content: string; collapsed?: boolean } // 思考/思维链（可折叠查看）
  | { type: 'reply_chunk'; content: string }               // 最终答复的增量片段（流式）
  | { type: 'action'; id: string; step: number; tool: string; args: unknown } // 即将调用工具
  | { type: 'result'; id: string; step: number; tool: string; ok: boolean; result: unknown } // 工具返回
  | { type: 'error'; message: string }
  | { type: 'done'; reply: string }; // 最终答复（兜底，增量已通过 reply_chunk 推送）

const TOOL_GROUPS: Record<string, string[]> = {
  functions: ['invoke_function', 'list_functions'],
  actions: ['trigger_action', 'list_actions'],
  rules: ['run_rules', 'list_rules'],
  explore: ['list_object_types', 'get_instances', 'get_object_links', 'search_around', 'aggregate', 'histogram'],
  alerts: ['list_alerts'],
  // 受限 NL2SQL：LLM 生成只读 SELECT，在 S1 源库白名单表内执行（不回写源）
  sql: ['run_sql'],
  // 数据源建模：列出数据源 / 读取源表结构与样例 / 创建对象类型与关系类型
  modeling: ['list_source_connections', 'list_source_tables', 'inspect_source_table', 'list_link_types', 'inspect_object_type', 'create_object_type', 'create_link_type', 'list_functions', 'create_function', 'delete_function', 'add_object_type_property', 'compute_derived', 'invoke_function', 'create_action', 'create_rule', 'delete_instance', 'list_value_types', 'create_value_type', 'update_value_type'],
  // 删除操作：删除对象类型/关系类型/动作/规则/值类型/共享属性/工作流
  delete: ['delete_object_type', 'delete_link_type', 'delete_action', 'delete_rule', 'delete_value_type', 'delete_shared_property', 'delete_workflow'],
  // 共享属性管理：列出共享属性
  shared_properties: ['list_shared_properties', 'create_shared_property', 'update_shared_property'],
  // 工作流管理：列出工作流
  workflows: ['list_workflows'],
};

function allToolSpecs(): ToolSpec[] {
  return [
    {
      type: 'function',
      function: {
        name: 'list_functions',
        description: '列出可用的 Ontology 函数（含说明与入参），用于发现能力。支持 keyword/limit/offset，返回 { total, count, hasMore, items }。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '按 apiName/显示名模糊过滤（可选）' },
            limit: { type: 'number', description: '返回条数，默认 100，上限 500' },
            offset: { type: 'number', description: '偏移量，默认 0' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'invoke_function',
        description: '执行一个 Ontology 函数（如离职风险评估 evaluateDimissionRisk），传入函数名与参数。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '函数 apiName' },
            args: { type: 'object', description: '函数入参对象' },
          },
          required: ['name', 'args'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_actions',
        description: '列出已注册的动作（Action）。支持 keyword/limit/offset，返回 { total, count, hasMore, items }。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '按 apiName/显示名模糊过滤（可选）' },
            limit: { type: 'number', description: '返回条数，默认 100，上限 500' },
            offset: { type: 'number', description: '偏移量，默认 0' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'trigger_action',
        description: '触发一个动作（如生成告警 createDimissionAlert），传入动作名与参数。',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '动作 apiName' },
            args: { type: 'object', description: '动作参数对象' },
          },
          required: ['name', 'args'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_rules',
        description: '列出自动化规则（含启用状态）。支持 keyword/limit/offset，返回 { total, count, hasMore, items }。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '按 apiName/显示名模糊过滤（可选）' },
            limit: { type: 'number', description: '返回条数，默认 100，上限 500' },
            offset: { type: 'number', description: '偏移量，默认 0' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'run_rules',
        description: '手动触发全部自动化规则（如离职风险评分并生成告警）。',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_object_types',
        description: '列出本体中的对象类型（apiName/显示名/描述）。支持 keyword 模糊搜索与 limit/offset 分页；' +
          '返回 { total, count, hasMore, items }。对象类型较多时请先用 keyword 缩小范围，只依据本工具真实返回的类型作答，不得臆测。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '按 apiName/显示名模糊过滤（可选）' },
            limit: { type: 'number', description: '返回条数，默认 100，上限 500' },
            offset: { type: 'number', description: '偏移量，默认 0' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_instances',
        description: '获取某对象类型的实例（对齐 Palantir 思路：支持属性过滤 + 游标分页）。' +
          'filter 为条件列表，每项 { property, operator, value }，operator 支持 eq/neq/gt/gte/lt/lte/contains/isNull（数值/日期比较按数值处理）；多条件 AND 组合。' +
          '返回 { data, nextPageToken }；nextPageToken 非空时带上它作为 pageToken 再调用以获取下一页；为空表示末页。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string', description: '对象类型 apiName' },
            filter: {
              type: 'array',
              description: '过滤条件数组，例：[{property:"dimissionRisk",operator:"gte",value:0.8}]',
              items: {
                type: 'object',
                properties: {
                  property: { type: 'string' },
                  operator: { type: 'string', enum: ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'isNull'] },
                  value: {},
                },
                required: ['property', 'operator'],
              },
            },
            dateFilter: {
              type: 'object',
              description: '相对时间窗口：{property:"startDate", lastNDays:30}',
              properties: { property: { type: 'string' }, lastNDays: { type: 'number' } },
            },
            relatedFilter: {
              type: 'array',
              description: '按关联对象属性过滤：[{fkProperty:"managerId", targetObjectType:"Employee", filter:[{property:"email",operator:"eq",value:"x"}]}]',
              items: { type: 'object' },
            },
            orderBy: { type: 'string', description: '排序属性 apiName（必须在该对象类型上已定义；数值属性按数值排序）' },
            order: { type: 'string', enum: ['asc', 'desc'], description: '排序方向，默认 asc；TopN 用 desc + pageSize' },
            pageSize: { type: 'number', description: '每页条数，默认 100，上限 1000；TopN 时作为 limit' },
            pageToken: { type: 'string', description: '上一页返回的 nextPageToken；首页不传（与 orderBy 不能同时使用）' },
          },
          required: ['objectType'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'get_object_links',
        description: '获取某对象实例的全部关联关系（按 link_type 分组，含对端对象）。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string', description: '对象类型 apiName' },
            objectRid: { type: 'string', description: '对象实例 rid' },
          },
          required: ['objectType', 'objectRid'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'search_around',
        description:
          'Search Around：从对象集（filter 或 rids）沿关系跳到对端对象集，返回对端对象。' +
          'direction 表示当前对象在关系中的角色（source/target）；可对结果再做 targetFilter 过滤，' +
          '支持 orderBy/pageSize。用于多跳/关联查询（如 部门→员工、设备→部门）。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string', description: '当前对象类型 apiName' },
            filter: { type: 'array', description: '当前对象集过滤：[{property,operator,value}]', items: { type: 'object' } },
            rids: { type: 'array', description: '当前对象集 rid 列表（与 filter 二选一）', items: { type: 'string' } },
            linkType: { type: 'string', description: '关系类型 apiName' },
            direction: { type: 'string', enum: ['source', 'target'], description: '当前对象是关系的 source 还是 target' },
            targetFilter: { type: 'array', description: '对端对象过滤条件', items: { type: 'object' } },
            orderBy: { type: 'string', description: '对端对象排序属性' },
            order: { type: 'string', enum: ['asc', 'desc'] },
            pageSize: { type: 'number', description: '返回条数，默认 100' },
          },
          required: ['objectType', 'linkType', 'direction'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'aggregate',
        description:
          '聚合查询：过滤 + 分组 + 指标。支持 count/countDistinct/sum/avg/min/max；' +
          'groupBy 可按属性、日期（day/week/month，做趋势）、关联对象（外键→对端属性，如按部门名）、关系（link 遍历分组）；' +
          '没有 filter 时对整个对象类型聚合。简单分组计数可只用 property/topN（兼容旧用法）。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string' },
            property: { type: 'string', description: '旧用法：按该属性分组计数' },
            topN: { type: 'number', description: '旧用法：返回前 N 组' },
            filter: {
              type: 'array',
              description: '过滤条件：[{property,operator,value}]，operator 支持 eq/neq/gt/gte/lt/lte/contains/isNull',
              items: { type: 'object' },
            },
            dateFilter: {
              type: 'object',
              description: '相对时间窗口：{property:"startDate", lastNDays:30}',
              properties: { property: { type: 'string' }, lastNDays: { type: 'number' } },
            },
            relatedFilter: {
              type: 'array',
              description: '按关联对象属性过滤：[{fkProperty:"managerId", targetObjectType:"Employee", filter:[{property:"email",operator:"eq",value:"x"}]}]',
              items: { type: 'object' },
            },
            groupBy: {
              type: 'object',
              description:
                "分组方式：{kind:'property',property} | {kind:'date',property,unit:'day'|'week'|'month'} | " +
                "{kind:'related',fkProperty,targetObjectType,targetProperty} | {kind:'link',linkType,direction:'source'|'target',targetProperty?}",
            },
            metrics: {
              type: 'array',
              description: '指标：[{fn:"count"|"countDistinct"|"sum"|"avg"|"min"|"max", property?, alias?}]；默认 [{fn:"count"}]',
              items: { type: 'object' },
            },
            orderBy: { type: 'string', description: '按指标 alias 或 key 排序；默认第一个指标' },
            order: { type: 'string', enum: ['asc', 'desc'] },
            limit: { type: 'number', description: '返回行数上限，默认 100' },
          },
          required: ['objectType'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'histogram',
        description: '对数值属性做直方图分桶（如工时、薪资分布）。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string' },
            property: { type: 'string', description: '数值属性 apiName' },
            buckets: { type: 'number', description: '桶数，默认 20' },
          },
          required: ['objectType', 'property'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_alerts',
        description: '列出当前告警对象（Alert 实例）。支持 keyword/limit/offset，返回 { total, count, hasMore, items }。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '在实例属性中模糊匹配（可选）' },
            limit: { type: 'number', description: '返回条数，默认 100，上限 500' },
            offset: { type: 'number', description: '偏移量，默认 0' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'run_sql',
        description:
          '受限 NL2SQL：执行一条只读 SQL（仅允许 SELECT，禁止 INSERT/UPDATE/DELETE/DDL 等写操作；' +
          '只能查询白名单内的源库表，白名单来自 S2 元数据中的真实表名）。用于在对象/聚合查询无法覆盖时，' +
          '对底层 S1 源库做自由探索性查询。返回结果行数组（最多 limit 行）。' +
          '若生成的 SQL 涉及白名单外表或写操作，会被拒绝并返回错误。',
        parameters: {
          type: 'object',
          properties: {
            sql: { type: 'string', description: '只读 SELECT 语句' },
            allowTables: {
              type: 'array',
              description: '允许查询的真实表名白名单（来自对象类型底表的 source_table/真实表名）。例：["hr_employee","am_asset"]',
              items: { type: 'string' },
            },
            limit: { type: 'number', description: '返回行数上限，默认 200，上限 1000' },
          },
          required: ['sql', 'allowTables'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_source_connections',
        description:
          '列出已接入的 S1 数据源（名称、类型、数据库、schema）。用于"把某数据源里的某张表引入并创建对象类型"时先确定数据源。',
        parameters: { type: 'object', properties: {}, required: [] },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_object_type',
        description:
          '创建对象类型，可同时绑定数据源表并映射属性。创建前应先 list_source_connections 和 inspect_source_table 确认源表结构。' +
          '属性定义中 sourceMapping 指定源列映射，如 {apiName:"empCode", displayName:"工号", type:"string", sourceMapping:{column:"emp_code"}}。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '对象类型 apiName（PascalCase，唯一）' },
            displayName: { type: 'string', description: '显示名' },
            description: { type: 'string', description: '描述' },
            properties: {
              type: 'array',
              description: '属性定义数组：[{apiName, displayName, type, required, description, sourceMapping?:{column}, derivation?:{...}}]',
              items: { type: 'object' },
            },
            sourceConnectionId: { type: 'string', description: '数据源连接 id（来自 list_source_connections）' },
            sourceTable: { type: 'string', description: '源表名' },
            titleProperty: { type: 'string', description: '标题属性 apiName（用于显示）' },
          },
          required: ['apiName', 'displayName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_link_type',
        description:
          '创建关系类型，定义两个对象类型之间的关联。外键模式用 foreignKey + targetKeyProperty；' +
          '中间表模式用 junctionTable + sourceColumn/targetColumn。方向统一为“持有外键的一方作为源端”。' +
          '创建前应先确认源/目标对象类型已存在；默认会在创建后同步关系实例（sync 默认 true）。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '关系类型 apiName' },
            displayName: { type: 'string', description: '显示名' },
            description: { type: 'string', description: '描述' },
            sourceType: { type: 'string', description: '源对象类型 apiName' },
            targetType: { type: 'string', description: '目标对象类型 apiName' },
            cardinality: {
              type: 'string',
              enum: ['one_to_one', 'one_to_many', 'many_to_one', 'many_to_many'],
              description: '基数关系',
            },
            sourceCardinality: { type: 'string', enum: ['one', 'many'], description: '源端基数（可选，默认由 cardinality 推导）' },
            targetCardinality: { type: 'string', enum: ['one', 'many'], description: '目标端基数（可选，默认由 cardinality 推导）' },
            foreignKey: { type: 'string', description: '外键模式：源表中持有外键的列名，如 employment_org_id（源端 → 目标端）' },
            targetKeyProperty: { type: 'string', description: '外键模式：目标对象类型的主键属性 apiName，如 orgId' },
            primaryKey: { type: 'string', description: 'targetKeyProperty 的兼容别名' },
            pluralName: { type: 'string', description: '复数显示名（可选）' },
            joinType: {
              type: 'string',
              enum: ['foreign_key', 'junction_table'],
              description: '兼容旧参数：foreign_key 或 junction_table；建议优先使用 foreignKey/targetKeyProperty 或 junctionTable',
            },
            sourceColumn: { type: 'string', description: '兼容旧参数：外键模式时为外键列名；junction_table 时指向源表主键的列' },
            targetColumn: { type: 'string', description: '兼容旧参数：外键模式时为目标主键属性名；junction_table 时指向目标表主键的列' },
            junctionTable: { type: 'string', description: '关系实例来自的中间表名' },
            junctionSourceColumn: { type: 'string', description: '中间表中指向源表主键的列（兼容别名）' },
            junctionTargetColumn: { type: 'string', description: '中间表中指向目标表主键的列（兼容别名）' },
            sync: { type: 'boolean', description: '是否创建后从源表同步关系实例，默认 true；纯元数据测试可传 false' },
          },
          required: ['apiName', 'displayName', 'sourceType', 'targetType'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_function',
        description:
          '注册（或更新）一个 Ontology 函数。函数体必须是 TypeScript 源码，形如 "return async (args, ctx) => { ... }"；' +
          'ctx 提供 ctx.repo（读写仓库）、ctx.objects(objectType)（取实例）、ctx.links(linkType)（取关系边）。' +
          '用于实现多跳统计（平台声明式派生只支持单跳，多跳必须用函数）、或把计算结果写回实例属性。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '函数 apiName（PascalCase 或 camelCase，唯一）' },
            displayName: { type: 'string', description: '显示名' },
            description: { type: 'string', description: '函数说明' },
            body: { type: 'string', description: 'TS 源码，形如 return async (args, ctx) => { ... }' },
            kind: {
              type: 'string',
              enum: ['query', 'edit'],
              description: 'query=只读计算（可做派生属性/规则条件，沙箱禁止写对象）；edit=可写对象/关系（应通过 Action 触发）。默认 edit。',
            },
            pure: { type: 'boolean', description: '是否无副作用（query 恒 true）' },
            inputs: {
              type: 'array',
              description: '入参定义：[{name,type,required,description,valueType?,allowedValues?}]',
              items: { type: 'object' },
            },
            outputSpec: {
              type: 'array',
              description: '出参定义：[{name?,type,valueType?,description?}]；valueType 存在时会校验返回值',
              items: { type: 'object' },
            },
          },
          required: ['apiName', 'displayName', 'body'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_function',
        description:
          '删除一个 Ontology 函数（用于清理探测/临时函数）。若该函数正被任何对象类型的派生属性（reducerFn）引用，会被拒绝并列出引用位置。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的函数 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_value_types',
        description: '列出现有值类型（Value Types）：apiName/基础类型/枚举或约束。给属性挂 valueType 前先查。',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_value_type',
        description:
          '创建一个值类型（Value Type）公共定义，供对象属性或共享属性通过 valueType 引用。' +
          '写操作；创建前先用 list_value_types 避免重名。例如 Gender/性别/string/男生女。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '字母开头，仅字母数字下划线' },
            displayName: { type: 'string' },
            baseType: { type: 'string', enum: ['string', 'integer', 'float', 'boolean', 'date', 'timestamp', 'geopoint', 'array', 'object'] },
            description: { type: 'string', description: '公共定义的语义说明' },
            allowedValues: { type: 'array', description: '枚举取值：[{value,label,description}]', items: { type: 'object' } },
            constraint: {
              type: 'object',
              description: '范围约束 {kind:"range",min?,max?} 或正则 {kind:"regex",pattern}',
              properties: {
                kind: { type: 'string', enum: ['range', 'regex'] },
                min: { type: 'number' },
                max: { type: 'number' },
                pattern: { type: 'string' },
              },
              required: ['kind'],
            },
            failureMessage: { type: 'string' },
            example: { type: 'string' },
          },
          required: ['apiName', 'displayName', 'baseType'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'update_value_type',
        description: '更新已存在的值类型（Value Type）公共定义；引用它的属性会在未覆盖时同步元数据。写操作。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要更新的值类型 apiName' },
            patch: {
              type: 'object',
              description: '要更新的字段：displayName/baseType/description/allowedValues/constraint/failureMessage/example',
              properties: {
                displayName: { type: 'string' },
                baseType: { type: 'string', enum: ['string', 'integer', 'float', 'boolean', 'date', 'timestamp', 'geopoint', 'array', 'object'] },
                description: { type: 'string' },
                allowedValues: { type: 'array', items: { type: 'object' } },
                constraint: { type: 'object' },
                failureMessage: { type: 'string' },
                example: { type: 'string' },
              },
            },
          },
          required: ['apiName', 'patch'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'add_object_type_property',
        description:
          '给已存在的对象类型新增/更新一个属性（按 apiName 覆盖）。可创建派生属性：' +
          'derived=true 且 reducerFn=<已注册函数 apiName>；派生属性不写源库、每次计算时调用函数。' +
          '不要给源表不存在的列编造 sourceMapping。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '对象类型 apiName，如 Organization' },
            property: {
              type: 'object',
              description:
                '属性定义（按 apiName 合并，只覆盖传入字段）：{apiName, displayName, type, required, derived, reducerFn, ' +
                'description, allowedValues, valueType, sharedRef, unit, format, defaultValue}。' +
                '枚举字段用 allowedValues 或已存在的 valueType；不要编造 valueType 名称；引用共享属性时用 sharedRef。',
              properties: {
                apiName: { type: 'string' },
                displayName: { type: 'string' },
                type: { type: 'string', description: 'string/integer/float/boolean/date/timestamp' },
                required: { type: 'boolean' },
                derived: { type: 'boolean' },
                reducerFn: { type: 'string', description: '派生属性引用的函数 apiName' },
                description: { type: 'string', description: '属性语义说明（写入后 inspect_object_type 可复核）' },
                allowedValues: {
                  type: 'array',
                  description: '枚举取值：[{value,label,description}]',
                  items: { type: 'object' },
                },
                valueType: { type: 'string', description: '已存在的值类型 apiName（用 list_value_types 查看）' },
                sharedRef: { type: 'string', description: '引用的共享属性 apiName（先用 list_shared_properties 查看）；属性 apiName 应与共享属性一致' },
                unit: { type: 'string', description: '单位，如 小时/元' },
                format: { type: 'string', description: '展示格式，如 date/percent/currency' },
                defaultValue: { description: '同步时缺失值的默认填充' },
                derivation: {
                  type: 'object',
                  description:
                    '派生口径：{kind: linkAggregation|expression|function, function?, args?, resultNote?, ' +
                    'linkType?, direction?, targetProperty?, aggregation?, expression?}。' +
                    'function 模式必须引用已存在的函数；resultNote 写口径边界（如"仅统计 approved"）。',
                  properties: {
                    kind: { type: 'string', enum: ['linkAggregation', 'expression', 'function'] },
                    function: { type: 'string', description: '函数 apiName（kind=function）' },
                    args: { type: 'object', description: '参数绑定，如 {orgId:"$id"}' },
                    resultNote: { type: 'string', description: '口径说明/过滤边界' },
                    linkType: { type: 'string' },
                    direction: { type: 'string', enum: ['source', 'target'] },
                    targetProperty: { type: 'string' },
                    aggregation: { type: 'string', enum: ['count', 'countDistinct', 'avg', 'sum', 'min', 'max', 'collect'] },
                    expression: { type: 'string' },
                  },
                  required: ['kind'],
                },
              },
              required: ['apiName', 'displayName', 'type'],
            },
          },
          required: ['apiName', 'property'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'compute_derived',
        description:
          '计算某个派生属性在指定实例上的值（用于创建后验证）。objectType + property + rid（如 Organization:1）。' +
          '若属性不是派生属性或未绑定函数会报错。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string' },
            property: { type: 'string', description: '派生属性 apiName' },
            rid: { type: 'string', description: '对象实例 rid，如 Organization:1' },
          },
          required: ['objectType', 'property', 'rid'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_instance',
        description:
          '删除单个对象实例，并级联删除以它为端点的关系边。仅允许**平台生成型**对象（无 sourceTable，如 Alert）；' +
          '源映射型业务对象会被拒绝（需通过同步/业务侧处理）。删除前必须向用户确认 objectType 与 rid。',
        parameters: {
          type: 'object',
          properties: {
            objectType: { type: 'string', description: '对象类型 apiName，如 Alert' },
            objectRid: { type: 'string', description: '实例 rid，如 Alert:xxx（裸 id 也可，会自动补前缀）' },
          },
          required: ['objectType', 'objectRid'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_action',
        description:
          '创建动作（Action），effect 指向一个已注册函数。规则命中后由该动作落地（写对象/通知等）。' +
          '创建前应先 list_functions 确认函数存在；action 会后台执行，创建前应向用户说明。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '动作 apiName' },
            displayName: { type: 'string' },
            description: { type: 'string' },
            effectFunction: { type: 'string', description: '已注册函数 apiName（动作执行时调用）' },
            parameters: {
              type: 'array',
              description: '参数定义（可选）：[{name,type,required,description,valueType?,allowedValues?}]；触发时按约束校验',
              items: { type: 'object' },
            },
          },
          required: ['apiName', 'displayName', 'effectFunction'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_rule',
        description:
          '创建自动化规则：trigger（schedule：intervalSeconds 最小 5；event：object_write + objectType）+ conditionFunction + actionApiName。' +
          '条件函数必须返回 {flagged:[...]} 才会执行动作。事件触发只覆盖平台写入（同步/动作/函数），源库直接改动不会触发。' +
          '规则创建后会自动在后台执行，请先向用户确认。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string' },
            displayName: { type: 'string' },
            enabled: { type: 'boolean', description: '默认 true' },
            trigger: {
              type: 'object',
              description: "schedule: {kind:'schedule', intervalSeconds:number}；event: {kind:'event', on:'object_write', objectType:string}",
              properties: {
                kind: { type: 'string', enum: ['schedule', 'event'] },
                intervalSeconds: { type: 'number' },
                on: { type: 'string', enum: ['object_write'] },
                objectType: { type: 'string' },
              },
              required: ['kind'],
            },
            conditionFunction: { type: 'string', description: '已注册函数 apiName' },
            actionApiName: { type: 'string', description: '已注册动作 apiName' },
            params: { type: 'object', description: '传给条件函数的参数' },
            targetObjectType: { type: 'string', description: '动作落点对象类型（写对象类动作用）' },
          },
          required: ['apiName', 'displayName', 'trigger', 'conditionFunction', 'actionApiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_link_types',
        description: '列出当前本体中已存在的关系类型（apiName/显示名/源对象/目标对象/基数），用于关系建模前避免重复。' +
          '支持 keyword 模糊搜索与 limit/offset 分页，返回 { total, count, hasMore, items }。',
        parameters: {
          type: 'object',
          properties: {
            keyword: { type: 'string', description: '按 apiName/显示名模糊过滤（可选）' },
            limit: { type: 'number', description: '返回条数，默认 100，上限 500' },
            offset: { type: 'number', description: '偏移量，默认 0' },
          },
          required: [],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'inspect_object_type',
        description:
          '读取某个对象类型的完整定义：属性列表（含 sourceMapping 源列映射）、源连接/源表、titleProperty。' +
          '用于设计关系类型时确认外键列与主键属性。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '对象类型 apiName，如 Organization' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_source_tables',
        description:
          '列出某个 S1 数据源指定 schema 下的全部表名（只读）。当用户问"这个数据源有哪些表"或开始建模前，' +
          '先调用本工具拿到真实表名，再对具体表调用 inspect_source_table。不要靠猜测表名。',
        parameters: {
          type: 'object',
          properties: {
            connId: { type: 'string', description: '数据源连接 id（来自 list_source_connections）' },
            schema: { type: 'string', description: 'schema 名，PostgreSQL 通常为 public' },
          },
          required: ['connId'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'inspect_source_table',
        description:
          '读取某个 S1 数据源中一张表的结构（字段名/类型/是否主键/是否可空）与少量样例行，用于分析该表如何建模。' +
          '只读，不会修改源库，也不会创建任何对象类型。',
        parameters: {
          type: 'object',
          properties: {
            connId: { type: 'string', description: '数据源连接 id（来自 list_source_connections）' },
            schema: { type: 'string', description: 'schema 名，PostgreSQL 通常为 public' },
            table: { type: 'string', description: '表名' },
          },
          required: ['connId', 'table'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_object_type',
        description:
          '删除一个对象类型，同时清理其数据源映射与所有实例。删除前请确认该对象类型不再被使用，' +
          '建议先用 inspect_object_type 查看定义、list_object_types 确认存在。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的对象类型 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_link_type',
        description:
          '删除一个关系类型，同时清理其所有关系实例。删除前请确认该关系类型不再被使用，' +
          '建议先用 list_link_types 确认存在。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的关系类型 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_action',
        description:
          '删除一个动作（Action）。删除前请确认该动作不再被任何规则引用，' +
          '建议先用 list_actions 确认存在。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的动作 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_rule',
        description:
          '删除一个自动化规则。删除前请确认该规则不再需要，' +
          '建议先用 list_rules 确认存在。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的规则 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_value_type',
        description:
          '删除一个值类型（Value Type）。删除前请确认该值类型未被任何属性引用，' +
          '建议先用 list_value_types 确认存在。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的值类型 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_shared_property',
        description:
          '删除一个共享属性（Shared Property）。删除前请确认该共享属性未被任何对象类型引用，' +
          '建议先检查使用情况。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的共享属性 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'delete_workflow',
        description:
          '删除一个工作流（Workflow）。删除前请确认该工作流不再需要，' +
          '建议先确认工作流未被其他流程引用。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要删除的工作流 apiName' },
          },
          required: ['apiName'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_shared_properties',
        description:
          '列出所有共享属性（Shared Properties）。返回共享属性的 apiName、显示名、基础类型、描述等信息。',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'create_shared_property',
        description:
          '创建一个共享属性（Shared Property）公共定义。写操作；创建前先用 list_shared_properties 避免重名。' +
          '之后可在对象类型上通过 add_object_type_property 的 sharedRef 引用。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string' },
            displayName: { type: 'string' },
            type: { type: 'string', enum: ['string', 'integer', 'float', 'boolean', 'date', 'timestamp', 'geopoint', 'array', 'object'] },
            description: { type: 'string' },
            valueType: { type: 'string', description: '可选；引用的值类型 apiName（需已存在）' },
            allowedValues: { type: 'array', items: { type: 'object' } },
            unit: { type: 'string' },
            format: { type: 'string' },
            defaultValue: { description: '缺失值默认填充' },
          },
          required: ['apiName', 'displayName', 'type'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'update_shared_property',
        description: '更新已存在的共享属性（Shared Property）；未覆盖的引用方会自动同步显示名/类型/描述等元数据。写操作。',
        parameters: {
          type: 'object',
          properties: {
            apiName: { type: 'string', description: '要更新的共享属性 apiName' },
            patch: {
              type: 'object',
              description: '要更新的字段：displayName/type/description/valueType/allowedValues/unit/format/defaultValue',
              properties: {
                displayName: { type: 'string' },
                type: { type: 'string' },
                description: { type: 'string' },
                valueType: { type: 'string' },
                allowedValues: { type: 'array', items: { type: 'object' } },
                unit: { type: 'string' },
                format: { type: 'string' },
                defaultValue: {},
              },
            },
          },
          required: ['apiName', 'patch'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_workflows',
        description:
          '列出所有工作流（Workflows）。返回工作流的 apiName、显示名、状态、触发器类型等信息。' +
          '用于在删除工作流前查看现有清单。',
        parameters: { type: 'object', properties: {} },
      },
    },
  ];
}

function buildToolMap(rt: AgentRuntime, cfg: AIPAgentConfig) {
  const allowed = cfg.objectTypes ?? [];
  const deny = (objectType: string) =>
    allowed.length > 0 && !allowed.includes(objectType)
      ? { error: `该 Agent 无权访问对象类型 "${objectType}"（白名单：${allowed.join(', ')}）` }
      : null;
  return {
    list_functions: async (a: any) => listEnvelope(await rt.listFunctions({ keyword: a?.keyword, limit: a?.limit, offset: a?.offset }), a?.offset),
    invoke_function: async (a: any) => rt.invokeFunction(a.name, a.args ?? {}),
    list_actions: async (a: any) => listEnvelope(await rt.listActions({ keyword: a?.keyword, limit: a?.limit, offset: a?.offset }), a?.offset),
    trigger_action: async (a: any) => rt.triggerAction(a.name, a.args ?? {}),
    list_rules: async (a: any) => listEnvelope(await rt.listRules({ keyword: a?.keyword, limit: a?.limit, offset: a?.offset }), a?.offset),
    run_rules: async () => rt.runRules(),
    list_object_types: async (a: any) => {
      const r: any = await rt.listObjectTypes({
        objectTypes: allowed, keyword: a?.keyword, limit: a?.limit, offset: a?.offset,
      });
      if (Array.isArray(r)) return r;
      return { total: r.total, count: r.items.length, hasMore: (a?.offset ?? 0) + r.items.length < r.total, items: r.items };
    },
    get_instances: async (a: any) => {
      const err = deny(a.objectType);
      if (err) return err;
      return rt.getInstances(a.objectType, {
        filter: a.filter,
        dateFilter: a.dateFilter,
        relatedFilter: a.relatedFilter,
        orderBy: a.orderBy,
        order: a.order,
        pageSize: a.pageSize,
        pageToken: a.pageToken,
      });
    },
    search_around: async (a: any) => {
      const err = deny(a.objectType);
      if (err) return err;
      return rt.searchAround(a.objectType, {
        rids: a.rids, filter: a.filter, linkType: a.linkType, direction: a.direction,
        targetFilter: a.targetFilter, orderBy: a.orderBy, order: a.order, pageSize: a.pageSize,
      });
    },
    get_object_links: async (a: any) => {
      const err = deny(a.objectType);
      if (err) return err;
      return rt.getObjectLinks(a.objectType, a.objectRid);
    },
    aggregate: async (a: any) => {
      const err = deny(a.objectType);
      if (err) return err;
      if (a.metrics || a.filter || a.dateFilter || a.relatedFilter || a.groupBy || a.orderBy || a.limit) {
        return rt.aggregateQuery(a.objectType, {
          filter: a.filter, dateFilter: a.dateFilter, relatedFilter: a.relatedFilter,
          groupBy: a.groupBy, metrics: a.metrics, orderBy: a.orderBy, order: a.order, limit: a.limit,
        });
      }
      return rt.aggregate(a.objectType, a.property, a.topN);
    },
    histogram: async (a: any) => {
      const err = deny(a.objectType);
      if (err) return err;
      return rt.histogram(a.objectType, a.property, a.buckets);
    },
    list_alerts: async (a: any) => listEnvelope(await rt.listAlerts({ keyword: a?.keyword, limit: a?.limit, offset: a?.offset }), a?.offset),
    run_sql: async (a: any) => {
      const allow = Array.isArray(a.allowTables) ? a.allowTables : [];
      return rt.runSql(a.sql, allow, a.limit);
    },
    list_source_connections: async () => rt.listSourceConnections(),
    create_object_type: async (a: any) => rt.createObjectType({
      apiName: a.apiName, displayName: a.displayName, description: a.description,
      properties: a.properties, sourceConnectionId: a.sourceConnectionId,
      sourceTable: a.sourceTable, titleProperty: a.titleProperty,
    }),
    create_link_type: async (a: any) => rt.createLinkType({
      apiName: a.apiName, displayName: a.displayName, description: a.description,
      sourceType: a.sourceType, targetType: a.targetType, cardinality: a.cardinality,
      sourceCardinality: a.sourceCardinality, targetCardinality: a.targetCardinality,
      foreignKey: a.foreignKey, targetKeyProperty: a.targetKeyProperty, primaryKey: a.primaryKey,
      pluralName: a.pluralName,
      joinType: a.joinType, sourceColumn: a.sourceColumn, targetColumn: a.targetColumn,
      junctionTable: a.junctionTable, junctionSourceColumn: a.junctionSourceColumn,
      junctionTargetColumn: a.junctionTargetColumn,
      sync: a.sync,
    }),
    list_link_types: async (a: any) => {
      const r: any = await rt.listLinkTypes({ keyword: a?.keyword, limit: a?.limit, offset: a?.offset });
      if (Array.isArray(r)) return r;
      return { total: r.total, count: r.items.length, hasMore: (a?.offset ?? 0) + r.items.length < r.total, items: r.items };
    },
    inspect_object_type: async (a: any) => rt.getObjectType(a.apiName),
    create_function: async (a: any) =>
      rt.createFunction({ apiName: a.apiName, displayName: a.displayName, description: a.description, body: a.body, kind: a.kind, pure: a.pure, inputs: a.inputs, outputSpec: a.outputSpec }),
    delete_function: async (a: any) => rt.deleteFunction(a.apiName),
    add_object_type_property: async (a: any) => rt.upsertObjectTypeProperty(a.apiName, a.property),
    list_value_types: async () => rt.listValueTypes(),
    create_value_type: async (a: any) => rt.createValueType({
      apiName: a.apiName, displayName: a.displayName, baseType: a.baseType,
      description: a.description, allowedValues: a.allowedValues, constraint: a.constraint,
      failureMessage: a.failureMessage, example: a.example,
    }),
    update_value_type: async (a: any) => rt.updateValueType(a.apiName, a.patch ?? {}),
    compute_derived: async (a: any) => rt.computeDerived(a.objectType, a.property, a.rid),
    delete_instance: async (a: any) => {
      const err = deny(a.objectType);
      if (err) return err;
      return rt.deleteInstance(a.objectType, a.objectRid);
    },
    create_action: async (a: any) => rt.createAction({
      apiName: a.apiName, displayName: a.displayName, description: a.description,
      effectFunction: a.effectFunction, parameters: a.parameters, preconditions: a.preconditions,
    }),
    create_rule: async (a: any) => rt.createRule({
      apiName: a.apiName, displayName: a.displayName, enabled: a.enabled,
      trigger: a.trigger, conditionFunction: a.conditionFunction, actionApiName: a.actionApiName,
      params: a.params, targetObjectType: a.targetObjectType,
    }),
    list_source_tables: async (a: any) => rt.listSourceTables(a.connId, a.schema),
    inspect_source_table: async (a: any) =>
      rt.inspectSourceTable(a.connId, a.schema || 'public', a.table),
    // 删除操作
    delete_object_type: async (a: any) => rt.deleteObjectType(a.apiName),
    delete_link_type: async (a: any) => rt.deleteLinkType(a.apiName),
    delete_action: async (a: any) => rt.deleteAction(a.apiName),
    delete_rule: async (a: any) => rt.deleteRule(a.apiName),
    delete_value_type: async (a: any) => rt.deleteValueType(a.apiName),
    delete_shared_property: async (a: any) => rt.deleteSharedProperty(a.apiName),
    delete_workflow: async (a: any) => rt.deleteWorkflow(a.apiName),
    // 共享属性管理
    list_shared_properties: async () => rt.listSharedProperties(),
    create_shared_property: async (a: any) => rt.createSharedProperty({
      apiName: a.apiName, displayName: a.displayName, type: a.type, description: a.description,
      valueType: a.valueType, allowedValues: a.allowedValues, unit: a.unit, format: a.format,
      defaultValue: a.defaultValue,
    }),
    update_shared_property: async (a: any) => rt.updateSharedProperty(a.apiName, a.patch ?? {}),
    // 工作流管理
    list_workflows: async () => rt.listWorkflows(),
  } as Record<string, (args: any) => Promise<unknown>>;
}

// 供 MCP 复用：返回启用工具的 JSON Schema 列表与执行映射（与内置智能体同一套）
export function buildAgentTools(rt: AgentRuntime, cfg: AIPAgentConfig): {
  specs: ToolSpec[];
  toolMap: Record<string, (args: any) => Promise<unknown>>;
} {
  return { specs: selectTools(cfg.enabledTools ?? []), toolMap: buildToolMap(rt, cfg) };
}

function selectTools(enabled: string[]): ToolSpec[] {
  const allowed = new Set<string>();
  for (const g of enabled) {
    for (const t of TOOL_GROUPS[g] ?? []) allowed.add(t);
  }
  return allToolSpecs().filter((s) => allowed.has(s.function.name));
}

function listEnvelope(r: any, offset = 0) {
  if (Array.isArray(r)) return r;
  return {
    total: r.total,
    count: r.items.length,
    hasMore: offset + r.items.length < r.total,
    items: r.items,
  };
}

function safeStringify(v: unknown): string {
  try {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 20000 ? s.slice(0, 20000) + '…(截断)' : s;
  } catch {
    return String(v);
  }
}

export class AIPAgent {
  private rt: AgentRuntime;
  private cfg: AIPAgentConfig;
  private active: ActiveModelRef | null = null;
  private llm: OpenAICompatibleLLM;

  constructor(cfg: AIPAgentConfig, rt: AgentRuntime, active?: ActiveModelRef) {
    this.cfg = cfg;
    this.rt = rt;
    if (!active) {
      throw new Error('未指定模型，请在 Agent 配置中选择模型（modelScope/defaultModelId）');
    }
    this.active = active;
    this.llm = new OpenAICompatibleLLM({
      baseURL: active.baseUrl,
      apiKey: active.apiKey || undefined,
      timeoutMs: 180_000,
    });
  }

  // 运行时切换模型（用户在前端下拉切换）。同时重建 LLM 接入点。
  setActiveModel(ref: ActiveModelRef): void {
    this.active = ref;
    this.llm = new OpenAICompatibleLLM({
      baseURL: ref.baseUrl,
      apiKey: ref.apiKey || undefined,
      timeoutMs: 180_000,
    });
  }

  private currentModelName(): string {
    return this.active?.apiName ?? 'local-model';
  }

  async run(message: string, history: ChatMessage[] = []): Promise<AgentRunResult> {
    const tools = selectTools(this.cfg.enabledTools);
    const messages: ChatMessage[] = [
      { role: 'system', content: this.cfg.systemPrompt },
      ...history,
      { role: 'user', content: message },
    ];

    const toolMap = buildToolMap(this.rt, this.cfg);
    const steps: AgentRunResult['steps'] = [];

    for (let step = 0; step < this.cfg.maxSteps; step++) {
      let resp;
      try {
        resp = await this.llm.chat({
          model: this.currentModelName(),
          messages,
          temperature: this.cfg.temperature,
          maxTokens: this.active?.maxTokens,
          tools,
        });
      } catch (e: any) {
        return { reply: `调用模型失败：${e.message}`, steps };
      }

      // 本地模型可能把工具调用输出成 XML 文本：兜底解析成 tool_calls
      {
        const parsed = parseXmlToolCalls(resp.content ?? '');
        if (parsed.calls.length) {
          console.warn('[agent] 检测到 XML 工具调用，已自动转换:', parsed.calls.map((c) => c.function.name).join(','));
          // 即使网关已返回 toolCalls，也要把文本里的 XML 去掉，避免泄漏到回复
          resp = {
            ...resp,
            content: parsed.cleaned || null,
            toolCalls: resp.toolCalls?.length ? resp.toolCalls : parsed.calls,
          };
        } else if ((resp.content ?? '').includes('<tool_call')) {
          resp = { ...resp, content: stripToolCallXml(resp.content ?? '') || null };
        }
      }

      // 没有工具调用 → 直接返回最终答复
      if (!resp.toolCalls || resp.toolCalls.length === 0) {
        return { reply: resp.content ?? resp.reasoningContent ?? '(模型未返回内容)', steps };
      }

      // 记录 assistant 的工具调用请求
      messages.push({
        role: 'assistant',
        content: resp.content,
        tool_calls: resp.toolCalls.map((tc: ToolCall) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function.name, arguments: tc.function.arguments },
        })),
      });

      // 逐个执行工具并把结果回灌
      for (const tc of resp.toolCalls) {
        const fn = toolMap[tc.function.name];
        let result: unknown;
        try {
          const args = safeParseArgs(tc.function.arguments);
          result = fn ? await fn(args) : { error: `未知工具: ${tc.function.name}` };
        } catch (e: any) {
          result = { error: e.message };
        }
        steps.push({ tool: tc.function.name, args: safeParseArgs(tc.function.arguments), result });
        messages.push({
          role: 'tool',
          content: safeStringify(result),
          tool_call_id: tc.id,
        });
      }
    }

    // 达到步数上限仍未产出纯文本：再请求一次让模型总结
    const final = await this.llm.chat({
      model: this.currentModelName(),
      messages,
      temperature: this.cfg.temperature,
      maxTokens: this.active?.maxTokens,
      tools: [], // 最后一步不再允许调用工具，强制产出总结
    });
    return { reply: final.content ?? '(已达到最大步数，未能总结)', steps };
  }

  // 流式运行：逐步 yield 事件（调用状态/思考/动作/结果/答复增量），用于前端实时展示
  async *runStream(message: string, history: ChatMessage[] = []): AsyncGenerator<AgentEvent> {
    const tools = selectTools(this.cfg.enabledTools);
    const messages: ChatMessage[] = [
      { role: 'system', content: this.cfg.systemPrompt },
      ...history,
      { role: 'user', content: message },
    ];

    const toolMap = buildToolMap(this.rt, this.cfg);

    for (let step = 0; step < this.cfg.maxSteps; step++) {
      const modelName = this.currentModelName();
      yield { type: 'call', step, model: modelName };
      let resp;
      let gotReplyChunk = false;
      const callStartedAt = Date.now();
      let firstTokenAt: number | null = null;
      let callUsage: LLMUsage | undefined;
      try {
        // 第一次流式：用于探测工具调用 + 流式输出思考/推理
        let accThought = '';
        let contentBuf = '';
        let emittedLen = 0;
        let toolCalls: ToolCall[] = [];
        const HOLDBACK = 48; // 暂扣尾部，避免把 <tool_call> 前缀当正文发出
        for await (const chunk of this.llm.chatStream({
          model: modelName,
          messages,
          temperature: this.cfg.temperature,
          maxTokens: this.active?.maxTokens,
          tools,
        })) {
          if (chunk.delta.reasoningContent) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            accThought += chunk.delta.reasoningContent;
            if (accThought.trim()) {
              yield { type: 'thought', content: chunk.delta.reasoningContent, collapsed: true };
            }
          }
          if (chunk.delta.content) {
            if (firstTokenAt === null) firstTokenAt = Date.now();
            contentBuf += chunk.delta.content;
            const xmlIdx = contentBuf.indexOf('<tool_call');
            const dsmlIdx = contentBuf.indexOf('<｜｜DSML｜｜');
            const markerIdx = Math.min(
              xmlIdx >= 0 ? xmlIdx : Infinity,
              dsmlIdx >= 0 ? dsmlIdx : Infinity,
            );
            // 工具调用标记之后的内容不能当正文流式发给用户；否则 DSML/XML 大块会在解析前泄漏。
            const safeEnd = markerIdx !== Infinity
              ? markerIdx
              : Math.max(emittedLen, contentBuf.length - HOLDBACK);
            if (safeEnd > emittedLen) {
              const piece = contentBuf.slice(emittedLen, safeEnd);
              emittedLen = safeEnd;
              if (piece) {
                gotReplyChunk = true;
                yield { type: 'reply_chunk', content: piece };
              }
            }
          }
          if (chunk.finished) {
            toolCalls = chunk.toolCalls;
            callUsage = chunk.usage;
          }
        }
        // XML 兜底：部分本地模型把 tool_call 当文本输出；剥离并转成真实工具调用
        let parsedCalls = toolCalls;
        let finalContent = contentBuf;
        const xmlParsed = parseXmlToolCalls(contentBuf);
        if (xmlParsed.calls.length) {
          console.warn('[agent] 检测到 XML 工具调用(stream)，已自动转换:', xmlParsed.calls.map((c) => c.function.name).join(','));
          // 即使网关已返回 toolCalls，也要剥离文本 XML，避免泄漏到回复
          finalContent = xmlParsed.cleaned;
          if (!parsedCalls || parsedCalls.length === 0) parsedCalls = xmlParsed.calls;
        } else if (finalContent.includes('<tool_call')) {
          finalContent = stripToolCallXml(finalContent);
        }
        // 补发剩余正文（若剥离了 XML，只补发 cleaned 中尚未发出的部分）
        const flushTarget = finalContent === contentBuf ? contentBuf : finalContent;
        if (flushTarget.length > emittedLen) {
          const piece = flushTarget.slice(emittedLen);
          if (piece) {
            gotReplyChunk = true;
            yield { type: 'reply_chunk', content: piece };
          }
          emittedLen = flushTarget.length;
        }
        resp = {
          content: finalContent || null,
          reasoningContent: accThought || undefined,
          toolCalls: parsedCalls,
        };
        yield { type: 'call_status', step, ok: true };
        if (callUsage) {
          const endedAt = Date.now();
          yield {
            type: 'usage',
            step,
            usage: callUsage,
            elapsedMs: endedAt - callStartedAt,
            ttftMs: firstTokenAt === null ? null : firstTokenAt - callStartedAt,
            decodeMs: firstTokenAt === null ? null : endedAt - firstTokenAt,
          };
        }
      } catch (e: any) {
        yield { type: 'call_status', step, ok: false, message: e.message };
        yield { type: 'error', message: `调用模型失败：${e.message}` };
        return;
      }

      // 没有工具调用 → 视作最终答复（增量已通过 reply_chunk 推送）
      if (!resp.toolCalls || resp.toolCalls.length === 0) {
        const finalReply = resp.content ?? resp.reasoningContent ?? '(模型未返回内容)';
        if (!gotReplyChunk) {
          yield { type: 'reply_chunk', content: finalReply };
        }
        yield { type: 'done', reply: finalReply };
        return;
      }

      messages.push({
        role: 'assistant',
        content: resp.content,
        tool_calls: resp.toolCalls.map((tc: ToolCall) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.function.name, arguments: tc.function.arguments },
        })),
      });

      for (const tc of resp.toolCalls) {
        const fn = toolMap[tc.function.name];
        const args = safeParseArgs(tc.function.arguments);
        yield { type: 'action', id: tc.id, step, tool: tc.function.name, args };
        let result: unknown;
        let ok = true;
        try {
          result = fn ? await fn(args) : { error: `未知工具: ${tc.function.name}` };
        } catch (e: any) {
          result = { error: e.message };
          ok = false;
        }
        yield { type: 'result', id: tc.id, step, tool: tc.function.name, ok, result };
        messages.push({
          role: 'tool',
          content: safeStringify(result),
          tool_call_id: tc.id,
        });
      }
    }

    // 达到步数上限：强制让模型总结（流式）
    yield { type: 'call', step: this.cfg.maxSteps, model: this.currentModelName() };
    let finalText = '';
    const finalStartedAt = Date.now();
    let finalFirstTokenAt: number | null = null;
    let finalUsage: LLMUsage | undefined;
    try {
      for await (const chunk of this.llm.chatStream({
        model: this.currentModelName(),
        messages,
        temperature: this.cfg.temperature,
        maxTokens: this.active?.maxTokens,
        tools: [],
      })) {
        if (chunk.delta.content) {
          if (finalFirstTokenAt === null) finalFirstTokenAt = Date.now();
          finalText += chunk.delta.content;
          yield { type: 'reply_chunk', content: chunk.delta.content };
        }
        if (chunk.finished) finalUsage = chunk.usage;
      }
      yield { type: 'call_status', step: this.cfg.maxSteps, ok: true };
      if (finalUsage) {
        const endedAt = Date.now();
        yield {
          type: 'usage',
          step: this.cfg.maxSteps,
          usage: finalUsage,
          elapsedMs: endedAt - finalStartedAt,
          ttftMs: finalFirstTokenAt === null ? null : finalFirstTokenAt - finalStartedAt,
          decodeMs: finalFirstTokenAt === null ? null : endedAt - finalFirstTokenAt,
        };
      }
    } catch (e: any) {
      yield { type: 'call_status', step: this.cfg.maxSteps, ok: false, message: e.message };
      finalText = '(已达到最大步数，未能总结)';
    }
    yield { type: 'done', reply: finalText };
  }
}

function safeParseArgs(s: string): any {
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
