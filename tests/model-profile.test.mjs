import { hasRegWikiCorpus } from '../server/regwiki-corpus.mjs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app.mjs';

const key = 'example-model-key-for-profile-test';
const settings = { provider: 'deepseek', model: 'deepseek-flash', apiKey: key };
const model = async (url, options) => {
  assert.equal(url, 'https://api.deepseek.com/chat/completions');
  assert.equal(options.headers.Authorization, 'Bearer ' + key);
  const { messages, model } = JSON.parse(options.body);
  assert.equal(model, 'deepseek-flash');
  assert.ok(!JSON.stringify(messages).includes(key));
  const input = JSON.parse(messages[1].content);
  const output = input.sources ? {
    insufficient: false,
    claims: [{ text: '请核对监管原文。', citations: [{ id: 'S1', quote: input.sources[0].excerpt.slice(0, 26) }] }],
  } : { summary: '已生成报告。', recommendations: [], legalNotes: [] };
  return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
};

async function start(pool, config) {
  const server = createApp(pool, config).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    async request(path, method = 'GET', body, cookie, extraHeaders) {
      const response = await fetch(base + path, {
        method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await response.json();
      assert.ok(!JSON.stringify(data).includes(key));
      return {
        data, status: response.status,
        setCookie: response.headers.get('set-cookie'),
        cookie: response.headers.get('set-cookie')?.split(';')[0],
        cache: response.headers.get('cache-control'),
      };
    },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test('browser model profile persists across restarts and powers all product APIs without resending a key', { skip: !hasRegWikiCorpus && 'Private RegWiki corpus not mounted' }, async () => {
  const modelProfileDirectory = await mkdtemp(join(tmpdir(), 'reg-model-test-'));
  const config = { modelProfileDirectory, reportAiFetch: model, regwikiQaFetch: model };
  let app = await start(null, config);
  const profile = '/api/model-profile';
  const ask = '/api/knowledge/ask';
  const question = { question: '汇发〔2025〕47号针对跨境贸易轧差净额结算有哪些要求？' };
  const insight = { question: '提炼外规条款中的业务要求', intent: 'internalization', documentId: 'safe-202606-31' };
  try {
    assert.deepEqual((await app.request(profile)).data, { configured: false });
    assert.equal((await app.request(ask, 'POST', insight)).status, 409);
    assert.equal((await app.request(profile, 'PUT', settings, null, { 'Sec-Fetch-Site': 'cross-site' })).status, 415);
    const saved = await app.request(profile, 'PUT', settings);
    assert.equal(saved.status, 200);
    assert.match(saved.setCookie, /HttpOnly/);
    assert.match(saved.setCookie, /SameSite=Strict/i);
    assert.equal(saved.cache, 'no-store');
    const encrypted = await readFile(join(modelProfileDirectory, (await readdir(modelProfileDirectory))[0]), 'utf8');
    assert.ok(!encrypted.includes(key));
    assert.notEqual(Buffer.from(encrypted, 'base64url').toString('utf8').includes(key), true);
    assert.equal((await app.request(profile, 'PUT', { ...settings, provider: 'qwen', apiKey: '' }, saved.cookie)).status, 400);
    assert.equal((await app.request(profile)).data.configured, false);

    await app.close();
    app = await start(null, config);
    assert.deepEqual((await app.request(profile, 'GET', undefined, saved.cookie)).data, {
      configured: true, provider: 'deepseek', model: 'deepseek-flash', region: 'beijing', semantic: false,
    });
    assert.equal((await app.request(ask, 'POST', question, saved.cookie)).data.status, 'answered');
    assert.equal((await app.request(ask, 'POST', { ...question, retrievalOnly: true }, saved.cookie)).data.status, 'sources_only');
    assert.equal((await app.request(ask, 'POST', question)).data.status, 'sources_only');
    const draft = await app.request(ask, 'POST', insight, saved.cookie);
    assert.equal(draft.data.status, 'answered');
    assert.ok(draft.data.sources.every(source => source.documentId === insight.documentId));
    assert.equal((await app.request('/api/report-insights', 'POST', { report: { count: 3 } }, saved.cookie)).data.analysis.summary, '已生成报告。');
    assert.equal((await app.request(profile, 'DELETE', {}, saved.cookie)).data.configured, false);
    assert.equal((await app.request(profile, 'GET', undefined, saved.cookie)).data.configured, false);
    assert.equal((await app.request('/api/report-insights', 'POST', { report: { count: 3 } }, saved.cookie)).status, 409);
  } finally {
    await app.close();
    await rm(modelProfileDirectory, { recursive: true, force: true });
  }
});

test('PostgreSQL model settings are encrypted and changes without a new key preserve the credential for the same provider', async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../migrations/010_reg_model_profiles.sql', import.meta.url), 'utf8'));
  const app = await start(db, {});
  try {
    const endpoint = '/api/model-profile';
    const first = await app.request(endpoint, 'PUT', settings, null, { 'X-Forwarded-Proto': 'https' });
    assert.match(first.setCookie, /Secure/);
    const second = await app.request(endpoint, 'PUT', { ...settings, model: 'model-alternative', apiKey: '' }, first.cookie);
    assert.equal(second.data.model, 'model-alternative');
    assert.equal(second.cookie, first.cookie);
    const independent = await app.request(endpoint, 'PUT', { provider: 'qwen', region: 'singapore', model: 'qwen-plus', apiKey: 'example-other-key', semantic: true });
    assert.equal(independent.data.semantic, false);
    assert.notEqual(independent.cookie, first.cookie);
    assert.equal((await app.request(endpoint, 'GET', undefined, first.cookie)).data.model, 'model-alternative');
    const { rows } = await db.query('SELECT * FROM reg_model_profiles');
    assert.equal(rows.length, 2);
    assert.ok(!JSON.stringify(rows).includes(key));
    assert.ok(rows.every(row => !first.cookie.endsWith(row.id) && !independent.cookie.endsWith(row.id)));
  } finally {
    await app.close();
    await db.close();
  }
});
