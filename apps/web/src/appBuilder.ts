// S4 application definition types + small runtime data helpers.
// The builder stores a JSON document; widgets only call existing Ontology,
// Action, Function and Scenario APIs at runtime.

export type WidgetType = 'markdown' | 'object-table' | 'metric' | 'action' | 'function';

export interface AppWidget {
  id: string;
  type: WidgetType | string;
  title?: string;
  width?: 'full' | 'half';
  config: Record<string, any>;
}

export interface AppPage {
  id: string;
  name: string;
  widgets: AppWidget[];
}

export interface AppDefinition {
  version: number;
  scenarioEnabled?: boolean;
  pages: AppPage[];
}

export const WIDGET_TYPE_META: Record<string, { label: string; description: string }> = {
  markdown: { label: '文本 / Markdown', description: '展示说明、规则或静态内容' },
  'object-table': { label: '对象列表', description: '按对象类型展示实例表格，可配置列与过滤条件' },
  metric: { label: '指标卡', description: '对对象实例计数或对数值属性求和 / 平均 / 最大最小' },
  action: { label: '动作按钮', description: '触发 Ontology Action；启用 Scenario 时写入场景步骤' },
  function: { label: '函数结果', description: '调用查询函数并展示返回结果；支持 Scenario 上下文' },
};

export function newWidgetId(): string {
  return `w-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function newPageId(): string {
  return `page-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function normalizeDefinition(raw: any): AppDefinition {
  const d = raw && typeof raw === 'object' ? raw : {};
  const pages = Array.isArray(d.pages) ? d.pages : [];
  return {
    version: 1,
    scenarioEnabled: !!d.scenarioEnabled,
    pages: pages.map((p: any, i: number) => ({
      id: String(p.id || `page-${i + 1}`),
      name: String(p.name || `页面 ${i + 1}`),
      widgets: Array.isArray(p.widgets) ? p.widgets.map((w: any) => ({
        id: String(w.id || newWidgetId()),
        type: String(w.type || 'markdown'),
        title: w.title || '',
        width: w.width === 'half' ? 'half' : 'full',
        config: w.config && typeof w.config === 'object' ? w.config : {},
      })) : [],
    })),
  };
}

export function widgetSummary(w: AppWidget): string {
  const c = w.config || {};
  if (w.type === 'markdown') return String(c.content || '').slice(0, 80) || '（空内容）';
  if (w.type === 'object-table') return `对象类型：${c.objectType || '未配置'} · ${c.columns?.length ? `${c.columns.length} 列` : '自动列'}`;
  if (w.type === 'metric') return `${c.objectType || '未配置'} · ${c.aggregation || 'count'}${c.property ? `(${c.property})` : ''}`;
  if (w.type === 'action') return `Action：${c.actionApiName || '未配置'}`;
  if (w.type === 'function') return `函数：${c.functionApiName || '未配置'}`;
  return '';
}

export function applyInstanceFilter(rows: any[], filter: any): any[] {
  if (!Array.isArray(filter) || !filter.length) return rows;
  return rows.filter((row) => {
    const p = row.properties || {};
    return filter.every((f: any) => {
      if (!f || !f.property) return true;
      const v = p[f.property];
      const target = f.value;
      const op = f.operator || 'eq';
      if (op === 'isNull') return target ? v === null || v === undefined || v === '' : !(v === null || v === undefined || v === '');
      if (v === null || v === undefined) return false;
      const vs = String(v);
      const ts = String(target ?? '');
      switch (op) {
        case 'eq': return vs === ts;
        case 'neq': return vs !== ts;
        case 'contains': return vs.includes(ts);
        case 'gt': return Number(vs) > Number(ts);
        case 'gte': return Number(vs) >= Number(ts);
        case 'lt': return Number(vs) < Number(ts);
        case 'lte': return Number(vs) <= Number(ts);
        default: return true;
      }
    });
  });
}

export function computeAggregate(rows: any[], aggregation: string, property?: string): number {
  if (aggregation === 'count') return rows.length;
  const vals = rows
    .map((r) => Number(r.properties?.[property as string]))
    .filter((n) => Number.isFinite(n));
  if (!vals.length) return 0;
  switch (aggregation) {
    case 'sum': return vals.reduce((a, b) => a + b, 0);
    case 'avg': return vals.reduce((a, b) => a + b, 0) / vals.length;
    case 'min': return Math.min(...vals);
    case 'max': return Math.max(...vals);
    default: return rows.length;
  }
}

export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function parseJsonSafe(text: string): { ok: boolean; value: any; error?: string } {
  const t = (text ?? '').trim();
  if (!t) return { ok: true, value: null };
  try { return { ok: true, value: JSON.parse(t) }; }
  catch (e: any) { return { ok: false, value: null, error: e.message }; }
}

export interface RuntimeContext {
  scenarioEnabled: boolean;
  scenarioId: string;
  asOfStep: number;
  isLatest: boolean;
  refreshKey: number;
}
