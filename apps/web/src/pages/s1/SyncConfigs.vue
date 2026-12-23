<template>
  <div class="sync-page">
    <div class="page-head">
      <div>
        <h2 class="section-title">数据同步配置</h2>
        <p class="section-sub">配置对象/关系的全量或增量同步及定时调度；源库保持只读。</p>
      </div>
      <el-button type="primary" @click="openNew">+ 新建同步配置</el-button>
    </div>

    <el-table :data="configs" v-loading="loading" border size="small" empty-text="暂无同步配置">
      <el-table-column prop="name" label="名称" min-width="110" />
      <el-table-column label="目标" min-width="130">
        <template #default="{ row }">
          <span>{{ row.targetKind === 'object' ? '对象' : '关系' }}：{{ targetLabel(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="模式" width="65">
        <template #default="{ row }">
          <el-tag :type="row.mode === 'incremental' ? 'success' : 'info'" size="small">{{ row.mode === 'incremental' ? '增量' : '全量' }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="增量游标" min-width="120">
        <template #default="{ row }">
          <span v-if="row.mode === 'incremental'">{{ row.cursorColumn }} <span class="muted">({{ row.cursorType }})</span></span>
          <span v-else class="muted">—</span>
        </template>
      </el-table-column>
      <el-table-column label="调度" min-width="95">
        <template #default="{ row }">
          <span v-if="row.scheduleKind === 'cron'">cron: {{ row.cron }}</span>
          <span v-else>每 {{ row.intervalSeconds }} 秒</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="70">
        <template #default="{ row }">
          <el-tag v-if="row.lastStatus" :type="statusType(row.lastStatus)" size="small">{{ statusLabel(row.lastStatus) }}</el-tag>
          <span v-else class="muted">未运行</span>
        </template>
      </el-table-column>
      <el-table-column label="上次运行" min-width="140">
        <template #default="{ row }">
          <div v-if="row.lastRunAt">{{ fmtTime(row.lastRunAt) }}</div>
          <div v-if="row.lastStatus === 'succeeded'" class="muted small">
            读 {{ row.lastRead ?? 0 }} / 写 {{ row.lastWritten ?? 0 }} / 跳 {{ row.lastSkipped ?? 0 }}
            <span v-if="row.lastCursor"> · 游标 {{ row.lastCursor }}</span>
          </div>
          <div v-if="row.lastError" class="error-text">{{ row.lastError }}</div>
        </template>
      </el-table-column>
      <el-table-column label="启用" width="50" align="center">
        <template #default="{ row }">
          <el-switch :model-value="row.enabled" @change="(v: boolean) => toggle(row, v)" />
        </template>
      </el-table-column>
      <el-table-column label="操作" width="150">
        <template #default="{ row }">
          <el-button size="small" :loading="runningId === row.id" @click="run(row)">立即同步</el-button>
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="danger" text @click="remove(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="dialogVisible" :title="editingId ? '编辑同步配置' : '新建同步配置'" width="640px">
      <el-form label-width="110px">
        <el-form-item label="名称">
          <el-input v-model="form.name" placeholder="例如：人员增量同步" />
        </el-form-item>
        <el-form-item label="目标类型">
          <el-radio-group v-model="form.targetKind" @change="onTargetKindChange">
            <el-radio value="object">对象类型</el-radio>
            <el-radio value="link">关系类型</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="目标">
          <el-select v-model="form.targetApiName" filterable style="width: 100%" @change="onTargetChange">
            <el-option v-for="o in targetOptions" :key="o.apiName" :label="o.displayName + '（' + o.apiName + '）'" :value="o.apiName" />
          </el-select>
        </el-form-item>
        <el-form-item label="同步模式">
          <el-radio-group v-model="form.mode" :disabled="form.targetKind === 'link'">
            <el-radio value="full">全量</el-radio>
            <el-radio value="incremental">增量</el-radio>
          </el-radio-group>
          <div v-if="form.targetKind === 'link'" class="muted small">关系类型当前只支持全量同步（避免漏删/漏改关系边）。</div>
          <div v-else-if="form.mode === 'incremental'" class="muted small">按游标列读取大于上次游标的数据；适用于新增/更新时间可递增的表。</div>
        </el-form-item>
        <template v-if="form.targetKind === 'object' && form.mode === 'incremental'">
          <el-form-item label="增量游标列">
            <el-select v-model="form.cursorColumn" filterable allow-create default-first-option style="width: 100%" placeholder="选择或输入源表列，如 recording_update_time" @change="onCursorChange">
              <el-option v-for="p in cursorProps" :key="p.column" :label="p.label" :value="p.column" />
            </el-select>
            <div v-if="!cursorProps.length" class="muted small">该对象类型没有可用的 sourceMapping 列。</div>
          </el-form-item>
          <el-form-item label="游标类型">
            <el-select v-model="form.cursorType" style="width: 180px">
              <el-option label="数字" value="number" />
              <el-option label="日期" value="date" />
              <el-option label="时间戳" value="timestamp" />
              <el-option label="文本" value="text" />
            </el-select>
          </el-form-item>
        </template>
        <el-form-item label="调度方式">
          <el-radio-group v-model="form.scheduleKind">
            <el-radio value="interval">固定间隔</el-radio>
            <el-radio value="cron">Cron</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.scheduleKind === 'interval'" label="间隔（秒）">
          <el-input-number v-model="form.intervalSeconds" :min="5" :max="86400" />
        </el-form-item>
        <el-form-item v-else label="Cron">
          <el-input v-model="form.cron" placeholder="5 字段，例如 */10 * * * *" />
        </el-form-item>
        <el-form-item label="每批行数">
          <el-input-number v-model="form.batchSize" :min="1" :max="50000" />
          <span class="muted small" style="margin-left: 10px">增量同步按批读取，默认 5000</span>
        </el-form-item>
        <el-form-item label="启用定时">
          <el-switch v-model="form.enabled" />
        </el-form-item>
        <el-form-item label="源信息">
          <span class="muted">{{ sourceInfo }}</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { s2, s2link, syncConfig } from '@/api';
import type { DataSyncConfigDTO, LinkType, ObjectType } from '@/api';

const loading = ref(false);
const saving = ref(false);
const runningId = ref('');
const configs = ref<DataSyncConfigDTO[]>([]);
const objectTypes = ref<ObjectType[]>([]);
const linkTypes = ref<LinkType[]>([]);
const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const form = ref<any>({
  name: '', targetKind: 'object', targetApiName: '', mode: 'full',
  cursorColumn: '', cursorType: 'number', scheduleKind: 'interval',
  intervalSeconds: 300, cron: '', batchSize: 5000, enabled: true,
});

function sourceColumn(p: any): string | null {
  const m = p?.sourceMapping;
  if (!m) return null;
  return typeof m === 'string' ? m : (m.column ?? null);
}
function targetLabel(row: DataSyncConfigDTO): string {
  const list: any[] = row.targetKind === 'object' ? objectTypes.value : linkTypes.value;
  return list.find((x) => x.apiName === row.targetApiName)?.displayName || row.targetApiName;
}
const targetOptions = computed<any[]>(() => form.value.targetKind === 'object' ? objectTypes.value : linkTypes.value);
const currentObjectType = computed(() => objectTypes.value.find((x) => x.apiName === form.value.targetApiName) || null);
const cursorProps = computed(() => {
  const ot = currentObjectType.value;
  if (!ot) return [];
  const items = (ot.properties || [])
    .map((p: any) => ({ column: sourceColumn(p), label: `${p.displayName || p.apiName}（${sourceColumn(p) || '?'}）`, type: p.type }))
    .filter((x) => !!x.column);
  if (form.value.cursorColumn && !items.some((x) => x.column === form.value.cursorColumn)) {
    items.unshift({ column: form.value.cursorColumn, label: `源表列（${form.value.cursorColumn}）`, type: form.value.cursorType || 'timestamp' });
  }
  return items;
});
const sourceInfo = computed(() => {
  if (form.value.targetKind === 'link') {
    const lt = linkTypes.value.find((x) => x.apiName === form.value.targetApiName);
    if (!lt) return '请选择关系类型';
    return `${lt.sourceType} → ${lt.targetType}${lt.foreignKey ? ` · 外键 ${lt.foreignKey}` : ''}${lt.junctionTable ? ` · 中间表 ${lt.junctionTable}` : ''}`;
  }
  const ot = currentObjectType.value;
  if (!ot) return '请选择对象类型';
  return `源连接 ${ot.sourceConnectionId || '—'} · 源表 ${ot.sourceTable || '—'} · ${(ot.properties || []).filter((p: any) => sourceColumn(p)).length} 个映射字段`;
});

function fmtTime(t?: string | null): string {
  if (!t) return '';
  const d = new Date(t);
  if (isNaN(d.getTime())) return String(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function statusLabel(s: string): string {
  return ({ running: '运行中', succeeded: '成功', failed: '失败', partial: '部分成功', skipped: '跳过' } as Record<string, string>)[s] || s;
}
function statusType(s: string): 'success' | 'danger' | 'info' | 'warning' {
  if (s === 'succeeded') return 'success';
  if (s === 'failed') return 'danger';
  if (s === 'running' || s === 'partial') return 'warning';
  return 'info';
}
function mapCursorType(type: string): string {
  if (type === 'integer' || type === 'float') return 'number';
  if (type === 'date') return 'date';
  if (type === 'timestamp') return 'timestamp';
  return 'text';
}
function onTargetKindChange() {
  form.value.targetApiName = '';
  form.value.mode = 'full';
  form.value.cursorColumn = '';
}
function onTargetChange() {
  form.value.cursorColumn = '';
  const ot = currentObjectType.value;
  if (ot) {
    const first = (ot.properties || []).find((p: any) => sourceColumn(p));
    if (first) form.value.cursorType = mapCursorType(first.type);
  }
}
function onCursorChange(col: string) {
  const prop = (currentObjectType.value?.properties || []).find((p: any) => sourceColumn(p) === col);
  if (prop) form.value.cursorType = mapCursorType(prop.type);
}
async function load() {
  loading.value = true;
  try {
    const [cfg, ots, lts] = await Promise.all([syncConfig.list(), s2.listObjectTypes(), s2link.listLinkTypes()]);
    configs.value = cfg;
    objectTypes.value = ots;
    linkTypes.value = lts;
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e?.message || '加载同步配置失败');
  } finally {
    loading.value = false;
  }
}
function openNew() {
  editingId.value = null;
  form.value = {
    name: '', targetKind: 'object', targetApiName: '', mode: 'full',
    cursorColumn: '', cursorType: 'number', scheduleKind: 'interval',
    intervalSeconds: 300, cron: '', batchSize: 5000, enabled: true,
  };
  dialogVisible.value = true;
}
function openEdit(row: DataSyncConfigDTO) {
  editingId.value = row.id;
  form.value = {
    name: row.name, targetKind: row.targetKind, targetApiName: row.targetApiName, mode: row.mode,
    cursorColumn: row.cursorColumn || '', cursorType: row.cursorType || 'number',
    scheduleKind: row.scheduleKind, intervalSeconds: row.intervalSeconds, cron: row.cron || '',
    batchSize: row.batchSize, enabled: row.enabled,
  };
  dialogVisible.value = true;
}
async function save() {
  if (!form.value.targetApiName) { ElMessage.warning('请选择目标'); return; }
  if (form.value.targetKind === 'object' && form.value.mode === 'incremental' && !form.value.cursorColumn) {
    ElMessage.warning('增量同步需要选择游标列'); return;
  }
  saving.value = true;
  try {
    const body = { ...form.value };
    if (editingId.value) await syncConfig.update(editingId.value, body);
    else await syncConfig.create(body);
    ElMessage.success('已保存');
    dialogVisible.value = false;
    await load();
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e?.message || '保存失败');
  } finally {
    saving.value = false;
  }
}
async function toggle(row: DataSyncConfigDTO, v: boolean) {
  try {
    await syncConfig.update(row.id, { enabled: v });
    row.enabled = v;
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e?.message || '更新失败');
    await load();
  }
}
async function run(row: DataSyncConfigDTO) {
  runningId.value = row.id;
  try {
    const r = await syncConfig.run(row.id);
    if (r.ok) {
      ElMessage.success(`同步完成：读取 ${r.result?.read ?? 0}，写入 ${r.result?.written ?? 0}，跳过 ${r.result?.skipped ?? 0}`);
    } else {
      ElMessage.error(r.error || '同步失败');
    }
    await load();
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e?.message || '同步失败');
  } finally {
    runningId.value = '';
  }
}
async function remove(row: DataSyncConfigDTO) {
  try {
    await ElMessageBox.confirm(`确认删除同步配置「${row.name}」？`, '删除确认', { type: 'warning' });
    await syncConfig.remove(row.id);
    ElMessage.success('已删除');
    await load();
  } catch { /* cancel */ }
}
onMounted(load);
</script>

<style scoped>
.sync-page { padding: 16px; }
.page-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.section-title { margin: 0; font-size: 17px; }
.section-sub { margin: 4px 0 0; color: #909399; font-size: 12px; }
.muted { color: #909399; }
.small { font-size: 12px; }
.error-text { color: #e5484d; font-size: 12px; margin-top: 2px; }
</style>
