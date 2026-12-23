// Seed/re-sync the World Cup sample application built through the generic Apps
// framework. Safe to rerun: the app is matched by name and updated.
import { Pool } from 'pg';
import { ApplicationService } from '@ontology/ontology-core';

const META_URL = process.env.META_DATABASE_URL || 'postgresql://ontology:ontology@localhost:5432/ontology';
const pool = new Pool({ connectionString: META_URL });
const service = new ApplicationService(pool);

const worldCupApp = {
  name: 'World Cup 情景分析（示例应用）',
  description: '启用 Scenario 的示例应用：对象列表读取场景状态，动作生成 Step，函数读取场景。',
  definition: {
    version: 1,
    scenarioEnabled: true,
    pages: [{
      id: 'page-fixtures', name: '赛程与推演', widgets: [
        { id: 'w-wc-md', type: 'markdown', title: '', width: 'full', config: { content: '# World Cup Scenario\n在运行时顶部选择 Scenario / Step；对象列表、函数与动作都会使用当前 Scenario。' } },
        { id: 'w-wc-table', type: 'object-table', title: '赛程 Fixture', width: 'full', config: { objectType: 'Fixture', columns: ['groupName', 'fixtureId', 'homeTeamId', 'awayTeamId', 'homeScore', 'awayScore'], filter: [], pageSize: 100 } },
        { id: 'w-wc-action', type: 'action', title: '预测剩余比赛（seed 2026）', width: 'half', config: { actionApiName: 'predictRemainingFixtures', args: { seed: 2026 } } },
        { id: 'w-wc-metric', type: 'metric', title: 'Fixtures', width: 'half', config: { objectType: 'Fixture', aggregation: 'count', property: '', filter: [] } },
        { id: 'w-wc-fn', type: 'function', title: '世界杯排名函数输出', width: 'full', config: { functionApiName: 'computeWorldCupStandings', args: {} } },
      ],
    }],
  },
};

async function ensureApp(def: { name: string; description: string; definition: any }) {
  const all = await service.list();
  const existing = all.find((a) => a.name === def.name);
  let app;
  if (existing) {
    app = await service.update(existing.id, { description: def.description, definition: def.definition });
    console.log(`[sample-apps] 已更新: ${def.name}`);
  } else {
    app = await service.create({ name: def.name, description: def.description, definition: def.definition });
    console.log(`[sample-apps] 已创建: ${def.name}`);
  }
  await service.publish(app.id);
  console.log(`[sample-apps] 已发布: ${def.name} (${app.id})`);
}

try {
  await ensureApp(worldCupApp);
  console.log('[sample-apps] 完成');
} finally {
  await pool.end();
}
