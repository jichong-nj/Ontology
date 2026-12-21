<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { apps, scenario as scenarioApi } from '@/api';
import type { ApplicationDTO, ScenarioDTO, ScenarioStepDTO } from '@/api';
import { normalizeDefinition } from '../../appBuilder';
import type { AppDefinition, AppWidget, RuntimeContext } from '../../appBuilder';
import WidgetMarkdown from './widgets/WidgetMarkdown.vue';
import WidgetObjectTable from './widgets/WidgetObjectTable.vue';
import WidgetMetric from './widgets/WidgetMetric.vue';
import WidgetAction from './widgets/WidgetAction.vue';
import WidgetFunction from './widgets/WidgetFunction.vue';

const route = useRoute();
const router = useRouter();
const appId = computed(() => String(route.params.id || ''));
const preview = computed(() => route.query.preview === '1');

const app = ref<ApplicationDTO | null>(null);
const def = ref<AppDefinition | null>(null);
const loading = ref(true);
const activePageId = ref('');

const scenarios = ref<ScenarioDTO[]>([]);
const scenarioId = ref('');
const steps = ref<ScenarioStepDTO[]>([]);
const selectedSeq = ref(0);
const refreshKey = ref(0);

const pageList = computed(() => def.value?.pages || []);
const activePage = computed(() => pageList.value.find((p) => p.id === activePageId.value) || pageList.value[0] || null);
const latestSeq = computed(() => steps.value.length ? steps.value[steps.value.length - 1].seq : 0);
const isLatest = computed(() => selectedSeq.value === latestSeq.value);
const scenarioName = computed(() => scenarios.value.find((s) => s.id === scenarioId.value)?.name || '');

const widgetComponents: Record<string, any> = {
  markdown: WidgetMarkdown,
  'object-table': WidgetObjectTable,
  metric: WidgetMetric,
  action: WidgetAction,
  function: WidgetFunction,
};

const widgetContext = computed<RuntimeContext>(() => ({
  scenarioEnabled: !!def.value?.scenarioEnabled,
  scenarioId: scenarioId.value,
  asOfStep: selectedSeq.value,
  isLatest: isLatest.value,
  refreshKey: refreshKey.value,
}));

function selectPage(id: string) { activePageId.value = id; }

async function loadScenarios(preferId?: string) {
  scenarios.value = await scenarioApi.list();
  const wanted = preferId || scenarioId.value;
  if (wanted && scenarios.value.some((s) => s.id === wanted)) scenarioId.value = wanted;
  else if (scenarios.value.length) scenarioId.value = scenarios.value[0].id;
  else scenarioId.value = '';
  await loadSteps(true);
}

async function loadSteps(preferLatest = true) {
  if (!scenarioId.value) {
    steps.value = [];
    selectedSeq.value = 0;
    return;
  }
  steps.value = await scenarioApi.steps(scenarioId.value);
  if (preferLatest) selectedSeq.value = steps.value.length ? steps.value[steps.value.length - 1].seq : 0;
  else if ((steps.value[steps.value.length - 1]?.seq ?? 0) < selectedSeq.value) selectedSeq.value = latestSeq.value;
}

async function load() {
  loading.value = true;
  try {
    const a = await apps.get(appId.value);
    app.value = a;
    const useDefinition = preview.value ? a.definition : (a.publishedDefinition || a.definition);
    def.value = normalizeDefinition(useDefinition);
    activePageId.value = def.value.pages[0]?.id || '';
    if (def.value.scenarioEnabled) await loadScenarios();
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '加载失败');
  } finally {
    loading.value = false;
  }
}

async function selectScenario(id: string) {
  scenarioId.value = id;
  await loadSteps(true);
  refreshKey.value++;
}

function selectStep(seq: number) {
  selectedSeq.value = seq;
}

async function createScenario() {
  let name = '';
  try {
    const res: any = await ElMessageBox.prompt('Scenario 名称', '新建 Scenario', {
      inputValue: `场景 ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      confirmButtonText: '创建', cancelButtonText: '取消',
    });
    name = String(res.value || '').trim();
  } catch { return; }
  if (!name) return;
  try {
    const s = await scenarioApi.create({ name });
    ElMessage.success('Scenario 已创建，可开始修改与推演');
    await loadScenarios(s.id);
    refreshKey.value++;
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '创建失败');
  }
}

async function onWidgetChanged() {
  if (def.value?.scenarioEnabled && scenarioId.value) {
    await loadSteps(true);
  }
  refreshKey.value++;
}

onMounted(load);
</script>

<template>
  <div class="runtime-page" v-loading="loading">
    <div class="runtime-head">
      <div class="head-left">
        <el-button link @click="router.push('/apps')">← Apps</el-button>
        <h2>{{ app?.name || '应用' }}</h2>
        <p class="sub">{{ app?.description }}</p>
      </div>
      <div class="head-actions">
        <el-button @click="router.push(`/apps/${encodeURIComponent(appId)}/builder`)">编辑应用</el-button>
        <el-button @click="load">刷新</el-button>
      </div>
    </div>

    <el-alert
      v-if="preview"
      type="info"
      :closable="false"
      show-icon
      class="draft-tip"
      title="预览草稿定义"
    />
    <el-alert
      v-else-if="app && (app.status !== 'published' || !app.publishedDefinition)"
      type="info"
      :closable="false"
      show-icon
      class="draft-tip"
      title="当前显示草稿（应用尚未发布）"
    />
    <el-alert
      v-else-if="app?.hasUnpublishedChanges"
      type="warning"
      :closable="false"
      show-icon
      class="draft-tip"
      title="应用存在未发布修改：当前运行使用上次发布快照。请回到 Builder 点击「发布」，或使用「预览」查看草稿。"
    />

    <div v-if="def?.scenarioEnabled" class="scenario-bar">
      <div class="scenario-controls">
        <span class="bar-label">Scenario</span>
        <el-select :model-value="scenarioId" placeholder="选择 Scenario（未选择时显示基线）" style="width: 240px" size="small" @change="selectScenario">
          <el-option v-for="s in scenarios" :key="s.id" :label="s.name" :value="s.id" />
        </el-select>
        <el-button size="small" type="primary" @click="createScenario">新建 Scenario</el-button>

        <span class="bar-label">Step</span>
        <el-select :model-value="selectedSeq" style="width: 260px" size="small" @change="selectStep">
          <el-option :value="0" label="基线（主 Ontology）" />
          <el-option v-for="s in steps" :key="s.id" :value="s.seq" :label="`${s.seq}. ${s.label || s.actionApiName || 'Step'}`" />
        </el-select>
        <el-tag v-if="scenarioId" :type="isLatest ? 'success' : 'warning'" size="small">
          {{ isLatest ? '最新状态' : '历史 Step · 只读' }}
        </el-tag>
        <el-tag v-else type="info" size="small">只读基线</el-tag>
      </div>
      <div v-if="scenarioId" class="scenario-meta">
        当前场景：{{ scenarioName }} · 所有写操作只进入 Scenario，不修改主 Ontology
      </div>
    </div>

    <el-empty v-if="!loading && !pageList.length" description="应用还没有页面，请去 Builder 添加页面和组件" />

    <template v-else>
      <div class="page-tabs">
        <el-button
          v-for="p in pageList"
          :key="p.id"
          :type="p.id === activePageId ? 'primary' : 'default'"
          size="small"
          @click="selectPage(p.id)"
        >{{ p.name }}</el-button>
      </div>

      <div v-if="activePage" class="widget-grid">
        <el-empty v-if="!activePage.widgets?.length" class="empty-wide" description="这个页面还没有组件" />
        <div
          v-for="w in (activePage.widgets || [])"
          :key="w.id"
          :class="['widget-cell', w.width === 'half' ? 'half' : 'full']"
        >
          <el-card shadow="never" class="widget-card">
            <template v-if="w.title" #header>
              <div class="widget-header">{{ w.title }}</div>
            </template>
            <component
              v-if="widgetComponents[w.type]"
              :is="widgetComponents[w.type]"
              :widget="w"
              :context="widgetContext"
              @changed="onWidgetChanged"
            />
            <el-alert v-else type="warning" :closable="false" :title="`未知组件类型：${w.type}`" />
          </el-card>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.runtime-page { padding: 14px 22px 40px; }
.runtime-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 10px; }
.runtime-head h2 { margin: 4px 0 4px; }
.sub { color: #606266; margin: 0; line-height: 1.5; }
.head-actions { display: flex; gap: 8px; }
.draft-tip { margin-bottom: 10px; }
.scenario-bar { border: 1px solid #ebeef5; border-radius: 6px; padding: 10px 12px; background: #fafcff; margin-bottom: 12px; }
.scenario-controls { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.bar-label { color: #606266; font-size: 12px; }
.scenario-meta { color: #909399; font-size: 12px; margin-top: 6px; }
.page-tabs { display: flex; gap: 8px; flex-wrap: wrap; margin: 12px 0; }
.widget-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; align-items: start; }
.widget-cell.full { grid-column: 1 / -1; }
.widget-cell.half { grid-column: span 1; }
.widget-card { min-width: 0; }
.widget-header { font-weight: 600; }
.empty-wide { grid-column: 1 / -1; }
@media (max-width: 900px) {
  .widget-grid { grid-template-columns: 1fr; }
  .widget-cell.half { grid-column: auto; }
}
</style>
