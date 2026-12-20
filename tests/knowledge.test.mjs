import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createKnowledge, seedKnowledge } from '../server/knowledge.mjs';

const caseId = 'a'.repeat(64);
const regulation = '商业银行资本管理办法';

async function assertSharedGraph(store) {
  const { nodes } = await store.catalog();
  const document = nodes.find(node => node.kind === 'document' && node.title === regulation);
  const metric = nodes.find(node => node.kind === 'metric' && node.title === '资本充足率');
  assert(document && metric);
  const metricGraph = await store.graph(metric.id);
  assert(metricGraph.edges.some(edge => edge.source === metric.id && edge.target === document.id));
  const documentGraph = await store.graph(document.id);
  assert(documentGraph.nodes.some(node => node.kind === 'penalty' && node.id === caseId));
  const caseGraph = await store.graph(caseId);
  assert.deepEqual(caseGraph.edges, [{ source: caseId, target: document.id, relation: '罚单明示引用' }]);
  assert.equal((await store.searchPenalties(regulation))[0].id, caseId);
  assert.deepEqual(await store.searchPenalties(' '), []);
  assert.equal(await store.graph('unknown'), null);
}

test('snapshot graph traces existing knowledge relationships and explicit penalty citations', async () => {
  const store = createKnowledge(null, async () => [
    { source_key: caseId, 文号: '示例处罚', 处罚依据: `依据《${regulation}》`, 发布时间: '2026-10-01' },
    { source_key: 'b'.repeat(64), 文号: '无明示引用', 处罚依据: `参考${regulation}`, 发布时间: '2026-01-01' },
  ]);
  await assertSharedGraph(store);
});

test('PostgreSQL graph and penalty lookup share one database and support repeated seeding', async () => {
  const db = new PGlite();
  try {
    for (const migration of ['001_create_nfra_penalties.sql', '003_create_reg_knowledge.sql', '005_regwiki_editorial.sql']) {
      await db.exec(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const pool = {
      query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }),
    };
    await seedKnowledge(pool);
    await seedKnowledge(pool);
    await db.query(`
      INSERT INTO nfra_penalties
      (source_key, source_row_number, content_hash, institution_sector, legal_basis, published_date)
      VALUES ($1, 1, $1, '银行', $2, '2026-10-01')
    `, [caseId, `依据《${regulation}》`]);
    await assertSharedGraph(createKnowledge(pool));
  } finally {
    await db.close();
  }
});
