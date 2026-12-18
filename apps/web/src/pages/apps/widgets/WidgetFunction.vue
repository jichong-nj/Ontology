<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { s2functions, scenario as scenarioApi } from '@/api';
import { formatCell } from '../../../appBuilder';
import type { AppWidget, RuntimeContext } from '../../../appBuilder';

const props = defineProps<{ widget: AppWidget; context: RuntimeContext }>();
const cfg = computed(() => props.widget.config || {});
const result = ref<any>(null);
const loading = ref(false);
const error = ref('');

const isTable = computed(() => Array.isArray(result.value) && result.value.length > 0 && result.value.every((r: any) => r && typeof r === 'object' && !Array.isArray(r)));
const tableColumns = computed<string[]>(() => {
  if (!isTable.value) return [];
  const first = result.value[0] || {};
  return Object.keys(first).slice(0, 12);
});
const jsonText = computed(() => JSON.stringify(result.value, null, 2));

async function load() {
  error.value = '';
  const fn = String(cfg.value.functionApiName || '');
  if (!fn) {
    result.value = null;
    error.value = '组件未配置函数';
    return;
  }
  loading.value = true;
  try {
    if (props.context.scenarioEnabled && props.context.scenarioId) {
      const resp = await scenarioApi.invokeFunction(props.context.scenarioId, fn, {
        args: cfg.value.args || {},
        asOfStep: props.context.asOfStep,
      });
      result.value = resp?.result ?? null;
    } else {
      const resp = await s2functions.invoke(fn, cfg.value.args || {});
      result.value = resp?.result ?? null;
    }
  } catch (e: any) {
    error.value = e?.response?.data?.error || e.message || '函数执行失败';
    result.value = null;
  } finally {
    loading.value = false;
  }
}

watch(
  () => [cfg.value.functionApiName, cfg.value.args, props.context.scenarioId, props.context.asOfStep, props.context.refreshKey],
  load,
  { deep: true, immediate: true },
);
</script>

<template>
  <div class="widget-function" v-loading="loading">
    <div v-if="error" class="err">{{ error }}</div>
    <div v-else-if="result === null || result === undefined" class="muted">函数返回为空</div>
    <template v-else-if="isTable">
      <div class="muted small">{{ cfg.functionApiName }} · {{ result.length }} 行</div>
      <el-table :data="result" border stripe size="small" height="360">
        <el-table-column v-for="col in tableColumns" :key="col" :label="col" min-width="110" show-overflow-tooltip>
          <template #default="{ row }">{{ formatCell(row[col]) }}</template>
        </el-table-column>
      </el-table>
    </template>
    <pre v-else class="json-view">{{ jsonText }}</pre>
    <div v-if="context.scenarioEnabled && context.scenarioId" class="scenario-badge">Scenario · Step {{ context.asOfStep }}</div>
  </div>
</template>

<style scoped>
.widget-function { min-width: 0; }
.muted { color: #909399; font-size: 12px; }
.small { font-size: 12px; margin-bottom: 6px; }
.err { color: #f56c6c; font-size: 13px; }
.json-view { background: #f5f7fa; border: 1px solid #ebeef5; border-radius: 4px; padding: 10px; max-height: 360px; overflow: auto; font-size: 12px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; margin: 0; }
.scenario-badge { color: #b88230; background: #fdf6ec; border-radius: 3px; padding: 1px 6px; font-size: 11px; display: inline-block; margin-top: 4px; }
</style>
