<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { apps, s2, s2actions, s2functions } from '@/api';
import type { ApplicationDTO } from '@/api';
import {
  WIDGET_TYPE_META,
  normalizeDefinition,
  newPageId,
  newWidgetId,
  parseJsonSafe,
  widgetSummary,
} from '../../appBuilder';
import type { AppPage, AppWidget, WidgetType } from '../../appBuilder';

const route = useRoute();
const router = useRouter();
const appId = computed(() => String(route.params.id || ''));

const app = ref<ApplicationDTO | null>(null);
const loading = ref(false);
const saving = ref(false);

const name = ref('');
const description = ref('');
const scenarioEnabled = ref(false);
const pages = ref<AppPage[]>([]);
const activePageId = ref('');
const activePage = computed<AppPage | null>(() => pages.value.find((p) => p.id === activePageId.value) || pages.value[0] || null);

const objectTypes = ref<any[]>([]);
const actions = ref<any[]>([]);
const functions = ref<any[]>([]);
const objectProperties = ref<any[]>([]);

const widgetDialog = ref(false);
const editingWidgetId = ref<string | null>(null);
const widgetForm = ref<any>({
  id: '', type: 'markdown' as WidgetType, title: '', width: 'full', config: {},
});
const filterText = ref('[]');
const argsText = ref('{}');

const widgetTypeMeta = WIDGET_TYPE_META;

function pageWidgetCount(p: AppPage) { return p.widgets?.length ?? 0; }

async function load() {
  loading.value = true;
  try {
    const [a, ots, acts, fns] = await Promise.all([
      apps.get(appId.value),
      s2.listObjectTypes(),
      s2actions.list(),
      s2functions.list(),
    ]);
    app.value = a;
    objectTypes.value = ots;
    actions.value = acts;
    functions.value = fns;
    name.value = a.name;
    description.value = a.description || '';
    const def = normalizeDefinition(a.definition);
    scenarioEnabled.value = !!def.scenarioEnabled;
    pages.value = def.pages.length ? def.pages : [{ id: newPageId(), name: '页面 1', widgets: [] }];
    activePageId.value = pages.value[0].id;
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '加载应用失败');
  } finally {
    loading.value = false;
  }
}

function definition() {
  return {
    version: 1,
    scenarioEnabled: scenarioEnabled.value,
    pages: pages.value,
  };
}

async function persist(silent = false) {
  if (!app.value) return;
  saving.value = true;
  try {
    const updated = await apps.update(appId.value, {
      name: name.value.trim() || app.value.name,
      description: description.value,
      definition: definition(),
    });
    app.value = updated;
    if (!silent) ElMessage.success('已保存');
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '保存失败');
    throw e;
  } finally { saving.value = false; }
}

async function publish() {
  try {
    await persist(true);
    const updated = await apps.publish(appId.value);
    app.value = updated;
    ElMessage.success('已发布。运行地址使用的是当前发布快照。');
  } catch (e: any) {
    if (!e?.response) ElMessage.error(e?.message || '发布失败');
  }
}

async function preview() {
  try {
    await persist(true);
    window.open(`/apps/${encodeURIComponent(appId.value)}/run?preview=1`, '_blank');
  } catch { /* persist already showed error */ }
}

async function addPage() {
  let value = '';
  try {
    const res: any = await ElMessageBox.prompt('页面名称', '新增页面', { inputValue: `页面 ${pages.value.length + 1}`, confirmButtonText: '添加', cancelButtonText: '取消' });
    value = String(res.value || '').trim();
  } catch { return; }
  if (!value) return;
  const p: AppPage = { id: newPageId(), name: value, widgets: [] };
  pages.value.push(p);
  activePageId.value = p.id;
  await persist(true);
}

async function renamePage(p: AppPage) {
  let value = '';
  try {
    const res: any = await ElMessageBox.prompt('页面名称', '重命名页面', { inputValue: p.name, confirmButtonText: '保存', cancelButtonText: '取消' });
    value = String(res.value || '').trim();
  } catch { return; }
  if (!value) return;
  p.name = value;
  await persist(true);
}

async function removePage(p: AppPage) {
  if (pages.value.length <= 1) return ElMessage.warning('至少保留一个页面');
  try {
    await ElMessageBox.confirm(`删除页面「${p.name}」及其所有组件？`, '删除页面', { type: 'warning' });
  } catch { return; }
  pages.value = pages.value.filter((x) => x.id !== p.id);
  if (activePageId.value === p.id) activePageId.value = pages.value[0]?.id || '';
  await persist(true);
}

function selectPage(p: AppPage) { activePageId.value = p.id; }

// ---------- Widget editing ----------
const selectedAction = computed(() => actions.value.find((a) => a.apiName === widgetForm.value.config?.actionApiName));
const selectedFunction = computed(() => functions.value.find((f) => f.apiName === widgetForm.value.config?.functionApiName));

async function loadObjectProperties(objectType: string, preselect = false) {
  objectProperties.value = [];
  if (!objectType) return;
  try {
    const ot = await s2.getObjectType(objectType);
    objectProperties.value = ot?.properties || [];
    if (preselect && widgetForm.value.type === 'object-table' && !(widgetForm.value.config.columns?.length)) {
      widgetForm.value.config.columns = objectProperties.value.slice(0, 6).map((p: any) => p.apiName);
    }
  } catch { objectProperties.value = []; }
}

function resetConfigByType() {
  const type = widgetForm.value.type;
  if (type === 'markdown') widgetForm.value.config = { content: '' };
  else if (type === 'object-table') widgetForm.value.config = { objectType: '', columns: [], filter: [], pageSize: 100 };
  else if (type === 'metric') widgetForm.value.config = { objectType: '', aggregation: 'count', property: '', filter: [] };
  else if (type === 'action') widgetForm.value.config = { actionApiName: '', args: {} };
  else if (type === 'function') widgetForm.value.config = { functionApiName: '', args: {} };
  filterText.value = '[]';
  argsText.value = '{}';
  objectProperties.value = [];
}

function openAddWidget() {
  editingWidgetId.value = null;
  widgetForm.value = { id: '', type: 'markdown', title: '', width: 'full', config: { content: '' } };
  filterText.value = '[]';
  argsText.value = '{}';
  objectProperties.value = [];
  widgetDialog.value = true;
}

async function openEditWidget(w: AppWidget) {
  editingWidgetId.value = w.id;
  widgetForm.value = JSON.parse(JSON.stringify(w));
  widgetForm.value.config = widgetForm.value.config || {};
  widgetForm.value.width = widgetForm.value.width || 'full';
  filterText.value = JSON.stringify(widgetForm.value.config.filter ?? [], null, 2);
  argsText.value = JSON.stringify(widgetForm.value.config.args ?? {}, null, 2);
  objectProperties.value = [];
  if (widgetForm.value.config.objectType) await loadObjectProperties(widgetForm.value.config.objectType);
  widgetDialog.value = true;
}

async function onTypeChange() {
  resetConfigByType();
  if (widgetForm.value.type === 'object-table') {
    // keep nothing; user picks object type
  }
}

async function onObjectTypeChange() {
  const type = widgetForm.value.type;
  widgetForm.value.config.columns = [];
  widgetForm.value.config.property = '';
  await loadObjectProperties(widgetForm.value.config.objectType, type === 'object-table');
}

async function saveWidget() {
  const form = widgetForm.value;
  const type = form.type as WidgetType;
  const cfg: Record<string, any> = {};
  if (type === 'markdown') {
    cfg.content = form.config.content || '';
  } else if (type === 'object-table') {
    if (!form.config.objectType) return ElMessage.warning('请选择对象类型');
    const parsed = parseJsonSafe(filterText.value);
    if (!parsed.ok) return ElMessage.error(`过滤条件 JSON 无效：${parsed.error}`);
    if (parsed.value !== null && !Array.isArray(parsed.value)) return ElMessage.warning('过滤条件必须是 JSON 数组，例如 [{"property":"status","operator":"eq","value":"open"}]');
    cfg.objectType = form.config.objectType;
    cfg.columns = form.config.columns || [];
    cfg.filter = parsed.value || [];
    cfg.pageSize = Number(form.config.pageSize) || 100;
  } else if (type === 'metric') {
    if (!form.config.objectType) return ElMessage.warning('请选择对象类型');
    if (form.config.aggregation !== 'count' && !form.config.property) return ElMessage.warning('请选择数值属性');
    const parsed = parseJsonSafe(filterText.value);
    if (!parsed.ok) return ElMessage.error(`过滤条件 JSON 无效：${parsed.error}`);
    if (parsed.value !== null && !Array.isArray(parsed.value)) return ElMessage.warning('过滤条件必须是 JSON 数组');
    cfg.objectType = form.config.objectType;
    cfg.aggregation = form.config.aggregation || 'count';
    cfg.property = form.config.property || '';
    cfg.filter = parsed.value || [];
  } else if (type === 'action') {
    if (!form.config.actionApiName) return ElMessage.warning('请选择 Action');
    const parsed = parseJsonSafe(argsText.value);
    if (!parsed.ok) return ElMessage.error(`参数 JSON 无效：${parsed.error}`);
    if (parsed.value !== null && (typeof parsed.value !== 'object' || Array.isArray(parsed.value))) return ElMessage.warning('参数必须是 JSON 对象');
    cfg.actionApiName = form.config.actionApiName;
    cfg.args = parsed.value || {};
  } else if (type === 'function') {
    if (!form.config.functionApiName) return ElMessage.warning('请选择函数');
    const parsed = parseJsonSafe(argsText.value);
    if (!parsed.ok) return ElMessage.error(`参数 JSON 无效：${parsed.error}`);
    if (parsed.value !== null && (typeof parsed.value !== 'object' || Array.isArray(parsed.value))) return ElMessage.warning('参数必须是 JSON 对象');
    cfg.functionApiName = form.config.functionApiName;
    cfg.args = parsed.value || {};
  }
  const widget: AppWidget = {
    id: editingWidgetId.value || newWidgetId(),
    type,
    title: form.title || widgetTypeMeta[type]?.label || type,
    width: form.width === 'half' ? 'half' : 'full',
    config: cfg,
  };
  if (!activePage.value) return ElMessage.warning('请先新建页面');
  if (editingWidgetId.value) {
    const idx = activePage.value.widgets.findIndex((w) => w.id === editingWidgetId.value);
    if (idx >= 0) activePage.value.widgets[idx] = widget;
  } else {
    activePage.value.widgets.push(widget);
  }
  widgetDialog.value = false;
  await persist(true);
}

async function removeWidget(w: AppWidget) {
  if (!activePage.value) return;
  try {
    await ElMessageBox.confirm(`删除组件「${w.title || w.type}」？`, '删除组件', { type: 'warning' });
  } catch { return; }
  activePage.value.widgets = activePage.value.widgets.filter((x) => x.id !== w.id);
  await persist(true);
}

async function moveWidget(idx: number, dir: -1 | 1) {
  if (!activePage.value) return;
  const target = idx + dir;
  if (target < 0 || target >= activePage.value.widgets.length) return;
  const arr = activePage.value.widgets;
  [arr[idx], arr[target]] = [arr[target], arr[idx]];
  await persist(true);
}

function fmt(v?: string) {
  return v ? new Date(v).toLocaleString('zh-CN', { hour12: false }) : '—';
}

onMounted(load);
</script>

<template>
  <div class="builder-page" v-loading="loading">
    <div class="builder-head">
      <div class="head-left">
        <el-button link @click="router.push('/apps')">← 返回 Apps</el-button>
        <div class="title-row">
          <el-input v-model="name" class="app-name-input" placeholder="应用名称" />
          <el-tag :type="app?.status === 'published' ? (app?.hasUnpublishedChanges ? 'warning' : 'success') : 'info'">{{ app?.status === 'published' ? (app?.hasUnpublishedChanges ? '已发布 · 有未发布修改' : '已发布') : '草稿' }}</el-tag>
        </div>
        <el-input v-model="description" class="app-desc-input" placeholder="应用描述（可选）" />
      </div>
      <div class="head-actions">
        <el-checkbox v-model="scenarioEnabled">启用 Scenario 推演</el-checkbox>
        <el-button :loading="saving" @click="persist(false)">保存草稿</el-button>
        <el-button @click="preview">预览</el-button>
        <el-button type="primary" :loading="saving" @click="publish">发布</el-button>
      </div>
    </div>

    <el-alert
      v-if="app?.status === 'published' && app?.hasUnpublishedChanges"
      type="warning"
      :closable="false"
      show-icon
      class="publish-tip"
      title="草稿有未发布修改：运行页仍显示上次发布快照，预览才显示当前草稿。要更新运行页，请点击「发布」。"
    />
    <el-alert
      v-if="scenarioEnabled"
      type="warning"
      :closable="false"
      show-icon
      class="scenario-tip"
      title="启用 Scenario 后：运行时对象列表/指标/函数读取当前场景状态；动作按钮会创建 Scenario Step，不直接写主 Ontology。"
    />

    <div class="builder-body">
      <aside class="pages-panel">
        <div class="panel-head">
          <span>页面</span>
          <el-button size="small" type="primary" @click="addPage">+ 页面</el-button>
        </div>
        <div class="page-list">
          <div
            v-for="p in pages"
            :key="p.id"
            :class="['page-item', { active: p.id === activePageId }]"
            @click="selectPage(p)"
          >
            <div class="page-name">{{ p.name }}</div>
            <div class="page-meta">{{ pageWidgetCount(p) }} 个组件</div>
            <div class="page-ops">
              <el-button link size="small" @click.stop="renamePage(p)">重命名</el-button>
              <el-button link size="small" type="danger" @click.stop="removePage(p)">删除</el-button>
            </div>
          </div>
        </div>
        <div class="panel-hint">App Definition：{{ pages.length }} 个页面<br />{{ pages.reduce((n, p) => n + pageWidgetCount(p), 0) }} 个组件</div>
      </aside>

      <main class="widget-panel">
        <div class="widget-panel-head">
          <div>
            <h3>{{ activePage?.name || '页面' }}</h3>
            <span class="muted">在右侧添加组件；组件顺序即运行时从上到下的顺序。</span>
          </div>
          <el-button type="primary" @click="openAddWidget">+ 添加组件</el-button>
        </div>

        <el-empty v-if="!activePage?.widgets?.length" description="这个页面还没有组件">
          <el-button type="primary" @click="openAddWidget">添加第一个组件</el-button>
        </el-empty>

        <div v-else class="widget-list">
          <el-card v-for="(w, idx) in activePage.widgets" :key="w.id" class="widget-card" shadow="never">
            <div class="widget-head">
              <div class="widget-title">
                <el-tag size="small">{{ widgetTypeMeta[w.type]?.label || w.type }}</el-tag>
                <span class="widget-name">{{ w.title || widgetTypeMeta[w.type]?.label || w.type }}</span>
                <span class="muted small">{{ w.width === 'half' ? '半宽' : '整行' }}</span>
              </div>
              <div class="widget-ops">
                <el-button link size="small" :disabled="idx === 0" @click="moveWidget(idx, -1)">上移</el-button>
                <el-button link size="small" :disabled="idx === activePage!.widgets.length - 1" @click="moveWidget(idx, 1)">下移</el-button>
                <el-button link size="small" type="primary" @click="openEditWidget(w)">编辑</el-button>
                <el-button link size="small" type="danger" @click="removeWidget(w)">删除</el-button>
              </div>
            </div>
            <div class="widget-summary">{{ widgetSummary(w) }}</div>
            <div class="widget-config">
              <span v-for="(v, k) in w.config" :key="k" class="config-chip">
                <b>{{ k }}</b>={{ typeof v === 'object' ? JSON.stringify(v) : String(v) }}
              </span>
            </div>
          </el-card>
        </div>
      </main>
    </div>

    <el-dialog v-model="widgetDialog" :title="editingWidgetId ? '编辑组件' : '添加组件'" width="620px">
      <el-form label-width="110px">
        <el-form-item label="组件类型">
          <el-select v-model="widgetForm.type" style="width: 100%" :disabled="!!editingWidgetId" @change="onTypeChange">
            <el-option v-for="(meta, type) in widgetTypeMeta" :key="type" :label="meta.label" :value="type">
              <div>{{ meta.label }}</div>
              <div class="option-desc">{{ meta.description }}</div>
            </el-option>
          </el-select>
          <div class="form-hint">{{ widgetTypeMeta[widgetForm.type]?.description }}</div>
        </el-form-item>
        <el-form-item label="组件标题">
          <el-input v-model="widgetForm.title" :placeholder="widgetTypeMeta[widgetForm.type]?.label" />
        </el-form-item>
        <el-form-item label="宽度">
          <el-radio-group v-model="widgetForm.width">
            <el-radio value="full">整行</el-radio>
            <el-radio value="half">半宽</el-radio>
          </el-radio-group>
        </el-form-item>

        <template v-if="widgetForm.type === 'markdown'">
          <el-form-item label="内容">
            <el-input v-model="widgetForm.config.content" type="textarea" :rows="10" placeholder="支持 Markdown，例如 # 标题、列表、表格..." />
          </el-form-item>
        </template>

        <template v-else-if="widgetForm.type === 'object-table'">
          <el-form-item label="对象类型">
            <el-select v-model="widgetForm.config.objectType" filterable style="width: 100%" placeholder="选择对象类型" @change="onObjectTypeChange">
              <el-option v-for="ot in objectTypes" :key="ot.apiName" :label="`${ot.displayName || ot.apiName}（${ot.apiName}）`" :value="ot.apiName" />
            </el-select>
          </el-form-item>
          <el-form-item label="显示列">
            <el-select v-model="widgetForm.config.columns" multiple filterable collapse-tags style="width: 100%" placeholder="留空则显示全部属性">
              <el-option v-for="p in objectProperties" :key="p.apiName" :label="`${p.displayName || p.apiName}（${p.apiName}）`" :value="p.apiName" />
            </el-select>
            <div class="form-hint">可多选；不选则运行时自动显示所有属性。</div>
          </el-form-item>
          <el-form-item label="过滤条件">
            <el-input v-model="filterText" type="textarea" :rows="4" placeholder='JSON 数组，如 [{"property":"status","operator":"eq","value":"open"}]；留空 []' />
            <div class="form-hint">支持 eq / neq / contains / gt / gte / lt / lte / isNull；多个条件 AND。</div>
          </el-form-item>
          <el-form-item label="每页条数">
            <el-input-number v-model="widgetForm.config.pageSize" :min="10" :max="1000" />
          </el-form-item>
        </template>

        <template v-else-if="widgetForm.type === 'metric'">
          <el-form-item label="对象类型">
            <el-select v-model="widgetForm.config.objectType" filterable style="width: 100%" placeholder="选择对象类型" @change="onObjectTypeChange">
              <el-option v-for="ot in objectTypes" :key="ot.apiName" :label="`${ot.displayName || ot.apiName}（${ot.apiName}）`" :value="ot.apiName" />
            </el-select>
          </el-form-item>
          <el-form-item label="聚合方式">
            <el-select v-model="widgetForm.config.aggregation" style="width: 100%">
              <el-option label="计数 count" value="count" />
              <el-option label="求和 sum" value="sum" />
              <el-option label="平均 avg" value="avg" />
              <el-option label="最小 min" value="min" />
              <el-option label="最大 max" value="max" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="widgetForm.config.aggregation !== 'count'" label="数值属性">
            <el-select v-model="widgetForm.config.property" filterable style="width: 100%">
              <el-option v-for="p in objectProperties" :key="p.apiName" :label="`${p.displayName || p.apiName}（${p.apiName}）`" :value="p.apiName" />
            </el-select>
          </el-form-item>
          <el-form-item label="过滤条件">
            <el-input v-model="filterText" type="textarea" :rows="4" placeholder='JSON 数组，留空 []' />
          </el-form-item>
        </template>

        <template v-else-if="widgetForm.type === 'action'">
          <el-form-item label="Action">
            <el-select v-model="widgetForm.config.actionApiName" filterable style="width: 100%" placeholder="选择 Action">
              <el-option v-for="a in actions" :key="a.apiName" :label="`${a.displayName || a.apiName}（${a.apiName}）`" :value="a.apiName" />
            </el-select>
            <div v-if="selectedAction" class="form-hint">
              参数：{{ (selectedAction.parameters || []).map((p: any) => `${p.name}${p.required ? '*' : ''}`).join('、') || '无' }}
            </div>
          </el-form-item>
          <el-form-item label="参数 JSON">
            <el-input v-model="argsText" type="textarea" :rows="6" placeholder='{"fixtureRid":"...","homeScore":1,"awayScore":0}' />
          </el-form-item>
          <div v-if="scenarioEnabled" class="form-hint">应用启用了 Scenario：运行时点击按钮会生成一个 Scenario Step，而不是直接执行主 Ontology Action。</div>
        </template>

        <template v-else-if="widgetForm.type === 'function'">
          <el-form-item label="查询函数">
            <el-select v-model="widgetForm.config.functionApiName" filterable style="width: 100%" placeholder="选择函数">
              <el-option v-for="f in functions" :key="f.apiName" :label="`${f.displayName || f.apiName}（${f.apiName}${f.kind ? ' / ' + f.kind : ''}）`" :value="f.apiName" />
            </el-select>
            <div v-if="selectedFunction" class="form-hint">{{ selectedFunction.description || '' }}</div>
          </el-form-item>
          <el-form-item label="参数 JSON">
            <el-input v-model="argsText" type="textarea" :rows="6" placeholder='{"seed":2026}' />
          </el-form-item>
          <div v-if="scenarioEnabled" class="form-hint">应用启用了 Scenario：函数调用会带当前 Scenario 与所选 Step 上下文。</div>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="widgetDialog = false">取消</el-button>
        <el-button type="primary" @click="saveWidget">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.builder-page { padding: 14px 20px 40px; }
.builder-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding-bottom: 12px; border-bottom: 1px solid #ebeef5; }
.head-left { flex: 1; min-width: 0; }
.title-row { display: flex; gap: 8px; align-items: center; margin: 6px 0; }
.app-name-input { max-width: 420px; font-weight: 700; }
.app-name-input :deep(.el-input__inner) { font-size: 18px; font-weight: 700; }
.app-desc-input { max-width: 620px; }
.head-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.scenario-tip, .publish-tip { margin: 10px 0; }
.builder-body { display: flex; gap: 14px; align-items: flex-start; margin-top: 14px; }
.pages-panel { width: 220px; flex: 0 0 220px; border: 1px solid #ebeef5; border-radius: 6px; padding: 10px; background: #fff; }
.panel-head { display: flex; justify-content: space-between; align-items: center; font-weight: 600; margin-bottom: 8px; }
.page-item { padding: 8px; border-radius: 4px; cursor: pointer; margin-bottom: 4px; border: 1px solid transparent; }
.page-item:hover { background: #f5f7fa; }
.page-item.active { background: #ecf5ff; border-color: #c6e2ff; }
.page-name { font-weight: 600; }
.page-meta { color: #909399; font-size: 12px; margin: 2px 0; }
.page-ops { display: flex; gap: 2px; }
.panel-hint { color: #909399; font-size: 12px; line-height: 1.6; margin-top: 12px; }
.widget-panel { flex: 1; min-width: 0; }
.widget-panel-head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 10px; }
.widget-panel-head h3 { margin: 0 0 4px; }
.muted { color: #909399; }
.small { font-size: 12px; }
.widget-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.widget-card { min-width: 0; }
.widget-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
.widget-title { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; min-width: 0; }
.widget-name { font-weight: 600; }
.widget-ops { display: flex; gap: 2px; flex-wrap: wrap; justify-content: flex-end; }
.widget-summary { color: #606266; margin: 8px 0; font-size: 13px; line-height: 1.5; }
.widget-config { display: flex; gap: 6px; flex-wrap: wrap; max-height: 72px; overflow: hidden; }
.config-chip { background: #f5f7fa; color: #606266; border-radius: 3px; padding: 2px 6px; font-size: 11px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.form-hint { color: #909399; font-size: 12px; line-height: 1.5; margin-top: 4px; }
.option-desc { color: #909399; font-size: 12px; }
</style>
