import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';

const mountedCorpus = process.env.REGWIKI_CORPUS_DIR;
const packageRoot = mountedCorpus ? new URL('./', pathToFileURL(mountedCorpus.replace(/\/+$/, '') + '/'))
  : new URL('../seeds/regwiki-corpus/', import.meta.url);
export const hasRegWikiCorpus = Boolean(mountedCorpus) || existsSync(new URL('index.json', packageRoot));
const sourceIds = new Set(['nfra', 'pboc', 'safe']);
// Same title and official document number as the existing shared knowledge node.
const existingNodes = new Map([
  ['nfra-853', '26b53b4d-e8a4-44e8-ac56-8eedd38f0a02'],
  ['nfra-502', 'a1496043-79e6-452d-a5df-db471ca02010'],
  ['nfra-516', '9a92fdcd-cc77-4a5f-983e-cfae8868763b'],
  ['pboc-435', '4f5fbf9d-7c26-4c03-a63a-62f570520078'],
]);
const corpusIds = new Map([...existingNodes].map(([corpus, existing]) => [existing, corpus]));
const indexFile = new URL('index.json', packageRoot);
const safeUpdateFile = new URL('safe-202606.json', packageRoot);
let indexPromise;
let safeUpdatePromise;

export function loadCorpusIndex() {
  if (!hasRegWikiCorpus) return Promise.resolve({ sources: [], nodes: [] });
  indexPromise ||= readFile(indexFile, 'utf8').then(JSON.parse);
  return indexPromise;
}

function loadSafeUpdate() {
  if (!hasRegWikiCorpus) return Promise.resolve({ nodes: [], catalogById: new Map(), bodyById: new Map() });
  safeUpdatePromise ||= readFile(safeUpdateFile, 'utf8').then(JSON.parse).then(update => ({
    ...update,
    catalogById: new Map(update.catalog.map(({ id, ...item }) => [id, {
      ...item, as_of: update.as_of, url: update.catalog_url,
    }])),
    bodyById: new Map(update.bodies.map(body => [body.id, body])),
  }));
  return safeUpdatePromise;
}

export async function loadSnapshotNodes(base, corpus) {
  const update = await loadSafeUpdate();
  return withCorpusNodes(base, [...corpus, ...update.nodes]).map(node => {
    const officialCatalog = update.catalogById.get(node.id);
    return officialCatalog ? { ...node, data: { ...node.data, official_catalog: officialCatalog } } : node;
  });
}

export function corpusSourceFile(id) {
  return hasRegWikiCorpus && sourceIds.has(id) ? fileURLToPath(new URL(`${id}.pdf`, packageRoot)) : null;
}

async function* readCorpus(source) {
  const file = createReadStream(new URL(`${source}.jsonl.gz`, packageRoot));
  const gunzip = createGunzip();
  file.once('error', error => gunzip.destroy(error));
  const input = createInterface({ input: file.pipe(gunzip), crlfDelay: Infinity });
  try {
    for await (const line of input) if (line) yield JSON.parse(line);
  } finally {
    file.destroy();
    gunzip.destroy();
  }
}

const bodyCache = new Map();

export function withCorpusNodes(base, corpus) {
  const nodes = new Map(base.map(node => [node.id, node]));
  for (const node of corpus) {
    const id = existingNodes.get(node.id) || node.id;
    nodes.set(id, { ...node, id, data: { ...nodes.get(id)?.data, ...node.data } });
  }
  return [...nodes.values()];
}

export async function readCorpusBody(pool, id) {
  const corpusId = corpusIds.get(id) || id;
  const source = corpusId.split('-', 1)[0];
  if (!sourceIds.has(source)) return null;
  if (pool) {
    const { rows: [record] } = await pool.query(`
      SELECT body FROM regwiki_corpus_text AS t JOIN reg_knowledge_nodes AS n ON n.id = t.node_id
      WHERE t.node_id = $1 AND n.publication_status = 'published'
    `, [id]);
    return record?.body ?? null;
  }
  if (!hasRegWikiCorpus) return null;
  if (id.startsWith('safe-202606-')) return (await loadSafeUpdate()).bodyById.get(id) ?? null;
  if (!bodyCache.has(source)) {
    bodyCache.set(source, (async () => {
      const documents = new Map();
      for await (const body of readCorpus(source)) documents.set(body.id, body);
      return documents;
    })().catch(error => {
      bodyCache.delete(source);
      throw error;
    }));
  }
  return (await bodyCache.get(source)).get(corpusId) ?? null;
}

async function verifyFile(source) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(corpusSourceFile(source.id))) hash.update(chunk);
  if (hash.digest('hex') !== source.sha256) throw new Error(`RegWiki PDF checksum mismatch: ${source.id}`);
}

export async function checkCorpus() {
  const { sources, nodes } = await loadCorpusIndex();
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (sources.length !== 3 || new Set(sources.map(s => s.id)).size !== 3 || nodes.length !== byId.size) {
    throw new Error('Invalid RegWiki corpus index.');
  }
  for (const source of sources) {
    if (!sourceIds.has(source.id)) throw new Error(`Invalid RegWiki source: ${source.id}`);
    await verifyFile(source);
    let count = 0;
    const seen = new Set();
    for await (const body of readCorpus(source.id)) {
      const node = byId.get(body.id);
      if (!node || node.data.source_id !== source.id || seen.has(body.id)) throw new Error(`Invalid RegWiki corpus ID: ${body.id}`);
      if (Boolean(body.pages.length) !== node.data.body_available || body.pages.some(p => p.page < node.data.source_page_start || p.page > node.data.source_page_end || p.page > source.page_count)
        || body.sections.some(section => !body.pages.some(page => page.page === section.page))) {
        throw new Error(`Invalid RegWiki corpus page references: ${body.id}`);
      }
      seen.add(body.id);
      count++;
    }
    if (count !== source.document_count) throw new Error(`Incomplete RegWiki corpus: ${source.id}`);
  }
  if (sources.reduce((sum, source) => sum + source.document_count, 0) !== nodes.length) throw new Error('Incomplete RegWiki corpus index.');
  const update = await loadSafeUpdate();
  const existingSafeIds = new Set(nodes.filter(node => node.data.regulator === 'safe').map(node => node.id));
  const addedSafeIds = new Set(update.nodes.map(node => node.id));
  if (update.catalog.length !== 168 || update.catalogById.size !== 168
    || update.catalog.some((row, index) => row.number !== index + 1 || !existingSafeIds.has(row.id) && !addedSafeIds.has(row.id))
    || addedSafeIds.size !== update.nodes.length || update.bodyById.size !== addedSafeIds.size
    || update.nodes.some(node => !update.catalogById.has(node.id) || !update.bodyById.get(node.id)?.text)) {
    throw new Error('Invalid 2026-06 SAFE catalog update.');
  }
  return sources.map(({ id, document_count }) => ({
    id, document_count: document_count + (id === 'safe' ? update.nodes.length : 0),
  }));
}

export async function seedCorpus(pool) {
  const checksum = createHash('sha256').update(await readFile(indexFile)).update(await readFile(safeUpdateFile)).digest('hex');
  const { nodes: rawNodes, sources } = await loadCorpusIndex();
  const update = await loadSafeUpdate();
  const nodes = await loadSnapshotNodes([], rawNodes);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(756139274)');
    if ((await db.query('SELECT 1 FROM regwiki_corpus_imports WHERE checksum = $1', [checksum])).rows.length) {
      await db.query('COMMIT');
      return { unchanged: true, documents: nodes.length };
    }
    await checkCorpus();
    await db.query(`
      INSERT INTO reg_knowledge_nodes (id, kind, title, data)
      SELECT id, kind, title, data FROM jsonb_to_recordset($1::jsonb) AS n(id text, kind text, title text, data jsonb)
      ON CONFLICT (id) DO NOTHING
    `, [JSON.stringify(nodes)]);
    await db.query(`
      UPDATE reg_knowledge_nodes AS existing SET data = existing.data || seed.data
      FROM jsonb_to_recordset($1::jsonb) AS seed(id text, title text, data jsonb)
      WHERE existing.id = seed.id AND existing.title = seed.title AND NOT existing.data ? 'source_id'
        AND existing.publication_status = 'published'
        AND NOT EXISTS (SELECT 1 FROM regwiki_versions WHERE node_id = existing.id)
        AND NOT EXISTS (SELECT 1 FROM regwiki_drafts WHERE id = existing.id)
    `, [JSON.stringify(nodes.filter(node => corpusIds.has(node.id)))]);
    await db.query(`
      UPDATE reg_knowledge_nodes AS node SET data = node.data || jsonb_build_object('official_catalog', entry.catalog)
      FROM jsonb_to_recordset($1::jsonb) AS entry(id text, catalog jsonb)
      WHERE node.id = entry.id AND node.data->'official_catalog' IS DISTINCT FROM entry.catalog
    `, [JSON.stringify([...update.catalogById].map(([id, catalog]) => ({ id, catalog })))]);
    await db.query(`
      INSERT INTO regwiki_versions (node_id, version, title, data, published_at)
      SELECT id, 1, title, data, NULL FROM jsonb_to_recordset($1::jsonb) AS n(id text, title text, data jsonb)
      ON CONFLICT DO NOTHING
    `, [JSON.stringify(nodes)]);
    async function writeBodies(batch) {
      if (!batch.length) return;
      await db.query(`
        INSERT INTO regwiki_corpus_text (node_id, body)
        SELECT value->>'id', value FROM jsonb_array_elements($1::jsonb)
        ON CONFLICT (node_id) DO NOTHING
      `, [JSON.stringify(batch)]);
    }
    for (const source of sources) {
      let batch = [];
      for await (const body of readCorpus(source.id)) {
        batch.push({ ...body, id: existingNodes.get(body.id) || body.id });
        if (batch.length === 30) {
          await writeBodies(batch);
          batch = [];
        }
      }
      await writeBodies(batch);
    }
    await writeBodies(update.bodies);
    await db.query('INSERT INTO regwiki_corpus_imports (checksum) VALUES ($1)', [checksum]);
    await db.query('COMMIT');
    return { unchanged: false, documents: nodes.length };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}
