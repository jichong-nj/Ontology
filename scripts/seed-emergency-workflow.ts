import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Pool } from 'pg';
import { WorkflowRepository } from '@ontology/workflow-builder';

const here = dirname(fileURLToPath(import.meta.url));
const def = JSON.parse(readFileSync(join(here, 'emergency-full-flow.json'), 'utf8'));
const pool = new Pool({ connectionString: process.env.DATABASE_URL || 'postgresql://ontology:ontology@localhost:5432/ontology' });
const repo = new WorkflowRepository(pool);

try {
  const existing = await repo.get(def.apiName);
  if (existing) {
    console.log(`[workflow] 已存在: ${def.apiName} (v${existing.version})`);
  } else {
    await repo.create({ ...def, status: 'draft', version: 1 });
    const v = await repo.publish(def.apiName);
    console.log(`[workflow] 已创建并发布: ${def.apiName} v${v.version}`);
  }
} finally {
  await pool.end();
}
