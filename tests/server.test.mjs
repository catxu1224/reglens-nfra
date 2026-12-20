import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { parse } from 'csv-parse/sync';
import { test } from 'node:test';
import { createApp, PENALTIES_QUERY } from '../server/app.mjs';

test('API serves database rows and does not expose seed files', async () => {
  const queries = [];
  const pool = {
    async query(sql) {
      queries.push(sql);
      if (sql === 'SELECT 1') return { rows: [{ '?column?': 1 }] };
      return { rows: [{
        source_key: 'a'.repeat(64),
        '被处罚单位（公司）': '示例银行',
        '被处罚个人': '张某',
        '机构大类': '银行',
        '处罚对象': '个人',
        '发布时间': '2024-01-02',
      }] };
    },
  };
  const server = createApp(pool).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const response = await fetch(`${base}/api/penalties`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const payload = await response.json();
    assert.equal(payload.count, 1);
    assert.equal(payload.source, 'postgresql');
    assert.equal(payload.rows[0]['机构大类'], '银行');
    assert.equal(payload.rows[0]['处罚对象'], '个人');
    assert(queries.includes(PENALTIES_QUERY));
    const pages = [
      ['/', /金融监管与合规/],
      ['/reglens', /id="overviewView"/],
      ['/regwiki', /银行监管数据报送知识百科/],
      ['/reginsight', /外规内化工作台/],
    ];
    for (const [path, heading] of pages) {
      const page = await fetch(`${base}${path}`);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.match(html, heading);
      assert(html.includes(`href="${path}" aria-current="page"`));
      for (const [destination] of pages) {
        assert(html.includes(`href="${destination}"`));
      }
    }
    assert.equal((await fetch(`${base}/reg-series.css`)).status, 200);
    assert.equal((await fetch(`${base}/data/china-provinces.json`)).status, 200);
    assert.equal((await fetch(`${base}/seeds/nfra_penalties.csv`)).status, 404);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('API serves the seed snapshot when the database is not configured', async () => {
  const server = createApp(null).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/penalties`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.source, 'seed');
    const seedRows = (await Promise.all(['nfra_penalties.csv', 'nfra_penalties_incremental.csv'].map(async name =>
      parse(await readFile(new URL(`../seeds/${name}`, import.meta.url), 'utf8'),
        { bom: true, columns: true, skip_empty_lines: true })
    ))).flat();
    assert.equal(payload.count, seedRows.length);
    assert.equal(payload.rows.length, seedRows.length);
    assert.equal(payload.rows.some(row => row['发布时间'] === '2026-11-12'), true);
    assert.equal(payload.rows[0]['机构大类'] !== undefined, true);
    const health = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal((await health.json()).status, 'seed_only');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('PBOC seed API is separate from NFRA and rejects unknown regulators', async () => {
  const server = createApp(null).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/penalties?regulator=pboc`);
    assert.equal(response.status, 200);
    const payload = await response.json();
    const seed = parse(await readFile(new URL('../seeds/pboc_penalties.csv', import.meta.url), 'utf8'), { bom: true, columns: true });
    assert.equal(payload.count, seed.length);
    assert(payload.rows.every(row => new URL(row['处罚书url']).hostname.endsWith('.pbc.gov.cn')));
    assert(payload.rows.every(row => row['处罚机关'].startsWith('中国人民银行'))); 
    assert.equal((await fetch(`${base}/api/penalties?regulator=invalid`)).status, 400);
    const fields = await (await fetch(`${base}/api/pboc/notice-fields`)).json();
    assert(fields.rows.length > 0);
    assert(seed.every(record=>fields.rows.some(row=>row.notice_url===record['处罚书url'])));
    assert(fields.rows.every(row => new URL(row.notice_url).hostname.endsWith('.pbc.gov.cn')));
    assert(fields.rows.some(row => row.decision_date && row.disclosure_period));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
