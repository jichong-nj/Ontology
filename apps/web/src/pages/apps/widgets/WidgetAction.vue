<script setup lang="ts">
import { computed, ref } from 'vue';
import { ElMessage } from 'element-plus';
import { s2actions, scenario as scenarioApi } from '@/api';
import type { AppWidget, RuntimeContext } from '../../../appBuilder';

const props = defineProps<{ widget: AppWidget; context: RuntimeContext }>();
const emit = defineEmits<{ (e: 'changed'): void }>();

const cfg = computed(() => props.widget.config || {});
const loading = ref(false);
const showScenarioHint = computed(() => props.context.scenarioEnabled && !!props.context.scenarioId && props.context.isLatest);

const disabledReason = computed(() => {
  if (!cfg.value.actionApiName) return '未配置 Action';
  if (!props.context.scenarioEnabled) return '';
  if (!props.context.scenarioId) return '请先在上方选择或新建 Scenario';
  if (!props.context.isLatest) return '当前正在查看历史 Step，操作只读';
  return '';
});

async function run() {
  if (disabledReason.value) return ElMessage.warning(disabledReason.value);
  loading.value = true;
  try {
    if (props.context.scenarioEnabled) {
      const resp = await scenarioApi.addStep(props.context.scenarioId, {
        actionApiName: cfg.value.actionApiName,
        args: cfg.value.args || {},
        label: props.widget.title || cfg.value.actionApiName,
        triggerKind: 'manual',
      });
      if (!resp?.ok) throw new Error(resp?.error || 'Step 执行失败');
      ElMessage.success(`已生成 Step ${resp.step?.seq ?? ''}（Scenario 沙盒，不影响主 Ontology）`);
    } else {
      const resp = await s2actions.trigger(cfg.value.actionApiName, cfg.value.args || {});
      if (!resp?.ok) throw new Error((resp as any)?.error || 'Action 执行失败');
      ElMessage.success('Action 已执行');
    }
    emit('changed');
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '执行失败');
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="action-widget">
    <el-button type="primary" :loading="loading" :disabled="!!disabledReason" @click="run">
      {{ widget.title || '执行动作' }}
    </el-button>
    <div class="small muted">
      <template v-if="context.scenarioEnabled">Scenario Step · {{ cfg.actionApiName || '未配置' }}</template>
      <template v-else>主 Ontology · {{ cfg.actionApiName || '未配置' }}</template>
    </div>
    <div v-if="disabledReason" class="hint warning">{{ disabledReason }}</div>
    <div v-if="showScenarioHint" class="hint">此按钮只写 Scenario，不触发生产 Automation / 通知。</div>
  </div>
</template>


<style scoped>
.action-widget { min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 6px; }
.small { font-size: 12px; }
.muted { color: #909399; }
.hint { font-size: 12px; color: #909399; line-height: 1.5; }
.hint.warning { color: #e6a23c; }
</style>
