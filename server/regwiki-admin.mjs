import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { indexRegWikiImport, parseUpload } from './regwiki-parser.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import express from 'express';
import { reportingDirectoryById, reportingFileTagNames } from '../reporting-directories.mjs';

const renderPage = promisify(execFile);
let activeRenders = 0;

// Keep original files behind the existing grant. Only rasterize one published page per request.
async function pdfPage(file, page, res) {
  requireCondition(/^[1-9]\d{0,2}$/.test(page) && Number(page) <= Math.min(150, file.summary?.pages || 150),
    400, '页码超出范围。');
  requireCondition(activeRenders < 3, 429, '预览繁忙，请稍后重试。');
  activeRenders++;
  try {
    const job = renderPage('pdftoppm', ['-singlefile', '-f', page, '-l', page, '-scale-to', '2300',
      '-jpeg', '-jpegopt', 'quality=92', '-'], { encoding: 'buffer', timeout: 15000, maxBuffer: 10 * 1024 * 1024 });
    job.child.stdin.on('error', () => {});
    job.child.stdin.end(file.source);
    const { stdout } = await job;
    if (stdout[0] !== 255 || stdout[1] !== 216) throw new Error();
    return res.set('X-Content-Type-Options', 'nosniff').type('image/jpeg').send(stdout);
  } catch {
    return res.status(422).json({ error: '此页暂时无法渲染。' });
  } finally {
    activeRenders--;
  }
}

const kinds = new Set(['document', 'system', 'report', 'metric', 'term', 'constraint', 'framework', 'quality', 'annual', 'institution', 'topic']);
const correctionCategories = new Set(['内容错误', '资料过期', '来源错误', '补充建议']);
const correctionTransitions = {
  pending: ['processing', 'resolved', 'rejected'],
  processing: ['resolved', 'rejected'],
};

class EditorialError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function requireCondition(condition, status, message) {
  if (!condition) throw new EditorialError(status, message);
}

const digest = value => createHash('sha256').update(value).digest();
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const validId = id => /^[a-zA-Z0-9-]{1,80}$/.test(id);
const acceptableUrl = value => !value || URL.canParse(value) && ['http:', 'https:'].includes(new URL(value).protocol);
const importKinds = { txt: 'document', pdf: 'document', docx: 'document', xlsx: 'report' };

function validateDirectory(directory) {
  requireCondition(reportingDirectoryById.has(directory), 400, '请选择有效的报送体系目录。');
}

function validateReportingTags(tags) {
  requireCondition(Array.isArray(tags) && tags.every(tag => reportingFileTagNames.has(tag))
    && new Set(tags).size === tags.length, 400, '请选择有效的报送资料标签，同一标签只能选一次。');
}

function validateData(data) {
  requireCondition(data && typeof data === 'object' && !Array.isArray(data), 400, '资料内容须为 JSON 对象。');
  if (data.reporting_directory != null) validateDirectory(data.reporting_directory);
  if (data.reporting_tags != null) validateReportingTags(data.reporting_tags);
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const arrayOf = (key, validate) => data[key] == null || Array.isArray(data[key]) && data[key].every(validate);
  const str = value => typeof value === 'string';
  const validSource = value => value == null || str(value) && acceptableUrl(value);
  requireCondition(object(data)
    && validSource(data.source_url)
    && arrayOf('versions', v => object(v) && str(v.version_no) && validSource(v.source_url))
    && arrayOf('explanations', v => object(v) && str(v.question) && str(v.answer))
    && arrayOf('domains', v => Array.isArray(v) && str(v[0]) && Array.isArray(v[1]) && v[1].every(str))
    && arrayOf('levels', v => Array.isArray(v) && v.length === 3 && v.every(str))
    && ['forms', 'fields', 'rules'].every(key => arrayOf(key, object)),
  400, '资料结构有误，请检查版本、释疑、表单、字段、规则及来源链接。');
}

function requireTaggedDirectory(directory, tags) {
  requireCondition(!tags?.length || reportingDirectoryById.has(directory), 400, '已选择报送资料标签，请先选择报送体系目录。');
}

async function validateForReview(db, draft) {
  const { kind, data } = draft;
  const present = key => typeof data[key] === 'string' && data[key].trim();
  const missing = {
    document: !present('summary') && !present('plain_text') && '请补充制度摘要或正文。',
    metric: !(present('code') && present('definition')) && '请补充指标编码和定义。',
    term: !present('definition') && '请补充术语定义。',
  }[kind];
  requireCondition(!missing, 400, missing);
  if (kind === 'report' && !present('code')) {
    const { rows } = await db.query(`SELECT 1 FROM regwiki_imports
      WHERE draft_id = $1 AND status = 'succeeded' AND summary ? 'sheets' LIMIT 1`, [draft.id]);
    requireCondition(rows.length, 400, '请填写报表编码。');
  }
}

async function transaction(pool, work) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

async function audit(db, id, actor, action) {
  await db.query('INSERT INTO regwiki_audit (resource_id, actor, action) VALUES ($1, $2, $3)', [id, actor, action]);
}

async function loadNode(db, id) {
  return (await db.query('SELECT id, kind, title, data, publication_status AS status FROM reg_knowledge_nodes WHERE id = $1', [id])).rows[0];
}

async function loadDraft(db, id) {
  return (await db.query('SELECT * FROM regwiki_drafts WHERE id = $1', [id])).rows[0];
}

function validateRevision(draft, supplied) {
  requireCondition(draft.revision === supplied, 409, '稿件已更新，请刷新后重试。');
}

async function publish(db, id, draft, previous) {
  if (previous) {
    await db.query(`
      INSERT INTO regwiki_versions (node_id, version, title, data, published_at) VALUES ($1, 1, $2, $3, NULL)
      ON CONFLICT DO NOTHING
    `, [id, previous.title, previous.data]);
  }
  await db.query(`
    INSERT INTO reg_knowledge_nodes (id, kind, title, data) VALUES ($1, $2, $3, $4)
    ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, data = EXCLUDED.data, publication_status = 'published'
  `, [id, draft.kind, draft.title, draft.data]);
  const { rows: [version] } = await db.query(`
    INSERT INTO regwiki_versions (node_id, version, title, data)
    SELECT $1, COALESCE(max(version), 0) + 1, $2, $3 FROM regwiki_versions WHERE node_id = $1
    RETURNING version
  `, [id, draft.title, draft.data]);
  await db.query('DELETE FROM regwiki_drafts WHERE id = $1', [id]);
  return version;
}

const bundledScopes = new Set(['source-nfra', 'source-pboc', 'source-safe']);

export async function allowOriginalDownload(pool, req, scope) {
  const access = /^Bearer ([a-f0-9]{64})$/.exec(req.get('Authorization') || '');
  if (!pool || !access) return false;
  const { rows } = await pool.query(`SELECT 1 FROM regwiki_download_grants
    WHERE token_hash = $1 AND file_scope = $2 AND expires_at > now()`, [digest(access[1]).toString('hex'), scope]);
  return Boolean(rows.length);
}

export function createRegWikiRouter(pool, { adminKey = process.env.REGWIKI_ADMIN_KEY } = {}) {
  const router = express.Router();
  const expected = adminKey ? digest(adminKey) : null;
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/status', (_req, res) => res.json({ database: Boolean(pool), adminConfigured: Boolean(expected) }));
  router.post('/corrections', async (req, res) => {
    requireCondition(pool, 503, '连接共享数据库后可提交纠错。');
    const { nodeId, category } = req.body || {};
    const description = text(req.body?.description, 3000);
    const source = text(req.body?.source, 1000);
    requireCondition(typeof nodeId === 'string' && validId(nodeId) && correctionCategories.has(category) && description && acceptableUrl(source), 400, '请填写有效的纠错类别、说明和来源。');
    const id = randomUUID();
    const inserted = await pool.query(`
      INSERT INTO regwiki_corrections (id, node_id, resource_title, category, description, source_url)
      SELECT $1, id, title, $3, $4, $5 FROM reg_knowledge_nodes WHERE id = $2 AND publication_status = 'published'
      RETURNING id, status
    `, [id, nodeId, category, description, source]);
    requireCondition(inserted.rows.length, 404, '未找到已发布资料。');
    res.status(201).json(inserted.rows[0]);
  });

  async function serveFile(req, res) {
    const { id, action } = req.params;
    if (!pool || !validId(id) || (action && !['preview', 'download', 'original', 'page'].includes(action))) return res.sendStatus(404);
    if (['original', 'download'].includes(action)) {
      requireCondition(await allowOriginalDownload(pool, req, id), 403, '下载原件需要管理员授权。');
    }
    const { rows: [file] } = await pool.query(`
      SELECT i.filename, i.summary, n.title${action ? ', i.source' : ''}
      FROM regwiki_imports i JOIN reg_knowledge_nodes n ON n.id = i.draft_id
      WHERE n.id = $1 AND n.publication_status = 'published' AND i.status = 'succeeded'
      ORDER BY i.created_at DESC LIMIT 1`, [id]);
    if (!file || (req.method === 'POST' && action !== 'preview')) return res.sendStatus(404);
    const format = file.filename.split('.').at(-1).toLowerCase();
    if (!Object.hasOwn(importKinds, format)) return res.sendStatus(404);
    if (!action) return res.json({ filename: file.filename, title: file.title, format,
      pageCount: format === 'pdf' ? file.summary?.pages : undefined });
    if (action === 'page') {
      if (format !== 'pdf' || typeof req.query.page !== 'string') return res.sendStatus(404);
      return pdfPage(file, req.query.page, res);
    }
    if (action === 'original') {
      if (format !== 'pdf') return res.sendStatus(404);
      return res.set('X-Content-Type-Options', 'nosniff').set('Content-Security-Policy', "sandbox; default-src 'none'")
        .type('application/pdf').send(file.source);
    }
    if (action === 'download') return res.set('X-Content-Type-Options', 'nosniff').attachment(file.filename)
      .type('application/octet-stream').send(file.source);
    const input = req.method === 'POST' ? req.body || {} : req.query;
    const integer = (key, limit) => ['string', 'number'].includes(typeof input[key])
      && /^\d+$/.test(input[key]) ? Math.min(Number(input[key]), limit) : 0;
    const filters = input.filters ?? [];
    requireCondition(Array.isArray(filters) && filters.length <= 40 && filters.every(filter =>
      filter && Number.isInteger(filter.column) && filter.column > 0 && filter.column <= 16384
      && (filter.contains == null || typeof filter.contains === 'string' && filter.contains.length <= 100)
      && (filter.values == null || Array.isArray(filter.values) && filter.values.length <= 120
        && filter.values.every(value => typeof value === 'string' && value.length <= 440))),
    400, '列筛选条件有误。');
    try {
      const content = await parseUpload(file.source, format, {
        sheet: integer('sheet', 10000), offset: integer('offset', 1048576),
        column: integer('column', 16383), filterColumn: integer('filterColumn', 16384),
        continuous: format === 'pdf' && input.continuous === '1', page: integer('page', 150), q: text(input.q, 100),
        facetColumn: integer('facetColumn', 16384), facetQuery: text(input.facetQuery, 100), filters,
      });
      return res.json(content);
    } catch (error) {
      return res.status(422).json({ error: error.message });
    }
  }

  router.get('/files/:id{/:action}', serveFile);
  router.post('/files/:id/:action', serveFile);

  router.get('/workbooks/:id{/:file}', async (req, res) => {
    const { id, file } = req.params;
    if (!pool || !validId(id) || (file && file !== 'download')) return res.sendStatus(404);
    if (file) requireCondition(await allowOriginalDownload(pool, req, id), 403, '下载原件需要管理员授权。');
    const { rows: [workbook] } = await pool.query(`
      SELECT i.filename, i.summary${file ? ', i.source' : ''}
      FROM regwiki_imports i JOIN reg_knowledge_nodes n ON n.id = i.draft_id
      WHERE n.id = $1 AND n.kind = 'report' AND n.publication_status = 'published'
        AND i.status = 'succeeded' AND i.summary ? 'sheets'
      ORDER BY i.created_at DESC LIMIT 1`, [id]);
    if (!workbook) return res.sendStatus(404);
    if (!file) return res.json({ filename: workbook.filename, ...workbook.summary });
    return res.set('X-Content-Type-Options', 'nosniff').attachment(workbook.filename).type('application/octet-stream').send(workbook.source);
  });

  router.use('/admin', (req, _res, next) => {
    requireCondition(pool && expected, 503, '请配置共享数据库和后台管理密钥。');
    const key = req.get('Authorization') || '';
    requireCondition(key.startsWith('Bearer ') && timingSafeEqual(digest(key.slice(7)), expected), 401, '后台管理密钥无效。');
    next();
  });

  router.post('/admin/download-grants', async (req, res) => {
    const scope = req.body?.scope;
    requireCondition(typeof scope === 'string' && validId(scope), 400, '请选择需授权的文件。');
    if (bundledScopes.has(scope)) {
      requireCondition(process.env.REGWIKI_SOURCE_DOWNLOADS === '1', 404, '此汇编原件未启用下载。');
    } else {
      const { rows } = await pool.query(`SELECT 1 FROM regwiki_imports i
        JOIN reg_knowledge_nodes n ON n.id = i.draft_id
        WHERE n.id = $1 AND n.publication_status = 'published' AND i.status = 'succeeded'`, [scope]);
      requireCondition(rows.length, 404, '只有已发布的文件可签发下载授权。');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = await transaction(pool, async db => {
      await db.query('DELETE FROM regwiki_download_grants WHERE expires_at <= now()');
      const { rows } = await db.query(`INSERT INTO regwiki_download_grants (token_hash, file_scope, expires_at)
        VALUES ($1, $2, now() + interval '24 hours') RETURNING expires_at`, [digest(token).toString('hex'), scope]);
      await audit(db, scope, 'admin', 'download_grant');
      return rows[0].expires_at;
    });
    res.status(201).json({ token, expiresAt });
  });

  router.get('/admin/content', async (req, res) => {
    const kind = typeof req.query.kind === 'string' && kinds.has(req.query.kind) ? req.query.kind : null;
    const { rows } = await pool.query(`
      SELECT coalesce(d.id, n.id) AS id, coalesce(d.kind, n.kind) AS kind,
             coalesce(d.title, n.title) AS title, coalesce(d.status, n.publication_status) AS status,
             d.revision, n.publication_status AS live_status
      FROM reg_knowledge_nodes n FULL OUTER JOIN regwiki_drafts d ON d.id = n.id
      WHERE $1::text IS NULL OR coalesce(d.kind, n.kind) = $1
      ORDER BY d.updated_at DESC NULLS LAST, coalesce(d.title, n.title), coalesce(d.id, n.id)
    `, [kind]);
    res.json({ items: rows });
  });

  router.get('/admin/content/:id', async (req, res) => {
    const { id } = req.params;
    const draft = await loadDraft(pool, id);
    const previous = await loadNode(pool, id);
    requireCondition(draft || previous, 404, '未找到资料。');
    const { rows: versions } = await pool.query('SELECT version, title, data, published_at FROM regwiki_versions WHERE node_id = $1 ORDER BY version DESC', [id]);
    const originalAvailable = previous?.status === 'published' && (await pool.query(
      "SELECT 1 FROM regwiki_imports WHERE draft_id = $1 AND status = 'succeeded' LIMIT 1", [id]
    )).rows.length > 0;
    res.json({ item: draft || previous, previous, versions, originalAvailable });
  });

  router.post('/admin/content', async (req, res) => {
    const { kind } = req.body || {};
    const title = text(req.body?.title, 250);
    requireCondition(kinds.has(kind) && title, 400, '请填写资料类型和标题。');
    const id = randomUUID();
    await transaction(pool, async db => {
      await db.query("INSERT INTO regwiki_drafts (id, kind, title, data) VALUES ($1, $2, $3, '{}')", [id, kind, title]);
      await audit(db, id, 'admin', 'create_draft');
    });
    res.status(201).json({ id });
  });

  router.patch('/admin/content/:id', async (req, res) => {
    const { id } = req.params;
    const { title: rawTitle, data, revision } = req.body || {};
    const title = text(rawTitle, 250);
    requireCondition(validId(id) && title && data && typeof data === 'object' && !Array.isArray(data), 400, '请输入标题和 JSON 对象资料。');
    validateData(data);
    await transaction(pool, async db => {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
      const draft = await loadDraft(db, id);
      const previous = await loadNode(db, id);
      requireCondition(draft || previous, 404, '未找到资料。');
      if (draft) {
        requireCondition(draft.status === 'draft', 409, '请先退回草稿。');
        validateRevision(draft, revision);
      } else {
        requireCondition(revision == null, 409, '稿件已变更，请刷新后重试。');
      }
      await db.query(`
        INSERT INTO regwiki_drafts (id, kind, title, data) VALUES ($1, $2, $3, $4)
        ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, data = EXCLUDED.data,
          revision = regwiki_drafts.revision + 1, updated_at = now()
      `, [id, (draft || previous).kind, title, data]);
      await audit(db, id, 'admin', 'save_draft');
    });
    res.json({ id });
  });

  router.post('/admin/content/:id/transition', async (req, res) => {
    const { id } = req.params;
    const { action, revision } = req.body || {};
    requireCondition(['submit', 'return', 'publish', 'offline'].includes(action), 400, '未知操作。');
    const result = await transaction(pool, async db => {
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
      const draft = await loadDraft(db, id);
      const previous = await loadNode(db, id);
      if (action === 'offline') {
        requireCondition(previous?.status === 'published', 409, '该资料当前未发布。');
        await db.query("UPDATE reg_knowledge_nodes SET publication_status = 'offline' WHERE id = $1", [id]);
      } else {
        requireCondition(draft && draft.status === (action === 'submit' ? 'draft' : 'reviewing'), 409, '当前稿件状态不支持此操作。');
        validateRevision(draft, revision);
        if (action === 'submit' || action === 'publish') requireTaggedDirectory(draft.data.reporting_directory, draft.data.reporting_tags);
        if (action === 'submit') await validateForReview(db, draft);
        if (action === 'publish') {
          const version = await publish(db, id, draft, previous);
          await audit(db, id, 'admin', action);
          return version;
        }
        await db.query('UPDATE regwiki_drafts SET status = $2, revision = revision + 1, updated_at = now() WHERE id = $1',
          [id, action === 'submit' ? 'reviewing' : 'draft']);
      }
      await audit(db, id, 'admin', action);
      return { id };
    });
    res.json(result);
  });

  router.get('/admin/corrections', async (req, res) => {
    const status = ['pending', 'processing', 'resolved', 'rejected'].includes(req.query.status) ? req.query.status : null;
    const { rows } = await pool.query('SELECT * FROM regwiki_corrections WHERE $1::text IS NULL OR status = $1 ORDER BY created_at DESC LIMIT 200', [status]);
    res.json({ items: rows });
  });

  router.patch('/admin/corrections/:id', async (req, res) => {
    const { id } = req.params;
    const { status } = req.body || {};
    const note = text(req.body?.note, 3000);
    requireCondition(/^[0-9a-f-]{36}$/i.test(id) && ['processing', 'resolved', 'rejected'].includes(status) && note, 400, '请填写处理意见。');
    await transaction(pool, async db => {
      const { rows: [record] } = await db.query('SELECT id, status FROM regwiki_corrections WHERE id::text = $1 FOR UPDATE', [id]);
      requireCondition(record, 404, '未找到纠错记录。');
      requireCondition(correctionTransitions[record.status]?.includes(status), 409, '该纠错记录的状态已变更。');
      await db.query(`UPDATE regwiki_corrections SET status = $2, admin_note = $3,
        resolved_at = CASE WHEN $2 IN ('resolved', 'rejected') THEN now() ELSE NULL END WHERE id = $1`, [id, status, note]);
      await audit(db, id, 'admin', `correction:${status}`);
    });
    res.json({ id, status });
  });

  router.get('/admin/imports', async (_req, res) => {
    const { rows } = await pool.query(`
      SELECT i.id, i.filename, i.status, i.draft_id, i.summary, i.created_at, i.finished_at,
        COALESCE(d.status, n.publication_status) AS editorial_status
      FROM regwiki_imports i
      LEFT JOIN regwiki_drafts d ON d.id = i.draft_id
      LEFT JOIN reg_knowledge_nodes n ON n.id = i.draft_id
      ORDER BY i.created_at DESC LIMIT 50
    `);
    res.json({ items: rows });
  });

  router.get('/admin/imports/:id/file', async (req, res) => {
    const { rows: [file] } = await pool.query('SELECT filename, source FROM regwiki_imports WHERE id::text = $1', [req.params.id]);
    requireCondition(file, 404, '未找到源文件。');
    res.set('X-Content-Type-Options', 'nosniff').attachment(file.filename).type('application/octet-stream').send(file.source);
  });

  router.post('/admin/imports', express.raw({ type: 'application/octet-stream', limit: '8mb' }), async (req, res) => {
    const filename = text(req.query.filename, 240).split(/[\\/]/).at(-1);
    const format = filename.split('.').at(-1).toLowerCase();
    const kind = Object.hasOwn(importKinds, format) ? importKinds[format] : null;
    requireCondition(kind && filename.includes('.') && Buffer.isBuffer(req.body) && req.body.length, 400, '请选择 DOCX、PDF、XLSX 或 UTF-8 TXT 文件。');
    const directory = req.query.directory ?? '';
    if (directory !== '') validateDirectory(directory);
    const tags = [req.query.tag ?? []].flat();
    validateReportingTags(tags);
    requireTaggedDirectory(directory, tags);
    const id = randomUUID();
    await pool.query("INSERT INTO regwiki_imports (id, filename, sha256, source, status) VALUES ($1, $2, $3, $4, 'processing')",
      [id, filename, digest(req.body).toString('hex'), req.body]);
    let parsed;
    try {
      parsed = await parseUpload(req.body, format);
    } catch (error) {
      const summary = { error: error.message };
      await transaction(pool, async db => {
        await db.query("UPDATE regwiki_imports SET status = 'failed', summary = $2, finished_at = now() WHERE id = $1", [id, summary]);
        await audit(db, id, 'admin', 'import_failed');
      });
      return res.status(422).json({ id, error: summary.error });
    }
    const draftId = randomUUID();
    const data = {
      ...parsed.fields,
      ...(directory ? { reporting_directory: directory } : {}),
      ...(tags.length ? { reporting_tags: tags } : {}),
    };
    const title = filename.slice(0, -(format.length + 1)).trim() || '导入资料';
    await transaction(pool, async db => {
      await db.query('INSERT INTO regwiki_drafts (id, kind, title, data) VALUES ($1, $2, $3, $4)', [draftId, kind, title, data]);
      await db.query("UPDATE regwiki_imports SET status = 'succeeded', draft_id = $2, summary = $3, finished_at = now() WHERE id = $1", [id, draftId, parsed.summary]);
      await audit(db, id, 'admin', 'import_succeeded');
    });
    // Seed the retrieval text early. Drafts remain excluded by the published-node filter.
    indexRegWikiImport(pool, id).catch(error => console.error('RegWiki upload indexing failed:', error.message));
    res.status(201).json({ id, draftId });
  });

  router.get('/admin/audit', async (_req, res) => {
    const { rows } = await pool.query('SELECT * FROM regwiki_audit ORDER BY id DESC LIMIT 200');
    res.json({ items: rows });
  });

  router.use((error, _req, res, _next) => {
    if (error.status === 413) return res.status(413).json({ error: '文件或请求超过上传大小上限。' });
    if (error instanceof EditorialError) return res.status(error.status).json({ error: error.message });
    console.error('RegWiki editorial API failed:', error);
    res.status(500).json({ error: '后台操作暂时无法完成。' });
  });
  return router;
}
