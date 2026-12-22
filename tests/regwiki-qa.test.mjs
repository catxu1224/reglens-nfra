import { hasRegWikiCorpus } from '../server/regwiki-corpus.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app.mjs';
import { createKnowledge } from '../server/knowledge.mjs';
import { createRegWikiQA } from '../server/regwiki-qa.mjs';

const catalog = createKnowledge(null);
const capital = '《商业银行资本管理办法》第二十六条的最低资本充足率要求是什么？';
const trade = '汇发〔2025〕47号针对跨境贸易轧差净额结算有哪些要求？';
const modelKey = 'test-provider-key';

test('snapshot QA retrieves the expected text, validates limits and distinguishes same-title versions', { skip: !hasRegWikiCorpus && 'Private RegWiki corpus not mounted' }, async () => {
  const ask = createRegWikiQA(null, catalog, { fetchImpl: () => assert.fail('Local retrieval made an external request') });
  const cases = [
    [capital, 'nfra', source => source.article === '第二十六条' && source.page === 3691 && source.excerpt.includes('不得低于8%')],
    ['商业银行资本充足率的最低监管要求是多少？', 'nfra', source => source.article === '第二十六条' && source.excerpt.includes('不得低于8%')],
    ['金融机构客户尽职调查需要识别哪些信息？', 'pboc', source => source.article === '第七条' && source.excerpt.includes('识别客户身份')],
    [trade, 'safe', source => source.documentId === 'safe-202606-31' && source.excerpt.includes('拓宽跨境贸易高水平开放试点轧差净额结算业务种类')],
    ['汇发［2025］22号怎么要求申报主体报送表格？', 'safe', source => source.documentId === 'safe-202606-153' && source.excerpt.includes('各申报主体应及时、准确、完整地报送数据')],
  ];
  for (const [question, regulator, expected] of cases) {
    const answer = await ask({ question, regulator });
    assert.equal(answer.status, 'sources_only', question);
    assert.ok(answer.sources.slice(0, 3).some(expected), question);
    assert.ok(answer.sources.every(source => source.wikiUrl.startsWith('/regwiki?')));
  }
  const old = await ask({ question: '汇发〔2021〕36号的报送要求', regulator: 'safe' });
  assert.equal(old.status, 'sources_only');
  assert.ok(old.sources.every(source => source.documentId === 'safe-158'));
  const current = await ask({ question: '汇发〔2025〕22号的报送要求', regulator: 'safe', officialCatalog: true });
  assert.equal(current.status, 'sources_only');
  assert.ok(current.sources.every(source => source.catalogAsOf === '2026-06-30'));
  assert.equal(current.sources[0].origin, 'official');
  const attachment = await ask({ question: '汇发〔2025〕22号 Z02 业务概览及联系方式', regulator: 'safe' });
  const pdf = attachment.sources.find(source => source.origin === 'official_attachment');
  assert.match(pdf.wikiUrl, /#official-attachment-\d+-page-\d+$/);
  assert.match(pdf.originalUrl, /#page=\d+$/);
  for (const input of [
    { question: trade, regulator: 'safe', asOf: '2024-12-31' },
    { question: '汇发〔2099〕333号第一条是什么？', regulator: 'safe' },
    { question: '大熊猫一般生活在什么地方？' },
    { question: '《商业银行资本管理办法》第九百九十九条是什么？', regulator: 'nfra' },
  ]) assert.equal((await ask({ ...input, provider: 'deepseek', apiKey: modelKey })).status, 'insufficient');
  assert.equal(await ask({ question: trade, asOf: '2026-02-30' }), null);
});

test('question endpoint handles model responses and verifies verbatim evidence against the permitted excerpts', { skip: !hasRegWikiCorpus && 'Private RegWiki corpus not mounted' }, async () => {
  let mode = 'valid';
  let reranked = 0;
  let calls = 0;
  const model = async (url, options) => {
    assert.equal(options.headers.Authorization, `Bearer ${modelKey}`);
    const body = JSON.parse(options.body);
    if (url.endsWith('/text-rerank')) {
      ++reranked;
      assert.equal(body.model, 'gte-rerank-v2');
      assert.ok(body.input.documents.length > 1);
      if (mode === 'failed_rerank') return new Response(null, { status: 503 });
      return Response.json({ output: { results: body.input.documents.slice(0, 8).map((_, index) => ({ index })) } });
    }
    ++calls;
    assert.ok(url.startsWith('https://api.deepseek.com/') || url.startsWith('https://dashscope.aliyuncs.com/'));
    assert.equal(body.response_format.type, 'json_object');
    if (mode === 'unauthorized') return new Response(null, { status: 401 });
    if (mode === 'balance') return new Response(null, { status: 402 });
    if (mode === 'rate_limit') return new Response(null, { status: 429 });
    const { sources } = JSON.parse(body.messages[1].content);
    const [{ id, excerpt }] = sources;
    assert.ok(!JSON.stringify(body).includes(modelKey));
    const quote = mode === 'bad_quote' ? '根本没有出现在原文中的内容' : excerpt.slice(0, 22);
    return Response.json({ choices: [{ message: { content: JSON.stringify({
      insufficient: false, claims: [{ text: '以所引条款为准。', citations: [{ id: mode === 'bad_id' ? 'S99' : id, quote }] }],
    }) } }] });
  };
  const app = createApp(null, { regwikiQaFetch: model });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/knowledge/ask`;
    async function ask(input) {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      });
      assert.equal(response.headers.get('cache-control'), 'no-store');
      const answer = await response.json();
      assert.ok(!JSON.stringify(answer).includes(modelKey));
      return { code: response.status, ...answer };
    }

    assert.equal((await ask({ question: ' ' })).code, 400);
    const input = { question: trade, provider: 'deepseek', apiKey: modelKey, regulator: 'safe' };
    const answer = await ask(input);
    assert.equal(answer.status, 'answered');
    assert.equal(answer.claims[0].citations[0].id, 'S1');
    assert.ok(answer.sources[0].excerpt.includes(answer.claims[0].citations[0].quote));
    const errors = { bad_quote: 'invalid_citations', bad_id: 'invalid_citations', unauthorized: 'model_auth',
      balance: 'model_balance', rate_limit: 'model_limit' };
    for (mode of Object.keys(errors)) {
      const rejected = await ask(input);
      assert.equal(rejected.status, 'model_error');
      assert.equal(rejected.reason, errors[mode]);
      if (mode === 'balance') assert.equal(rejected.provider, 'deepseek');
      assert.deepEqual(rejected.claims, []);
      assert.ok(rejected.sources.length > 0);
    }
    const qwen = { ...input, provider: 'qwen', region: 'beijing', semantic: true };
    mode = 'valid';
    assert.equal((await ask(qwen)).ranking, 'semantic_rerank');
    mode = 'failed_rerank';
    const fallback = await ask(qwen);
    assert.equal(fallback.ranking, 'lexical_fallback');
    assert.equal(fallback.status, 'answered');
    assert.equal(reranked, 2);
    assert.equal(calls, 8);
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

test('PostgreSQL-backed retrieval uses the latest published text and excludes offline material', async () => {
  const db = new PGlite();
  try {
    for (const migration of ['003_create_reg_knowledge.sql', '005_regwiki_editorial.sql', '006_regwiki_imports.sql', '007_regwiki_corpus.sql', '013_regwiki_import_search.sql']) {
      await db.exec(await readFile(new URL(`../migrations/${migration}`, import.meta.url), 'utf8'));
    }
    const id = 'safe-example';
    const question = '跨境经营报告第一条如何报送？';
    await db.query(`INSERT INTO reg_knowledge_nodes (id, kind, title, data) VALUES ($1, 'document', '跨境经营报告', $2::jsonb)`,
      [id, JSON.stringify({ regulator: 'safe', source_id: 'safe', publish_date: '2026-04-01', effective_date: '2026-07-01' })]);
    await db.query('INSERT INTO regwiki_corpus_text (node_id, body) VALUES ($1, $2::jsonb)',
      [id, JSON.stringify({ pages: [{ page: 4, text: '第一条 金融机构应当每月报送跨境经营报告。' }] })]);
    const ask = createRegWikiQA(db, null);
    assert.equal((await ask({ question, documentId: id, asOf: '2026-06-30' })).status, 'insufficient');
    assert.match((await ask({ question, documentId: id, asOf: '2026-07-01' })).sources[0].excerpt, /每月/);
    await db.query(`UPDATE reg_knowledge_nodes SET data = data || $2::jsonb WHERE id = $1`,
      [id, JSON.stringify({ plain_text: '第一条 金融机构应当每季度报送跨境经营报告。' })]);
    const reportId = 'legacy-collection';
    const questionForUpload = '金融基础采集的抵押物净值校验阈值是什么？';
    await db.query(`INSERT INTO reg_knowledge_nodes (id, kind, title, data, publication_status)
      VALUES ($1, 'report', '监管报送采集规范', '{"reporting_directory":"nfra/one-table"}', 'offline')`, [reportId]);
    await db.query(`INSERT INTO regwiki_imports (id, filename, sha256, source, status, draft_id)
      VALUES (gen_random_uuid(), '规范节选.txt', $1, $2, 'succeeded', $3)`,
      ['a'.repeat(64), Buffer.from('金融基础采集：抵押物净值校验阈值为五百万元。'), reportId]);
    assert.equal((await ask({ question: questionForUpload, documentId: reportId, regulator: 'nfra' })).status, 'insufficient');
    await db.query("UPDATE reg_knowledge_nodes SET publication_status = 'published' WHERE id = $1", [reportId]);
    const uploaded = await ask({ question: questionForUpload, documentId: reportId, regulator: 'nfra' });
    assert.equal(uploaded.status, 'sources_only');
    assert.match(uploaded.sources[0].excerpt, /五百万元/);
    assert.equal(uploaded.sources[0].wikiUrl, '/regwiki/viewer?id=legacy-collection');
    assert.match((await db.query('SELECT search_text FROM regwiki_imports WHERE draft_id = $1', [reportId])).rows[0].search_text, /抵押物净值/);
    const revised = await ask({ question, documentId: id });
    assert.match(revised.sources[0].excerpt, /每季度/);
    assert.match(revised.sources[0].wikiUrl, /#document-text$/);
    await db.query("UPDATE reg_knowledge_nodes SET publication_status = 'offline' WHERE id = $1", [id]);
    assert.equal((await ask({ question, documentId: id })).status, 'insufficient');
  } finally {
    await db.close();
  }
});

test('QA combines published regulations and reporting files and enforces agency and multi-file scopes', async () => {
  const question = '抵押物净值校验阈值是什么？';
  const nodes = Array.from({ length: 10 }, (_, i) => ({
    id: 'file-' + i, kind: i === 8 ? 'report' : 'document', title: '制度' + i,
    data: { ...(i === 8 ? { reporting_directory: 'pboc/financial-base' }
      : i === 9 ? { reporting_directory: 'safe/fx-1-4' } : { regulator: 'nfra' }),
      plain_text: '抵押物净值校验阈值应当按月确认。' },
  }));
  nodes.push({ id: 'metric', kind: 'metric', title: '指标', data: { definition: '抵押物净值校验阈值应当按月确认。' } });
  const ask = createRegWikiQA(null, { catalog: async () => ({ nodes }) });
  const sources = async options => (await ask({ question, collection: 'both', ...options })).sources;
  const ids = async options => (await sources(options)).map(s => s.documentId).sort();
  assert.deepEqual(await ids({ collection: 'reporting' }), ['file-8', 'file-9']);
  assert.deepEqual(await ids({ agencies: ['pboc', 'safe'] }), ['file-8', 'file-9']);
  assert.deepEqual(await ids({ agencies: ['nfra','pboc','safe'] }).then(list => list.slice(-2)), ['file-8','file-9']);
  assert.deepEqual(await ids({ collection: 'regulations' }), nodes.slice(0, 8).map(node => node.id));
  const documentIds = ['file-1', 'file-8', 'file-9'];
  assert.deepEqual(await ids({ documentIds }), documentIds);
  assert.deepEqual(await ids({ documentIds, agencies: ['pboc'] }), ['file-8']);
  assert.deepEqual(await ids({ documentIds: ['unpublished'] }), []);
  assert.deepEqual(await ids({ documentIds, question: '大熊猫的生活习性是什么？' }), []);
  for (const options of [{ agencies: ['bad'] }, { documentIds: 'file-1' }, { documentIds: [''] },
    { collection: 'invalid' }, { documentId: 'file-1', documentIds }, { documentIds: nodes.slice(0, 9).map(node => node.id) }]) {
    assert.equal(await ask({ question, ...options }), null);
  }
});

test('inventory routing respects version, question qualifiers and publication scope', async () => {
  const { inventoryAnswer } = await import('../server/regwiki-inventory.mjs');
  const node = { id: 'one', title: '一表通2.1表清单&字段清单', filename: '清单.xlsx', import_id: 'upload',
    kind: 'report', data: { reporting_directory: 'nfra/one-table' } };
  let reads = 0;
  const pool = { async query(sql, params) {
    assert.match(sql, /publication_status = 'published'/);
    assert.deepEqual(params, ['upload', 'one']);
    reads++;
    return { rows: [] };
  } };
  const ask = (question, nodes = [node], documentIds = []) => inventoryAnswer(pool, nodes, { question, documentIds });
  await ask('一表通新增多少张报表？');
  await ask('一表通2.0有几张表');
  await ask('一表通有多少张报表', [node, { ...node, title: '一表通2.0表清单' }]);
  await ask('有多少张报表？');
  assert.equal(reads, 0);
  await ask('一表通有多少张报表');
  await ask('请问一表通2.1一共有几张表？');
  await ask('一表通的报表总数是多少');
  await ask('有多少张报表？', [node], ['one']);
  assert.equal(reads, 4);
});

test('disconnecting the question page cancels the upstream model request', {
  skip: !hasRegWikiCorpus && 'Private RegWiki corpus not mounted', timeout: 20000,
}, async () => {
  let started, stopped;
  const modelStarted = new Promise(resolve => { started = resolve; });
  const modelStopped = new Promise(resolve => { stopped = resolve; });
  const app = createApp(null, { regwikiQaFetch: async (_url, { signal }) => {
    started();
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        stopped();
        reject(signal.reason);
      }, { once: true });
    });
  } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const controller = new AbortController();
  try {
    const response = fetch(`http://127.0.0.1:${server.address().port}/api/knowledge/ask`, {
      method: 'POST', signal: controller.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: trade, provider:'deepseek', apiKey:modelKey, regulator:'safe' }),
    });
    await Promise.race([modelStarted, response.then(() => assert.fail('Expected pending model call'))]);
    controller.abort();
    await assert.rejects(response, { name: 'AbortError' });
    await modelStopped;
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('RegWiki smart answers separate verified claims from streamed model context and isolate general questions', async () => {
  const quote = '抵押物净值校验阈值应当按月确认。';
  let reads = 0;
  const knowledge = { catalog: async () => {
    reads++;
    return { nodes: [{ id: 'test-doc', kind: 'document', title: '制度', data: { regulator: 'nfra', plain_text: quote } }] };
  } };
  const requests = [];
  let bad = false;
  const ask = createRegWikiQA(null, knowledge, { fetchImpl: async (_, options) => {
    const request = JSON.parse(options.body);
    requests.push(request);
    const parts = request.response_format ? ['{"claims":[', JSON.stringify({
      text: '按月确认。', citations: [{ id: bad ? 'S99' : 'S1', quote }],
    }), '],"insufficient":true}'] : ['背景', '解释'];
    if (!request.stream) return Response.json({ choices: [{ message: { content: parts.join('') } }] });
    return new Response(parts.map(content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } });
  } });
  const input = { question: '抵押物净值校验阈值是什么？', provider: 'deepseek', apiKey: modelKey, answerMode: 'smart' };
  const general = await ask({ ...input, answerMode: 'general' });
  assert.equal(general.modelText, '背景解释');
  assert.equal(reads, 0);
  assert.deepEqual(JSON.parse(requests[0].messages[1].content), { question: input.question });
  assert.equal((await ask({ ...input, answerMode: 'general', apiKey: '' })).status, 'unconfigured');
  assert.equal(await ask({ ...input, answerMode: 'unknown' }), null);
  const events = [];
  const mixed = await ask(input, undefined, event => events.push(event));
  assert.deepEqual(events.map(e => e.type), ['claim', 'supplement', 'delta', 'delta']);
  assert.equal(mixed.claims[0].citations[0].quote, quote);
  assert.equal(mixed.modelText, '背景解释');
  assert.equal((await ask({ ...input, answerMode: 'strict' })).modelText, undefined);
  assert.equal((await ask({ ...input, agencies: ['safe'] })).modelText, '背景解释');
  assert.equal((await ask({ ...input, retrievalOnly: true })).status, 'sources_only');
  assert.equal(requests.length, 5);
  bad = true;
  const rejected = await ask(input, undefined, () => assert.fail('invalid preview'));
  assert.equal(rejected.reason, 'invalid_citations');
  assert.equal(requests.length, 6);
});

test('smart routes lookup questions to direct services and FAQ passages, keeping scope and rules intact', async () => {
  const nodes = [
    ['code', '一表通字段定义', '金融许可证号应当填写金融许可证号码，编码规则为机构代码。'],
    ['faq', '一表通答疑', '金融监管总局官网在线服务可以查询金融许可证信息，网址 https://xkz.nfra.gov.cn/jr/'],
    ['other', '其他业务', '银行须提交金融许可证号。可在官网查询企业资料。'],
    ['reply', '同业客户答复', '国家金融监督管理总局官网上可以查询金融许可证号。其他应尽量收集。'],
  ].map(([id, title, plain_text]) => ({ id, title, kind: 'document', data: { plain_text, regulator: 'nfra' } }));
  const ask = createRegWikiQA(null, { catalog: async () => ({ nodes }) });
  const input = { question: '金融许可证号在哪个网站上可以查询到？', answerMode: 'smart' };
  const result = await ask(input);
  assert.equal(result.service.url, 'https://xkz.nfra.gov.cn/jr/');
  assert.deepEqual(result.sources.map(s => s.documentId), ['faq', 'reply']);
  assert.equal((await ask({ ...input, question: '怎么查保险许可证？' })).service.url, 'https://xkz.nfra.gov.cn/bx/');
  for (const options of [{ retrievalOnly: true }, { answerMode: 'strict' }, { agencies: ['safe'] },
    { asOf: '2020-01-01' }, { documentIds: ['code'] }, { question: '金融许可证号编码规则是什么？' },
    { question: '金融许可证号无法在官网查询时如何填报？' }]) {
    assert.equal((await ask({ ...input, ...options })).service, undefined);
  }
  const empty = createRegWikiQA(null, { catalog: async () => ({ nodes: [] }) });
  assert.equal((await empty(input)).sources.length, 0);
  assert.equal((await empty(input)).service.url, result.service.url);
});

test('smart writing bypasses retrieval and other lookup questions can link to regulator URLs in cited text', async () => {
  let reads = 0;
  const quote = '跨境业务查询入口为 https://www.safe.gov.cn/example/query';
  const ask = createRegWikiQA(null, { catalog: async () => {
    reads++;
    return { nodes: [{ id: 'sample', title: '答疑', kind: 'document', data: { plain_text: quote } }] };
  } }, { fetchImpl: async (_, options) => {
    const body = JSON.parse(options.body);
    const content = body.response_format ? JSON.stringify({ insufficient: false, claims: [
      { text: '通过外汇管理局网站查询。', citations: [{ id: 'S1', quote }] },
    ] }) : '改写结果';
    return Response.json({ choices: [{ message: { content } }] });
  } });
  const input = { answerMode: 'smart', apiKey: modelKey, provider: 'deepseek' };
  assert.equal((await ask({ ...input, question: '帮我润色这句话：欢迎参加培训' })).ranking, 'general');
  assert.equal(reads, 0);
  const result = await ask({ ...input, question: '跨境业务查询入口在哪里？' });
  assert.equal(result.claims[0].sourceLink, 'https://www.safe.gov.cn/example/query');
});
