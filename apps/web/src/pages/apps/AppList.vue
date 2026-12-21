<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage, ElMessageBox } from 'element-plus';
import { apps } from '@/api';
import type { ApplicationDTO } from '@/api';

const router = useRouter();
const list = ref<ApplicationDTO[]>([]);
const loading = ref(false);
const dialog = ref(false);
const saving = ref(false);
const form = ref({ name: '', description: '' });

function fmt(v?: string) {
  if (!v) return '—';
  return new Date(v).toLocaleString('zh-CN', { hour12: false });
}

async function load() {
  loading.value = true;
  try { list.value = await apps.list(); }
  catch (e: any) { ElMessage.error(e?.response?.data?.error || e.message || '加载失败'); }
  finally { loading.value = false; }
}

async function create() {
  if (!form.value.name.trim()) return ElMessage.warning('请填写应用名称');
  saving.value = true;
  try {
    const app = await apps.create({ name: form.value.name.trim(), description: form.value.description });
    dialog.value = false;
    form.value = { name: '', description: '' };
    ElMessage.success('应用已创建，进入 Builder 配置页面和组件');
    await router.push(`/apps/${encodeURIComponent(app.id)}/builder`);
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '创建失败');
  } finally { saving.value = false; }
}

async function remove(app: ApplicationDTO) {
  try {
    await ElMessageBox.confirm(`删除应用「${app.name}」？应用定义会一并删除，已生成的 Scenario 不受影响。`, '删除应用', { type: 'warning' });
  } catch { return; }
  try {
    await apps.remove(app.id);
    ElMessage.success('已删除');
    await load();
  } catch (e: any) {
    ElMessage.error(e?.response?.data?.error || e.message || '删除失败');
  }
}

function openBuilder(app: ApplicationDTO) {
  router.push(`/apps/${encodeURIComponent(app.id)}/builder`);
}
function openRun(app: ApplicationDTO, preview = false) {
  const base = router.resolve({ path: `/apps/${encodeURIComponent(app.id)}/run`, query: preview ? { preview: '1' } : {} }).href;
  window.open(base, '_blank');
}

onMounted(load);
</script>

<template>
  <div class="apps-page">
    <div class="page-head">
      <div>
        <h2>Apps</h2>
        <p class="sub">用页面 + 组件低代码搭建业务应用：绑定 Ontology 对象、指标、函数和 Action。启用 Scenario 后，运行时可切换场景并写入 Step。</p>
      </div>
      <div class="head-actions">
        <el-button :loading="loading" @click="load">刷新</el-button>
        <el-button type="primary" @click="dialog = true">新建应用</el-button>
      </div>
    </div>

    <el-empty v-if="!loading && !list.length" description="还没有应用。新建一个，在 Builder 里添加页面和组件。">
      <el-button type="primary" @click="dialog = true">新建应用</el-button>
    </el-empty>

    <div v-else class="app-grid" v-loading="loading">
      <el-card v-for="app in list" :key="app.id" class="app-card" shadow="hover">
        <div class="card-top">
          <div class="app-name">{{ app.name }}</div>
          <el-tag :type="app.status === 'published' ? (app.hasUnpublishedChanges ? 'warning' : 'success') : 'info'" size="small">{{ app.status === 'published' ? (app.hasUnpublishedChanges ? '有未发布修改' : '已发布') : '草稿' }}</el-tag>
        </div>
        <div class="app-desc">{{ app.description || '暂无描述' }}</div>
        <div class="app-meta">
          <span>更新于 {{ fmt(app.updatedAt) }}</span>
          <el-tag v-if="app.definition?.scenarioEnabled" type="warning" size="small">Scenario</el-tag>
          <el-tag size="small" type="info">{{ app.definition?.pages?.length ?? 0 }} 页</el-tag>
        </div>
        <div class="card-actions">
          <el-button size="small" type="primary" @click="openBuilder(app)">编辑 Builder</el-button>
          <el-button size="small" @click="openRun(app, true)">预览</el-button>
          <el-button size="small" type="success" :disabled="app.status !== 'published'" @click="openRun(app)">运行</el-button>
          <el-button size="small" type="danger" @click="remove(app)">删除</el-button>
        </div>
      </el-card>
    </div>

    <el-dialog v-model="dialog" title="新建应用" width="480px">
      <el-form label-width="80px">
        <el-form-item label="应用名称"><el-input v-model="form.name" placeholder="例如：保密业务看板" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="form.description" type="textarea" :rows="3" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="create">创建并进入 Builder</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.apps-page { padding: 16px 20px 40px; }
.page-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; margin-bottom: 16px; }
.page-head h2 { margin: 0 0 6px; }
.sub { margin: 0; color: #606266; max-width: 900px; line-height: 1.6; }
.head-actions { display: flex; gap: 8px; }
.app-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 14px; }
.app-card :deep(.el-card__body) { padding: 14px; }
.card-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.app-name { font-weight: 700; font-size: 16px; }
.app-desc { color: #606266; margin: 8px 0; min-height: 22px; line-height: 1.5; }
.app-meta { display: flex; gap: 8px; align-items: center; color: #909399; font-size: 12px; flex-wrap: wrap; }
.card-actions { display: flex; gap: 6px; margin-top: 14px; flex-wrap: wrap; }
</style>
