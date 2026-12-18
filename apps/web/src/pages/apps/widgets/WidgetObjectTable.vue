<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { s2, s2explore, scenario as scenarioApi } from '@/api';
import { applyInstanceFilter, formatCell } from '../../../appBuilder';
import type { AppWidget, RuntimeContext } from '../../../appBuilder';

const props = defineProps<{ widget: AppWidget; context: RuntimeContext }>();

const rows = ref<any[]>([]);
const schema = ref<any | null>(null);
const loading = ref(false);
const error = ref('');

const cfg = computed(() => props.widget.config || {});
const objectType = computed(() => String(cfg.value.objectType || ''));
const total = computed(() => rows.value.length);
const pageSize = computed(() => Math.max(1, Number(cfg.value.pageSize) || 100));

const columns = computed<string[]>(() => {
  const configured = Array.isArray(cfg.value.columns) ? cfg.value.columns.filter(Boolean) : [];
  if (configured.length) return configured;
  const propsDef = schema.value?.properties || [];
  if (propsDef.length) return propsDef.map((p: any) => p.apiName);
  const first = rows.value[0]?.properties || {};
  return Object.keys(first);
});

function labelOf(col: string) {
  const p = (schema.value?.properties || []).find((x: any) => x.apiName === col);
  return p?.displayName || col;
}

async function load() {
  error.value = '';
  if (!objectType.value) {
    rows.value = [];
    schema.value = null;
    error.value = '组件未配置对象类型';
    return;
  }
  loading.value = true;
  try {
    const dataPromise = props.context.scenarioEnabled && props.context.scenarioId
      ? scenarioApi.instances(props.context.scenarioId, objectType.value, props.context.asOfStep)
      : s2explore.listInstances(objectType.value);
    const schemaPromise = s2.getObjectType(objectType.value).catch(() => null);
    const [data, ot] = await Promise.all([dataPromise, schemaPromise]);
    schema.value = ot;
    const filtered = applyInstanceFilter(Array.isArray(data) ? data : [], cfg.value.filter);
    rows.value = filtered.slice(0, pageSize.value);
  } catch (e: any) {
    error.value = e?.response?.data?.error || e.message || '加载失败';
    rows.value = [];
  } finally {
    loading.value = false;
  }
}


watch(
  () => [objectType.value, cfg.value.filter, cfg.value.columns, pageSize.value,
    props.context.scenarioId, props.context.asOfStep, props.context.refreshKey],
  load,
  { deep: true, immediate: true },
);
</script>

<template>
  <div class="widget-table">
    <div v-if="error" class="err">{{ error }}</div>
    <div class="table-meta">
      <span class="muted">{{ objectType }} · 共 {{ total }} 行，显示前 {{ rows.length }} 行</span>
      <span v-if="context.scenarioEnabled && context.scenarioId" class="scenario-badge">
        Scenario · Step {{ context.asOfStep }}
      </span>
    </div>
    <el-table :data="rows" v-loading="loading" border stripe size="small" height="360">
      <el-table-column v-for="col in columns" :key="col" :label="labelOf(col)" min-width="110" show-overflow-tooltip>
        <template #default="{ row }">{{ formatCell(row.properties?.[col]) }}</template>
      </el-table-column>
    </el-table>
  </div>
</template>

<style scoped>
.widget-table { min-width: 0; }
.table-meta { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 6px; }
.muted { color: #909399; font-size: 12px; }
.err { color: #f56c6c; font-size: 13px; margin-bottom: 6px; }
.scenario-badge { color: #b88230; background: #fdf6ec; border-radius: 3px; padding: 1px 6px; font-size: 11px; }
</style>
