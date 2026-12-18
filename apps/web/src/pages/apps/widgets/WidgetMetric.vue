<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { s2explore, scenario as scenarioApi } from '@/api';
import { applyInstanceFilter, computeAggregate } from '../../../appBuilder';
import type { AppWidget, RuntimeContext } from '../../../appBuilder';

const props = defineProps<{ widget: AppWidget; context: RuntimeContext }>();
const cfg = computed(() => props.widget.config || {});
const value = ref<number | null>(null);
const rowsCount = ref(0);
const loading = ref(false);
const error = ref('');

async function load() {
  error.value = '';
  const objectType = String(cfg.value.objectType || '');
  if (!objectType) {
    value.value = null;
    error.value = '组件未配置对象类型';
    return;
  }
  loading.value = true;
  try {
    const data = props.context.scenarioEnabled && props.context.scenarioId
      ? await scenarioApi.instances(props.context.scenarioId, objectType, props.context.asOfStep)
      : await s2explore.listInstances(objectType);
    const filtered = applyInstanceFilter(Array.isArray(data) ? data : [], cfg.value.filter);
    rowsCount.value = filtered.length;
    value.value = computeAggregate(filtered, String(cfg.value.aggregation || 'count'), cfg.value.property || undefined);
  } catch (e: any) {
    error.value = e?.response?.data?.error || e.message || '计算失败';
    value.value = null;
  } finally {
    loading.value = false;
  }
}

function fmt(n: number | null) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return Number.isInteger(n) ? n.toLocaleString('zh-CN') : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 });
}

watch(
  () => [cfg.value.objectType, cfg.value.aggregation, cfg.value.property, cfg.value.filter,
    props.context.scenarioId, props.context.asOfStep, props.context.refreshKey],
  load,
  { deep: true, immediate: true },
);
</script>

<template>
  <div class="metric">
    <div class="metric-body" v-loading="loading">
      <div class="metric-value">{{ fmt(value) }}</div>
      <div class="metric-caption">
        {{ cfg.aggregation || 'count' }}{{ cfg.aggregation !== 'count' && cfg.property ? `(${cfg.property})` : '' }}
        · {{ cfg.objectType || '未配置' }}
        <template v-if="rowsCount"> · 样本 {{ rowsCount }}</template>
      </div>
    </div>
    <div v-if="error" class="err">{{ error }}</div>
    <div v-if="context.scenarioEnabled && context.scenarioId" class="scenario-badge">Scenario · Step {{ context.asOfStep }}</div>
  </div>
</template>

<style scoped>
.metric { min-width: 0; }
.metric-body { min-height: 110px; display: flex; flex-direction: column; justify-content: center; }
.metric-value { font-size: 36px; font-weight: 800; line-height: 1.15; color: #303133; word-break: break-all; }
.metric-caption { font-size: 12px; color: #909399; margin-top: 6px; line-height: 1.5; }
.err { color: #f56c6c; font-size: 13px; margin-top: 4px; }
.scenario-badge { color: #b88230; background: #fdf6ec; border-radius: 3px; padding: 1px 6px; font-size: 11px; display: inline-block; margin-top: 4px; }
</style>
