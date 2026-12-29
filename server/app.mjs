import { planPenalty, analyzePenalties } from './reglens-agent.mjs';
import compression from 'compression';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { generateAiReport } from './report-ai.mjs';
import { createModelProfiles } from './model-profile.mjs';
import { createKnowledge } from './knowledge.mjs';
import { createRegWikiQA } from './regwiki-qa.mjs';
import { allowOriginalDownload, createRegWikiRouter } from './regwiki-admin.mjs';
import { corpusSourceFile, loadCorpusIndex, readCorpusBody } from './regwiki-corpus.mjs';

const root = new URL('../', import.meta.url);
const publicFiles = [
  'index.html', 'reglens.html', 'regwiki.html', 'regwiki-admin.html', 'regwiki-admin.js', 'reginsight.html',
  'reg-series.css', 'regwiki-ybt3.html', 'regwiki-viewer.html', 'regwiki-viewer.js', 'regwiki-viewer.css', 'regwiki-reading.mjs', 'reporting-directories.mjs', 'model-settings.html', 'model-settings.js', 'reg-knowledge.css', 'reg-knowledge.js', 'app.js', 'ui-upgrade.js', 'trend-upgrade.js',
  'home-upgrade.js', 'regulator-tabs.js', 'risk-cloud.js', 'penalty-metrics.js', 'penalty-controls.js',
  'reglens-ask.js', 'reglens-ask.css', 'report.js', 'report-core.mjs', 'report.css',
  'styles.css', 'overrides.css', 'data/china-provinces.json',
  'assets/reglens-logo.png', 'assets/reglens-cover.jpg',
  'assets/regwiki-cover.jpg', 'assets/reginsight-cover.jpg',
  'assets/regwiki-icon.svg', 'assets/reginsight-icon.svg',
];

export const PENALTIES_QUERY = `
  SELECT
    source_key AS "source_key",
    company AS "被处罚单位（公司）",
    branch AS "被处罚单位（分行）",
    person AS "被处罚个人",
    institution_type AS "机构类型",
    institution_sector AS "机构大类",
    decision_no AS "文号",
    region AS "地区",
    agency AS "机关",
    violation AS "违法违规事实",
    decision_text AS "处罚决定",
    penalty_subject AS "处罚对象",
    legal_basis AS "处罚依据",
    amount_raw AS "处罚金额",
    to_char(published_date, 'YYYY-MM-DD') AS "发布时间",
    risk_points AS "合规风险点",
    penalty_types AS "处罚类型",
    causes AS "处罚案由",
    penalty_authority AS "处罚机关",
    notice_url AS "处罚书url",
    source_update_time AS "update_time"
  FROM nfra_penalties
  ORDER BY published_date DESC, source_row_number
`;

export function createApp(pool, config = {}) {
  const app = express();
  let safeSeedRowsPromise;
  const safeSeedRows = () => readFile(new URL('../seeds/safe_penalties.csv', import.meta.url), 'utf8').then(text => parse(text, { bom: true, columns: true, skip_empty_lines: true })).then(rows => rows.map(({ seed_row_number, ...row }) => row));
  let pbocSeedRowsPromise;
  const pbocSeedRows = () => pbocSeedRowsPromise ||= readFile(new URL('../seeds/pboc_penalties.csv', import.meta.url), 'utf8')
    .then(text => parse(text, { bom: true, columns: true, skip_empty_lines: true }))
    .then(rows => rows.map(({ seed_row_number, ...row }) => row));
  let seedRowsPromise;
  const seedRows = () => {
    seedRowsPromise ||= Promise.all([
      readFile(new URL('../seeds/nfra_penalties.csv', import.meta.url), 'utf8'),
      readFile(new URL('../seeds/nfra_penalties_incremental.csv', import.meta.url), 'utf8'),
    ])
      .then(files => files.flatMap(text => parse(text, { bom: true, columns: true, skip_empty_lines: true })))
      .then(rows => rows.map(({ seed_row_number, ...row }) => row));
    return seedRowsPromise;
  };
  const knowledge = createKnowledge(pool, seedRows);
  const answerRegWiki = createRegWikiQA(pool, knowledge, { fetchImpl: config.regwikiQaFetch });
  const modelProfiles = createModelProfiles(pool, config.modelProfileDirectory);
  app.disable('x-powered-by');
  app.use(compression());
  app.use(express.json({ limit: '60kb' }));
  app.use('/api/model-profile', modelProfiles.router);
  app.use('/api/regwiki', createRegWikiRouter(pool, config));

  app.post('/api/report-insights', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const profile = await modelProfiles.read(req);
      if (!profile && !req.body?.apiKey) return res.status(409).json({ error: 'model_not_configured' });
      const analysis = await generateAiReport({ ...req.body, ...profile }, config.reportAiFetch);
      res.json({ analysis });
    } catch (error) {
      const reason = String(error.message || 'unknown');
      const invalid = ['invalid_provider', 'invalid_region', 'invalid_model', 'invalid_api_key', 'invalid_report', 'empty_report'].includes(reason);
      res.status(invalid ? 400 : 502).json({ error: /^(deepseek|qwen)_\d+$/.test(reason) ? reason : invalid ? reason : 'model_request_failed' });
    }
  });

  app.get('/api/health', async (_req, res) => {
    if (!pool) {
      try {
        return res.json({ status: 'seed_only', count: (await seedRows()).length });
      } catch {
        return res.status(503).json({ status: 'seed_unavailable' });
      }
    }
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'database_unavailable' });
    }
  });

  app.get('/api/safe/coverage', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const [state, registry, rows] = await Promise.all([
        readFile(new URL('../seeds/safe_crawl_state.json', import.meta.url), 'utf8').then(JSON.parse),
        readFile(new URL('../config/safe_branches.json', import.meta.url), 'utf8').then(JSON.parse), safeSeedRows(),
      ]);
      const coverage = state.coverage || {};
      res.json({ rows: rows.length, expectedBranches: registry.expectedBranchCount,
        verifiedBranches: Object.values(coverage).filter(v => v.status === 'verified').length,
        pending: state.queue.length, failures: Object.keys(state.failures).length,
        historicalCompleteness: 'unverified', start: '2024-01-01',
        earliest: rows.map(r => r['发布时间']).sort()[0] || null,
        years: Object.fromEntries(['2024','2025','2026'].map(year => [year, rows.filter(r => r['发布时间'].startsWith(year)).length])) });
    } catch { res.status(503).json({ error: 'safe_coverage_unavailable' }); }
  });
  let pbocNoticeFieldsPromise;
  app.get('/api/pboc/coverage', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const registry = JSON.parse(await readFile(new URL('../config/pboc_branches.json', import.meta.url), 'utf8'));
      const state = JSON.parse(await readFile(new URL('../seeds/pboc_crawl_state.json', import.meta.url), 'utf8'));
      res.json({ totalBranches: registry.branches.length, verifiedDirectories: registry.branches.filter(branch=>branch.status==='verified').length,
        parsedNotices: Object.keys(state.done).length, pendingTasks: state.queue.length,
        failedTasks: Object.keys(state.failures).length, updatedAt: state.updated_at,
        branches: Object.entries(state.coverage || {}).map(([name, value])=>({name,...value})) });
    } catch { res.status(503).json({ error: 'pboc_coverage_unavailable' }); }
  });

  app.get('/api/pboc/notice-fields', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const fields = ['notice_url', 'decision_no', 'party_name', 'decision_date', 'disclosure_period', 'remarks'];
      pbocNoticeFieldsPromise ||= readFile(new URL('../seeds/pboc_notice_fields.json', import.meta.url), 'utf8').then(JSON.parse)
        .then(rows => rows.map(row => Object.fromEntries(fields.map(key => [key, row[key] || '']))));
      res.json({ rows: await pbocNoticeFieldsPromise });
    } catch {
      pbocNoticeFieldsPromise = undefined;
      res.status(503).json({ error: 'pboc_notice_fields_unavailable' });
    }
  });

  app.get('/api/penalties', async (req, res) => {
    const regulator = req.query.regulator || 'nfra';
    if (!['nfra', 'pboc', 'safe'].includes(regulator)) return res.status(400).json({ error: 'invalid_regulator' });
    const selectedSeedRows = regulator === 'safe' ? safeSeedRows : regulator === 'pboc' ? pbocSeedRows : seedRows;
    res.set('Cache-Control', 'no-store');
    if (!pool) {
      try {
        const rows = await selectedSeedRows();
        return res.json({ source: 'seed', count: rows.length, rows });
      } catch (error) {
        console.error('Seed read failed:', error);
        return res.status(503).json({ error: 'seed_unavailable' });
      }
    }
    try {
      const { rows } = await pool.query(regulator === 'safe' ? PENALTIES_QUERY.replace('FROM nfra_penalties', 'FROM safe_penalties') : regulator === 'pboc' ? PENALTIES_QUERY.replace('FROM nfra_penalties', 'FROM pboc_penalties') : PENALTIES_QUERY);
      res.json({ source: 'postgresql', count: rows.length, rows });
    } catch (error) {
      console.error('Penalty query failed:', error);
      res.status(503).json({ error: 'database_unavailable' });
    }
  });

  app.post('/api/penalties/ask', async (req,res) => {
    res.set('Cache-Control','no-store');
    try {
      const plan = await planPenalty(req.body, await modelProfiles.read(req), config.penaltyAgentFetch);
      const tables = { nfra:'nfra_penalties', pboc:'pboc_penalties', safe:'safe_penalties' };
      const seed = { nfra:seedRows, pboc:pbocSeedRows, safe:safeSeedRows };
      const rows = pool ? (await pool.query(`
        SELECT source_key, company AS "被处罚单位（公司）", branch AS "被处罚单位（分行）",
          decision_no AS "文号", institution_type AS "机构类型", institution_sector AS "机构大类",
          region AS "地区", penalty_subject AS "处罚对象", amount_raw AS "处罚金额",
          to_char(published_date,'YYYY-MM-DD') AS "发布时间", risk_points AS "合规风险点",
          penalty_types AS "处罚类型", causes AS "处罚案由", penalty_authority AS "处罚机关"
        FROM ${tables[plan.regulator]}
        WHERE published_date BETWEEN $1::date AND $2::date
        ORDER BY published_date DESC, source_row_number`, [plan.start, plan.end])).rows
        : await seed[plan.regulator]();
      res.json({ source:pool?'PostgreSQL':'种子数据', ...analyzePenalties(rows,plan) });
    } catch (error) {
      if (error.userMessage) return res.status(400).json({error:error.userMessage});
      res.status(503).json({error:'处罚数据或模型服务暂时不可用，请稍后重试。'});
    }
  });

  app.post('/api/knowledge/ask', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const controller = new AbortController();
    res.once('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const profile = req.body?.retrievalOnly === true ? null : await modelProfiles.read(req);
      const input = req.body?.retrievalOnly === true ? { ...req.body, apiKey: '', semantic: false } : { ...req.body, ...profile };
      if (!profile && input.intent === 'internalization') return res.status(409).json({ error: 'model_not_configured' });
      const streaming = req.get('Accept') === 'application/x-ndjson';
      function send(event) {
        if (controller.signal.aborted) return;
        if (!res.headersSent) res.set({
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no',
        });
        res.write(JSON.stringify(event) + '\n');
      }
      const answer = await answerRegWiki(input, controller.signal, streaming ? send : null);
      if (controller.signal.aborted) return;
      if (!answer) return res.status(400).json({ error: 'invalid_question_settings' });
      if (streaming) {
        send({ type: 'result', result: answer });
        return res.end();
      }
      res.json(answer);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (res.headersSent) return res.end();
      console.error('RegWiki evidence retrieval failed:', error);
      res.status(503).json({ error: 'knowledge_unavailable' });
    }
  });

  app.get('/api/knowledge', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { nodes } = await knowledge.catalog();
      res.json({ source: pool ? 'postgresql' : 'seed', nodes });
    } catch (error) {
      console.error('Knowledge catalog failed:', error);
      res.status(503).json({ error: 'knowledge_unavailable' });
    }
  });

  app.get('/api/knowledge/documents/:id/content', async (req, res) => {
    const { id } = req.params;
    if (!/^[a-z0-9-]{1,80}$/.test(id)) return res.sendStatus(404);
    try {
      const body = await readCorpusBody(pool, id);
      if (!body) return res.sendStatus(404);
      res.json({ ...body, sourceDownloads: process.env.REGWIKI_SOURCE_DOWNLOADS === '1' });
    } catch (error) {
      console.error('RegWiki corpus content failed:', error);
      res.status(503).json({ error: 'knowledge_unavailable' });
    }
  });

  app.get('/api/knowledge/sources/:id/pdf', async (req, res) => {
    const path = corpusSourceFile(req.params.id);
    if (process.env.REGWIKI_SOURCE_DOWNLOADS !== '1' || !path) return res.sendStatus(404);
    res.set('Cache-Control', 'private, no-store');
    if (!await allowOriginalDownload(pool, req, 'source-' + req.params.id)) {
      return res.status(403).json({ error: '下载原件需要管理员授权。' });
    }
    const { sources } = await loadCorpusIndex();
    const source = sources.find(item => item.id === req.params.id);
    if (!source) return res.sendStatus(404);
    res.set('Content-Disposition', `inline; filename="${source.id}.pdf"; filename*=UTF-8''${encodeURIComponent(source.filename).replace(/['()]/g, char => '%' + char.charCodeAt(0).toString(16))}`);
    res.sendFile(path);
  });

  app.get('/api/knowledge/penalties', async (req, res) => {
    try {
      const query = typeof req.query.q === 'string' ? req.query.q : '';
      res.json({ nodes: await knowledge.searchPenalties(query) });
    } catch (error) {
      console.error('Knowledge penalty search failed:', error);
      res.status(503).json({ error: 'knowledge_unavailable' });
    }
  });

  app.get('/api/knowledge/graph/:id', async (req, res) => {
    try {
      const graph = await knowledge.graph(req.params.id);
      if (!graph) return res.status(404).json({ error: 'knowledge_node_not_found' });
      res.json(graph);
    } catch (error) {
      console.error('Knowledge graph failed:', error);
      res.status(503).json({ error: 'knowledge_unavailable' });
    }
  });

  app.get('/settings/model', (_req, res) => res.sendFile(fileURLToPath(new URL('model-settings.html', root))));
  app.get('/regwiki/viewer', (_req, res) => res.sendFile(fileURLToPath(new URL('regwiki-viewer.html', root))));
  app.get('/regwiki/admin', (_req, res) => res.sendFile(fileURLToPath(new URL('regwiki-admin.html', root))));
  app.get('/', (_req, res) => res.sendFile(fileURLToPath(new URL('index.html', root))));
  for (const product of ['reglens', 'regwiki', 'reginsight']) {
    app.get(`/${product}`, (_req, res) => res.sendFile(fileURLToPath(new URL(`${product}.html`, root))));
  }
  for (const name of publicFiles) {
    app.get(`/${name}`, (_req, res) => res.sendFile(fileURLToPath(new URL(name, root))));
  }
  app.use((_req, res) => res.status(404).send('Not found'));
  return app;
}
