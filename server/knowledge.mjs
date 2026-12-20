import { readFile } from 'node:fs/promises';
import { loadCorpusIndex, loadSnapshotNodes } from './regwiki-corpus.mjs';

const seedPath = new URL('../seeds/reg-knowledge.json', import.meta.url);
const loadSeed = () => readFile(seedPath, 'utf8').then(JSON.parse);

export async function seedKnowledge(pool) {
  const { nodes, edges } = await loadSeed();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      INSERT INTO reg_knowledge_nodes (id, kind, title, data)
      SELECT id, kind, title, data
      FROM jsonb_to_recordset($1::jsonb) AS node(id text, kind text, title text, data jsonb)
      ON CONFLICT (id) DO NOTHING
    `, [JSON.stringify(nodes)]);
    await client.query(`
      INSERT INTO reg_knowledge_edges (source, target, relation)
      SELECT source, target, relation
      FROM jsonb_to_recordset($1::jsonb) AS edge(source text, target text, relation text)
      ON CONFLICT DO NOTHING
    `, [JSON.stringify(edges)]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function createKnowledge(pool, seedPenalties) {
  let snapshot;
  async function catalog() {
    if (!pool) {
      return (snapshot ||= Promise.all([loadSeed(), loadCorpusIndex()]).then(async ([base, corpus]) => ({
        nodes: await loadSnapshotNodes(base.nodes, corpus.nodes), edges: base.edges,
      })));
    }
    return {
      nodes: (await pool.query(`SELECT id, kind, title, data FROM reg_knowledge_nodes WHERE publication_status = 'published' ORDER BY kind, title, id`)).rows,
      edges: (await pool.query('SELECT source, target, relation FROM reg_knowledge_edges ORDER BY source, target, relation')).rows,
    };
  }

  function seedCase(row) {
    return { id: row.source_key, title: row['文号'], basis: row['处罚依据'], date: row['发布时间'] };
  }

  const caseFields = 'source_key AS id, decision_no AS title, legal_basis AS basis, published_date::text AS date';
  async function penalty(id) {
    if (pool) return (await pool.query(`SELECT ${caseFields} FROM nfra_penalties WHERE source_key = $1`, [id])).rows[0];
    const row = (await seedPenalties()).find(item => item.source_key === id);
    return row && seedCase(row);
  }

  async function citingCases(title) {
    const reference = `《${title}》`;
    if (pool) {
      return (await pool.query(`
        SELECT ${caseFields} FROM nfra_penalties
        WHERE strpos(legal_basis, $1) > 0
        ORDER BY published_date DESC, source_key LIMIT 12
      `, [reference])).rows;
    }
    return (await seedPenalties()).map(seedCase)
      .filter(row => row.basis?.includes(reference))
      .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
      .slice(0, 12);
  }

  function caseNode(row) {
    return { id: row.id, kind: 'penalty', title: row.title || '行政处罚记录', data: { publish_date: row.date, basis: row.basis } };
  }

  async function searchPenalties(query) {
    const term = query.trim().toLowerCase().slice(0, 120);
    if (!term) return [];
    if (pool) {
      const { rows } = await pool.query(`
        SELECT ${caseFields} FROM nfra_penalties
        WHERE strpos(lower(concat_ws(' ', decision_no, company, violation, legal_basis)), $1) > 0
        ORDER BY published_date DESC, source_key LIMIT 12
      `, [term]);
      return rows.map(caseNode);
    }
    return (await seedPenalties()).filter(row => [row['文号'], row['被处罚单位（公司）'],
      row['违法违规事实'], row['处罚依据']].join(' ').toLowerCase().includes(term))
      .map(seedCase).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
      .slice(0, 12).map(caseNode);
  }

  async function graph(id) {
    const { nodes, edges } = await catalog();
    const byId = new Map(nodes.map(node => [node.id, node]));
    const selected = byId.get(id);
    if (selected) {
      const links = edges.filter(edge => (edge.source === id || edge.target === id)
        && byId.has(edge.source) && byId.has(edge.target));
      const relatedIds = new Set(links.map(edge => edge.source === id ? edge.target : edge.source));
      const related = [...relatedIds].map(key => byId.get(key));
      if (selected.kind === 'document') {
        for (const row of await citingCases(selected.title)) {
          related.push(caseNode(row));
          links.push({ source: row.id, target: id, relation: '罚单明示引用' });
        }
      }
      return { focus: id, nodes: [selected, ...related], edges: links };
    }
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    const row = await penalty(id);
    if (!row) return null;
    const matched = nodes.filter(node => node.kind === 'document' && row.basis?.includes(`《${node.title}》`));
    return {
      focus: id,
      nodes: [caseNode(row), ...matched],
      edges: matched.map(node => ({ source: id, target: node.id, relation: '罚单明示引用' })),
    };
  }

  return { catalog, graph, searchPenalties };
}
