<script setup lang="ts">
import { computed } from 'vue';
import { renderMarkdown } from '@/markdown';
import type { AppWidget } from '../../../appBuilder';

const props = defineProps<{ widget: AppWidget }>();
const html = computed(() => renderMarkdown(props.widget.config?.content || ''));
</script>

<template>
  <div class="widget-md" v-html="html" />
</template>

<style scoped>
.widget-md { line-height: 1.7; color: #303133; overflow-wrap: anywhere; }
.widget-md :deep(h1) { font-size: 22px; margin: 8px 0 12px; }
.widget-md :deep(h2) { font-size: 18px; margin: 10px 0 8px; }
.widget-md :deep(h3) { font-size: 16px; margin: 8px 0 6px; }
.widget-md :deep(p) { margin: 6px 0; }
.widget-md :deep(ul), .widget-md :deep(ol) { padding-left: 22px; margin: 6px 0; }
.widget-md :deep(table) { border-collapse: collapse; margin: 8px 0; width: 100%; }
.widget-md :deep(th), .widget-md :deep(td) { border: 1px solid #dcdfe6; padding: 4px 8px; text-align: left; }
.widget-md :deep(th) { background: #f5f7fa; }
.widget-md :deep(code) { background: #f5f7fa; padding: 1px 4px; border-radius: 3px; }
</style>
