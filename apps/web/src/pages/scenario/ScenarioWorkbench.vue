<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { scenario as scenarioApi } from '@/api';
import type { ScenarioDTO, ScenarioStepDTO } from '@/api';

const scenarios = ref<ScenarioDTO[]>([]);
const activeScenarioId = ref('');
const activeScenario = computed(() => scenarios.value.find((s) => s.id === activeScenarioId.value) || null);

const steps = ref<ScenarioStepDTO[]>([]);
const selectedSeq = ref(0);
const latestSeq = computed(() => steps.value.length ? steps.value[steps.value.length - 1].seq : 0);
const selectedStep = computed(() => steps.value.find((s) => s.seq === selectedSeq.value) || null);
const isLatest = computed(() => selectedSeq.value === latestSeq.value);

const fixtures = ref<any[]>([]);
const countries = ref<any[]>([]);
const standings = ref<any | null>(null);
const stepDiff = ref<any | null>(null);
const selectedFixtureRid = ref('');
const editHome = ref<number | undefined>(undefined);
const editAway = ref<number | undefined>(undefined);
const seed = ref(2026);

const groupFilter = ref('all');
const standingGroupFilter = ref('all');
const tab = ref('groups');
const loading = ref(false);
const working = ref(false);
const createDialog = ref(false);
const createForm = ref({ name: '世界杯 2026 预测', description: '自动预测剩余赛程并用 Step 查看每一步排名变化' });

const countryMap = computed(() => {
  const m = new Map<string, any>();
  for (const c of countries.value) {
    const p = c.properties || {};
    if (p.teamId) m.set(String(p.teamId), p);
  }
  return m;
});

function teamName(id?: string) {
  if (!id) return '—';
  const c = countryMap.value.get(String(id));
  return c?.name || String(id);
}

const groupOptions = computed(() => {
  const set = new Set<string>();
  for (const f of fixtures.value) {
    const g = f.properties?.groupName;
    if (g) set.add(String(g));
  }
  return Array.from(set).sort();
});

const displayFixtures = computed(() => {
  const list = fixtures.value.filter((f) => groupFilter.value === 'all' || String(f.properties?.groupName) === groupFilter.value);
  return list.slice().sort((a, b) => {
    const ga = String(a.properties?.groupName || ''); const gb = String(b.properties?.groupName || '');
    if (ga !== gb) return ga.localeCompare(gb);
    return String(a.properties?.fixtureId || a.objectRid).localeCompare(String(b.properties?.fixtureId || b.objectRid));
  });
});

const selectedFixture = computed(() => fixtures.value.find((f) => f.objectRid === selectedFixtureRid.value) || null);

const noUnplayed = computed(() => Number(standings.value?.summary?.unplayed || 0) === 0);

function fmtTime(v?: string | null) {
  if (!v) return '—';
  return new Date(v).toLocaleString('zh-CN', { hour12: false });
}

function fixtureRowClass({ row }: any) {
  return row.objectRid === selectedFixtureRid.value ? 'selected-fixture-row' : '';
}

function selectFixture(row: any) {
  selectedFixtureRid.value = row.objectRid;
  const p = row.properties || {};
  editHome.value = p.homeScore === null || p.homeScore === undefined ? 0 : Number(p.homeScore);
  editAway.value = p.awayScore === null || p.awayScore === undefined ? 0 : Number(p.awayScore);
}

async function loadScenarios(preferId?: string) {
  scenarios.value = await scenarioApi.list();
  const wanted = preferId || activeScenarioId.value;
  if (wanted && scenarios.value.some((s) => s.id === wanted)) {
    activeScenarioId.value = wanted;
  } else if (scenarios.value.length) {
    activeScenarioId.value = scenarios.value[0].id;
  } else {
    activeScenarioId.value = '';
  }
}

async function reloadScenario(preferLatest = true) {
  const id = activeScenarioId.value;
  if (!id) {
    steps.value = []; fixtures.value = []; countries.value = []; standings.value = null; stepDiff.value = null;
    return;
  }
  loading.value = true;
  try {
    const [st, fx, ct] = await Promise.all([
      scenarioApi.steps(id),
      scenarioApi.instances(id, 'Fixture', selectedSeq.value),
      scenarioApi.instances(id, 'WcCountry', selectedSeq.value),
    ]);
    steps.value = st;
    if (preferLatest) selectedSeq.value = st.length ? st[st.length - 1].seq : 0;
    fixtures.value = await scenarioApi.instances(id, 'Fixture', selectedSeq.value);
    countries.value = await scenarioApi.instances(id, 'WcCountry', selectedSeq.value);
    await loadStandings();
    await loadStepDiff();
    if (selectedFixtureRid.value) {
      const f = fixtures.value.find((x) => x.objectRid === selectedFixtureRid.value);
      if (f) selectFixture(f);
    }
  } finally {
    loading.value = false;
  }
}

async function loadStandings() {
  const id = activeScenarioId.value;
  if (!id) { standings.value = null; return; }
  const step = steps.value.find((s) => s.seq === selectedSeq.value);
  if (step) {
    try {
      const stored = await scenarioApi.stepMetric(id, step.id);
      if (stored?.value) { standings.value = stored.value; return; }
    } catch { /* fall back to live evaluation */ }
  }
  try {
    const resp = await scenarioApi.invokeFunction(id, 'computeWorldCupStandings', { asOfStep: selectedSeq.value });
    standings.value = resp?.result ?? null;
  } catch (e: any) {
    standings.value = null;
    ElMessage.error(e?.response?.data?.error || e.message || '排名函数执行失败');
  }
}

async function loadStepDiff() {
  const id = activeScenarioId.value;
  const step = steps.value.find((s) => s.seq === selectedSeq.value);
  stepDiff.value = null;
  if (!id || !step) return;
  try { stepDiff.value = await scenarioApi.stepDiff(id, step.id); } catch { /* ignore */ }
}

async function selectScenario(v: string) {
  activeScenarioId.value = v;
  selectedSeq.value = 0;
  selectedFixtureRid.value = '';
  await reloadScenario(true);
}

async function selectStep(seq: number) {
  selectedSeq.value = seq;
  await reloadScenario(false);
}

async function createScenario() {
  if (!createForm.value.name.trim()) return ElMessage.warning('请填写 Scenario 名称');
  working.value = true;
  try {
    const s = await scenarioApi.create({
      name: createForm.value.name.trim(),
      description: createForm.value.description,
      metricFunction: 'computeWorldCupStandings',
    });
    createDialog.value = false;
    await loadScenarios(s.id);
    selectedSeq.value = 0;
    await reloadScenario(true);
    ElMessage.success('Scenario 已创建（基线来自当前主 Ontology）');
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '创建失败');
  } finally { working.value = false; }
}

async function removeScenario() {
  if (!activeScenario.value) return;
  try {
    await ElMessageBox.confirm(`删除 Scenario「${activeScenario.value.name}」？场景内的编辑不会写回主 Ontology。`, '删除 Scenario', { type: 'warning' });
  } catch { return; }
  working.value = true;
  try {
    await scenarioApi.remove(activeScenario.value.id);
    selectedSeq.value = 0;
    selectedFixtureRid.value = '';
    await loadScenarios();
    await reloadScenario(true);
    ElMessage.success('已删除');
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '删除失败');
  } finally { working.value = false; }
}

async function addStep(actionApiName: string, args: any, label: string, triggerKind = 'manual') {
  if (!activeScenario.value) return;
  if (!isLatest.value) return ElMessage.warning('当前正在查看历史步骤，请先分支再操作');
  working.value = true;
  try {
    const resp = await scenarioApi.addStep(activeScenario.value.id, { actionApiName, args, label, triggerKind });
    if (!resp?.ok) throw new Error(resp?.error || 'Step 执行失败');
    ElMessage.success(`已生成 Step ${resp.step?.seq ?? ''}（已写入 Scenario，不影响主 Ontology）`);
    await reloadScenario(true);
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || 'Step 执行失败');
  } finally { working.value = false; }
}

async function applyScore() {
  if (!selectedFixture.value) return ElMessage.warning('请先在赛程表中选择一场比赛');
  if (editHome.value === undefined || editAway.value === undefined) return ElMessage.warning('请填写完整比分');
  const p = selectedFixture.value.properties || {};
  await addStep(
    'modifyFixtureScore',
    { fixtureRid: selectedFixture.value.objectRid, homeScore: Number(editHome.value), awayScore: Number(editAway.value) },
    `手动设置 ${teamName(p.homeTeamId)} ${editHome.value} - ${editAway.value} ${teamName(p.awayTeamId)}`,
    'manual',
  );
}

async function predictRemaining() {
  const s = Number(seed.value);
  if (!Number.isFinite(s) || !Number.isInteger(s)) return ElMessage.warning('seed 必须是整数');
  await addStep('predictRemainingFixtures', { seed: s }, `自动预测剩余赛程（seed=${s}）`, 'auto');
}

async function branchFromSelected() {
  if (!activeScenario.value) return;
  working.value = true;
  try {
    const s = await scenarioApi.branch(activeScenario.value.id, { fromStepSeq: selectedSeq.value });
    await loadScenarios(s.id);
    await reloadScenario(true);
    ElMessage.success('已从该 Step 分支出新 Scenario');
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '分支失败');
  } finally { working.value = false; }
}

const groupRows = computed(() => {
  const rows: any[] = [];
  for (const g of standings.value?.groupStandings || []) {
    if (standingGroupFilter.value !== 'all' && g.groupName !== standingGroupFilter.value) continue;
    for (const t of g.teams || []) rows.push({ ...t, groupName: g.groupName });
  }
  return rows;
});

const thirdRows = computed(() => standings.value?.thirdPlace || []);
const overallRows = computed(() => standings.value?.overall || []);

const diffRows = computed(() => {
  const objects = stepDiff.value?.objects || [];
  return objects.map((o: any) => {
    const changed: string[] = [];
    if (o.kind === 'created') changed.push('新增对象');
    else if (o.kind === 'deleted') changed.push('删除对象');
    else {
      const keys = new Set([...Object.keys(o.before || {}), ...Object.keys(o.after || {})]);
      for (const k of keys) {
        if (JSON.stringify(o.before?.[k]) !== JSON.stringify(o.after?.[k])) {
          changed.push(`${k}: ${JSON.stringify(o.before?.[k] ?? null)} → ${JSON.stringify(o.after?.[k] ?? null)}`);
        }
      }
    }
    const p = o.after || o.before || {};
    const label = p.fixtureId
      ? `${p.fixtureId}（${p.groupName || ''}） ${teamName(p.homeTeamId)} vs ${teamName(p.awayTeamId)}`
      : o.objectRid;
    return { label, objectType: o.objectType, kind: o.kind, changed: changed.join('；') };
  });
});

const tierLabel: Record<string, string> = {
  winner: '小组第一', runner_up: '小组第二', qualified_third: '出线第三', missed: '未出线',
};

onMounted(async () => {
  try {
    await loadScenarios();
    await reloadScenario(true);
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '加载失败');
  }
});
</script>

<template>
  <div class="scenario-page">
    <div class="page-head">
      <div>
        <h2>Scenario 情景推演 · World Cup 2026</h2>
        <p class="sub">
          Scenario 是隔离的数据沙盒；每一步操作成为一个 Step。比分、排名和预测只在 Scenario 中变化，主 Ontology 不受影响。
        </p>
      </div>
      <div class="head-actions">
        <el-select :model-value="activeScenarioId" style="width: 300px" placeholder="选择 Scenario" @change="selectScenario">
          <el-option v-for="s in scenarios" :key="s.id" :label="s.name" :value="s.id" />
        </el-select>
        <el-button @click="createDialog = true">新建 Scenario</el-button>
        <el-button :disabled="!activeScenario" :loading="working" @click="reloadScenario(true)">刷新</el-button>
        <el-button type="danger" :disabled="!activeScenario" :loading="working" @click="removeScenario">删除</el-button>
      </div>
    </div>

    <el-empty v-if="!activeScenario" description="还没有 Scenario。新建一个开始世界杯预测吧。">
      <el-button type="primary" @click="createDialog = true">新建 Scenario</el-button>
    </el-empty>

    <template v-else>
      <div class="meta-row">
        <el-tag type="success">{{ activeScenario.name }}</el-tag>
        <el-tag type="info">metric: {{ activeScenario.metricFunction || '—' }}</el-tag>
        <el-tag type="warning">所有编辑只写入 Scenario</el-tag>
        <span class="muted">过期时间：{{ fmtTime(activeScenario.expiresAt) }}</span>
      </div>

      <div class="workspace">
        <el-card class="fixtures-card" shadow="never">
          <template #header>
            <div class="card-head">
              <span>赛程 Fixture</span>
              <div class="inline-filter">
                <span class="muted">小组</span>
                <el-select v-model="groupFilter" size="small" style="width: 110px">
                  <el-option label="全部" value="all" />
                  <el-option v-for="g in groupOptions" :key="g" :label="g" :value="g" />
                </el-select>
              </div>
            </div>
          </template>
          <el-table
            :data="displayFixtures"
            height="480"
            border
            stripe
            size="small"
            :row-class-name="fixtureRowClass"
            @row-click="selectFixture"
          >
            <el-table-column prop="properties.groupName" label="组" width="48" />
            <el-table-column label="主队" min-width="100">
              <template #default="{ row }">{{ teamName(row.properties.homeTeamId) }}</template>
            </el-table-column>
            <el-table-column label="比分" width="100" align="center">
              <template #default="{ row }">
                <span v-if="row.properties.homeScore !== null && row.properties.homeScore !== undefined && row.properties.awayScore !== null && row.properties.awayScore !== undefined">
                  <b>{{ row.properties.homeScore }} - {{ row.properties.awayScore }}</b>
                </span>
                <span v-else class="muted">未赛</span>
              </template>
            </el-table-column>
            <el-table-column label="客队" min-width="100">
              <template #default="{ row }">{{ teamName(row.properties.awayTeamId) }}</template>
            </el-table-column>
            <el-table-column label="赛程" min-width="125">
              <template #default="{ row }"><span class="mono small">{{ row.properties.fixtureId }}</span></template>
            </el-table-column>
          </el-table>
          <div class="hint">点击一行后，在右侧修改该场比分；所有变更都会成为新的 Step。</div>
        </el-card>

        <el-card class="steps-card" shadow="never">
          <template #header>
            <div class="card-head"><span>步骤 Step</span><span class="muted">查看每个中间状态</span></div>
          </template>
          <div class="step-list">
            <div :class="['step-item baseline', { active: selectedSeq === 0 }]" @click="selectStep(0)">
              <div class="step-seq">0</div>
              <div class="step-body"><div class="step-label">基线（主 Ontology）</div><div class="muted small">未应用任何 Scenario 编辑</div></div>
            </div>
            <div
              v-for="s in steps"
              :key="s.id"
              :class="['step-item', { active: selectedSeq === s.seq, failed: s.status === 'failed' }]"
              @click="selectStep(s.seq)"
            >
              <div class="step-seq">{{ s.seq }}</div>
              <div class="step-body">
                <div class="step-label">{{ s.label || s.actionApiName }}</div>
                <div class="muted small">
                  {{ s.actionApiName }} ·
                  <el-tag :type="s.status === 'succeeded' ? 'success' : s.status === 'failed' ? 'danger' : 'warning'" size="small">{{ s.status }}</el-tag>
                  · {{ s.editsCount ?? 0 }} 条编辑
                </div>
                <div v-if="s.error" class="error small">{{ s.error }}</div>
              </div>
            </div>
          </div>

          <el-alert
            v-if="!isLatest"
            type="info"
            :closable="false"
            show-icon
            title="正在查看历史 Step（只读）。要在此基础上继续，请先分支。"
            class="branch-hint"
          >
            <template #default>
              <el-button size="small" type="primary" :loading="working" @click="branchFromSelected">从当前 Step 分支</el-button>
            </template>
          </el-alert>

          <template v-if="isLatest">
            <div class="edit-box">
              <div class="box-title">修改选中比赛</div>
              <div v-if="selectedFixture" class="selected-info">
                <div><b>{{ teamName(selectedFixture.properties.homeTeamId) }}</b> vs <b>{{ teamName(selectedFixture.properties.awayTeamId) }}</b></div>
                <div class="muted small">{{ selectedFixture.objectRid }} · 当前 {{ selectedFixture.properties.homeScore ?? '—' }} : {{ selectedFixture.properties.awayScore ?? '—' }}</div>
              </div>
              <div v-else class="muted">在上方赛程表选择一场比赛。</div>
              <div class="score-edit">
                <el-input-number v-model="editHome" :min="0" :max="20" size="small" controls-position="right" />
                <span>:</span>
                <el-input-number v-model="editAway" :min="0" :max="20" size="small" controls-position="right" />
                <el-button type="primary" size="small" :disabled="!selectedFixture || working" :loading="working" @click="applyScore">应用为 Step</el-button>
              </div>
            </div>

            <div class="predict-box">
              <div class="box-title">自动预测剩余赛程</div>
              <div class="predict-row">
                <el-input-number v-model="seed" :min="1" :max="999999" size="small" controls-position="right" />
                <el-button type="success" size="small" :disabled="working || noUnplayed" :loading="working" @click="predictRemaining">预测剩余比赛</el-button>
              </div>
              <div class="hint">
                模型：FIFA 积分差 → 泊松进球分布，未赛场次写入 Scenario；固定 seed 可复现。
                <span v-if="noUnplayed">当前步骤所有比赛已有比分，无法继续预测（可新建 Scenario 或从基线分支）。</span>
              </div>
            </div>
          </template>

          <div v-if="selectedStep" class="diff-box">
            <div class="box-title">
              本 Step 变化
              <span class="muted small">（{{ stepDiff?.objects?.length ?? 0 }} 个对象）</span>
            </div>
            <el-table v-if="diffRows.length" :data="diffRows" size="small" border height="210">
              <el-table-column prop="label" label="对象" min-width="150" show-overflow-tooltip />
              <el-table-column prop="changed" label="变化" min-width="220" show-overflow-tooltip />
            </el-table>
            <div v-else class="muted">该 Step 没有对象级变化。</div>
          </div>
        </el-card>
      </div>

      <el-card class="standings-card" shadow="never">
        <template #header>
          <div class="card-head">
            <span>计算结果 · 第 {{ selectedSeq }} 步</span>
            <span class="muted">{{ selectedSeq === 0 ? '基线' : selectedStep?.label }}</span>
          </div>
        </template>
        <div v-if="standings" class="summary-cards">
          <div class="stat"><div class="stat-label">已赛</div><div class="stat-value">{{ standings.summary?.played ?? 0 }}</div><div class="muted small">/ {{ standings.summary?.fixtures ?? 0 }} 场</div></div>
          <div class="stat"><div class="stat-label">未赛</div><div class="stat-value">{{ standings.summary?.unplayed ?? 0 }}</div></div>
          <div class="stat"><div class="stat-label">球队</div><div class="stat-value">{{ standings.summary?.teams ?? 0 }}</div></div>
          <div class="stat"><div class="stat-label">出线</div><div class="stat-value">{{ standings.summary?.qualifiedTeams ?? 0 }}</div></div>
          <div class="stat"><div class="stat-label">出线第三名</div><div class="stat-value">{{ standings.summary?.thirdPlaceQualified ?? 0 }}</div></div>
        </div>
        <el-tabs v-model="tab">
          <el-tab-pane label="小组排名" name="groups">
            <div class="table-toolbar">
              <span class="muted">小组</span>
              <el-select v-model="standingGroupFilter" size="small" style="width: 110px">
                <el-option label="全部" value="all" />
                <el-option v-for="g in groupOptions" :key="g" :label="g" :value="g" />
              </el-select>
            </div>
            <el-table :data="groupRows" border stripe size="small" height="430">
              <el-table-column prop="groupName" label="组" width="48" />
              <el-table-column prop="groupRank" label="名次" width="60" />
              <el-table-column prop="name" label="球队" min-width="120" />
              <el-table-column prop="played" label="场" width="50" />
              <el-table-column prop="won" label="胜" width="50" />
              <el-table-column prop="drawn" label="平" width="50" />
              <el-table-column prop="lost" label="负" width="50" />
              <el-table-column prop="goalsFor" label="进球" width="60" />
              <el-table-column prop="goalsAgainst" label="失球" width="60" />
              <el-table-column prop="goalDifference" label="净胜球" width="70" />
              <el-table-column prop="points" label="积分" width="60" />
              <el-table-column label="状态" width="80">
                <template #default="{ row }">
                  <el-tag :type="row.qualified ? 'success' : 'info'" size="small">{{ row.qualified ? '出线区' : '—' }}</el-tag>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
          <el-tab-pane label="第三名竞争" name="third">
            <el-table :data="thirdRows" border stripe size="small" height="430">
              <el-table-column prop="thirdPlaceRank" label="排名" width="60" />
              <el-table-column prop="groupName" label="组" width="48" />
              <el-table-column prop="name" label="球队" min-width="120" />
              <el-table-column prop="played" label="场" width="50" />
              <el-table-column prop="goalsFor" label="进球" width="60" />
              <el-table-column prop="goalsAgainst" label="失球" width="60" />
              <el-table-column prop="goalDifference" label="净胜球" width="70" />
              <el-table-column prop="points" label="积分" width="60" />
              <el-table-column label="结果" width="100">
                <template #default="{ row }">
                  <el-tag :type="row.qualified ? 'success' : 'danger'" size="small">{{ row.qualified ? '出线' : '淘汰' }}</el-tag>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
          <el-tab-pane label="总体排名" name="overall">
            <el-table :data="overallRows" border stripe size="small" height="430">
              <el-table-column prop="overallRank" label="总排名" width="65" />
              <el-table-column label="层级" width="90">
                <template #default="{ row }">{{ tierLabel[row.tier] || row.tier }}</template>
              </el-table-column>
              <el-table-column prop="name" label="球队" min-width="120" />
              <el-table-column prop="groupName" label="组" width="48" />
              <el-table-column prop="groupRank" label="组内" width="55" />
              <el-table-column prop="thirdPlaceRank" label="第三名排名" width="90" />
              <el-table-column prop="played" label="场" width="50" />
              <el-table-column prop="points" label="积分" width="55" />
              <el-table-column prop="goalDifference" label="净胜球" width="70" />
              <el-table-column label="结果" width="80">
                <template #default="{ row }">
                  <el-tag :type="row.qualified ? 'success' : 'info'" size="small">{{ row.qualified ? '出线' : '出局' }}</el-tag>
                </template>
              </el-table-column>
            </el-table>
          </el-tab-pane>
        </el-tabs>
      </el-card>
    </template>

    <el-dialog v-model="createDialog" title="新建 World Cup Scenario" width="480px">
      <el-form label-width="80px">
        <el-form-item label="名称"><el-input v-model="createForm.name" /></el-form-item>
        <el-form-item label="说明"><el-input v-model="createForm.description" type="textarea" :rows="3" /></el-form-item>
        <el-form-item label="指标函数"><el-tag>computeWorldCupStandings</el-tag></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createDialog = false">取消</el-button>
        <el-button type="primary" :loading="working" @click="createScenario">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.scenario-page { padding: 16px 20px 40px; }
.page-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 10px; }
.page-head h2 { margin: 0 0 6px; }
.sub { margin: 0; color: #606266; max-width: 900px; line-height: 1.6; }
.head-actions { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; justify-content: flex-end; }
.meta-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin: 8px 0 14px; }
.muted { color: #909399; }
.small { font-size: 12px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.workspace { display: flex; gap: 14px; align-items: flex-start; }
.fixtures-card { flex: 1 1 60%; min-width: 0; }
.steps-card { flex: 1 1 38%; min-width: 340px; }
.card-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; font-weight: 600; }
.inline-filter { display: flex; gap: 6px; align-items: center; }
.hint { color: #909399; font-size: 12px; margin-top: 8px; line-height: 1.5; }
.step-list { max-height: 250px; overflow-y: auto; border: 1px solid #ebeef5; border-radius: 4px; margin-bottom: 10px; }
.step-item { display: flex; gap: 10px; padding: 8px 10px; cursor: pointer; border-bottom: 1px solid #f2f6fc; align-items: flex-start; }
.step-item:last-child { border-bottom: none; }
.step-item:hover { background: #f5f7fa; }
.step-item.active { background: #ecf5ff; }
.step-item.failed .step-label { color: #f56c6c; }
.step-seq { width: 24px; height: 24px; flex: 0 0 24px; border-radius: 50%; background: #409eff; color: white; display: flex; align-items: center; justify-content: center; font-size: 12px; margin-top: 1px; }
.step-item.baseline .step-seq { background: #909399; }
.step-body { min-width: 0; }
.step-label { font-weight: 600; line-height: 1.4; word-break: break-word; }
.step-item .el-tag { vertical-align: middle; }
.error { color: #f56c6c; margin-top: 4px; }
.branch-hint { margin: 8px 0; }
.edit-box, .predict-box, .diff-box { border-top: 1px dashed #e4e7ed; padding-top: 10px; margin-top: 10px; }
.box-title { font-weight: 600; margin-bottom: 8px; }
.selected-info { margin-bottom: 8px; line-height: 1.5; }
.score-edit, .predict-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.score-edit :deep(.el-input-number), .predict-row :deep(.el-input-number) { width: 100px; }
.standings-card { margin-top: 14px; }
.summary-cards { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 8px; }
.stat { min-width: 110px; padding: 10px 14px; background: #f5f7fa; border-radius: 6px; }
.stat-label { color: #909399; font-size: 12px; }
.stat-value { font-size: 24px; font-weight: 700; line-height: 1.3; }
.table-toolbar { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
:deep(.selected-fixture-row) { background: #ecf5ff !important; }
:deep(.el-card__header) { padding: 10px 14px; }
:deep(.el-card__body) { padding: 12px 14px; }
</style>
