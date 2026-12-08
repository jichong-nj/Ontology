#!/usr/bin/env tsx
/**
 * 批量同步所有对象类型的实例
 * 用法: npm run sync:all 或 tsx scripts/sync-all-types.ts
 */

import { Pool } from 'pg';

const META_URL = process.env.META_DATABASE_URL || 'postgresql://ontology:ontology@localhost:5432/ontology';

async function main() {
  const pool = new Pool({ connectionString: META_URL });
  
  try {
    // 获取所有对象类型
    const { rows: types } = await pool.query(
      `SELECT api_name, display_name, source_table, source_connection_id 
       FROM object_type 
       WHERE source_table IS NOT NULL 
       ORDER BY api_name`
    );
    
    console.log(`找到 ${types.length} 个绑定了数据源的对象类型\n`);
    
    if (types.length === 0) {
      console.log('没有需要同步的对象类型');
      return;
    }
    
    // 获取数据源连接信息
    const { rows: conns } = await pool.query('SELECT id, connection_meta FROM source_connection');
    const connMap = new Map(conns.map(c => [c.id, c.connection_meta]));
    
    for (const type of types) {
      const conn = connMap.get(type.source_connection_id);
      const schema = conn?.schema || 'public';
      
      console.log(`同步 ${type.api_name} (${type.display_name})...`);
      console.log(`  源表：${type.source_table}, schema: ${schema}`);
      
      try {
        const response = await fetch(`http://localhost:4000/api/s2/object-types/${type.api_name}/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schema }),
        });
        
        const result = await response.json() as any;
        
        if (result.ok) {
          console.log(`  ✅ 成功：读取 ${result.read} 条，写入 ${result.written} 条，跳过 ${result.skipped} 条\n`);
        } else {
          console.log(`  ❌ 失败：${result.error}\n`);
        }
      } catch (e: any) {
        console.log(`  ❌ 错误：${e.message}\n`);
      }
    }
    
    console.log('同步完成！');
    
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});