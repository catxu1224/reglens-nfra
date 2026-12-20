import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createPool, migrate } from '../server/db.mjs';

const tables = {
  reg_knowledge_nodes: 'SELECT * FROM reg_knowledge_nodes WHERE id IN (SELECT id FROM transfer_ids) ORDER BY id',
  regwiki_corpus_text: 'SELECT * FROM regwiki_corpus_text WHERE node_id IN (SELECT id FROM transfer_ids) ORDER BY node_id',
  regwiki_versions: 'SELECT * FROM regwiki_versions WHERE node_id IN (SELECT id FROM transfer_ids) ORDER BY node_id, version',
  regwiki_drafts: 'SELECT * FROM regwiki_drafts ORDER BY id',
  regwiki_imports: "SELECT * FROM regwiki_imports WHERE status = 'succeeded' ORDER BY id",
  reg_knowledge_edges: 'SELECT * FROM reg_knowledge_edges WHERE source IN (SELECT id FROM transfer_ids) OR target IN (SELECT id FROM transfer_ids) ORDER BY source, target, relation',
  regwiki_corrections: 'SELECT * FROM regwiki_corrections ORDER BY id',
};
const names = Object.keys(tables);
const id = 'regwiki-editorial-v1';
const [action, path] = process.argv.slice(2);
if (!['export', 'import'].includes(action) || !path) throw new Error('Usage: node scripts/regwiki-transfer.mjs <export|import> <private-path>');
const pool = createPool();
if (!pool) throw new Error('Set DATABASE_URL before transferring RegWiki data.');
try {
  if (action === 'import') await migrate(pool);
  const db = await pool.connect();
  let bundle;
  try {
    await db.query(action === 'export' ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    if (action === 'export') {
      // Restrict the private bundle to editorial/workbook data. Repository corpus is seeded separately.
      const authored = `WITH transfer_ids AS (
        SELECT id FROM regwiki_drafts
        UNION SELECT draft_id FROM regwiki_imports WHERE status = 'succeeded' AND draft_id IS NOT NULL
        UNION SELECT node_id FROM regwiki_versions WHERE published_at IS NOT NULL
        UNION SELECT node_id FROM regwiki_corrections
      )`;
      bundle = { format: id, tables: {} };
      for (const [table, sql] of Object.entries(tables)) {
        // Have PostgreSQL serialize bytea and full timestamp precision in its native JSON representation.
        const { rows: [{ items }] } = await db.query(`${authored} SELECT coalesce(json_agg(q), '[]'::json) AS items FROM (${sql}) q`);
        bundle.tables[table] = items;
      }
    } else {
      const compressed = await readFile(path);
      bundle = JSON.parse(gunzipSync(compressed, { maxOutputLength: 200 * 1024 * 1024 }));
      if (bundle.format !== id || Object.keys(bundle.tables || {}).length !== names.length
        || !names.every(table => Array.isArray(bundle.tables[table]))) throw new Error('Invalid RegWiki transfer bundle.');
      await db.query('SELECT pg_advisory_xact_lock(756139275)');
      const sha256 = createHash('sha256').update(compressed).digest('hex');
      const imported = await db.query('INSERT INTO regwiki_private_seed_imports (sha256) VALUES ($1) ON CONFLICT DO NOTHING', [sha256]);
      let inserted = 0;
      for (const table of imported.rowCount ? names : []) {
        const records = bundle.tables[table];
        for (let start = 0; start < records.length; start += table === 'regwiki_imports' ? 1 : 100) {
          const values = records.slice(start, start + (table === 'regwiki_imports' ? 1 : 100));
          const result = await db.query(`INSERT INTO ${table}
            SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)
            ON CONFLICT DO NOTHING`, [JSON.stringify(values)]);
          inserted += result.rowCount;
        }
      }
      await db.query('COMMIT');
      console.log(JSON.stringify({ inserted, sha256, unchanged: !imported.rowCount }));
    }
    if (action === 'export') await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
  if (action === 'export') {
    const compressed = gzipSync(JSON.stringify(bundle));
    await writeFile(path, compressed, { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ bytes: compressed.length, sha256: createHash('sha256').update(compressed).digest('hex'),
      counts: Object.fromEntries(names.map(table => [table, bundle.tables[table].length])) }));
  }
} finally {
  await pool.end();
}
