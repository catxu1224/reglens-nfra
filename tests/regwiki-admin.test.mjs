import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../server/app.mjs';
import { seedKnowledge } from '../server/knowledge.mjs';

test('RegWiki drafts, releases, shared catalog, corrections and audit are connected', async () => {
  const db = new PGlite();
  let server;
  try {
    for (const name of ['003_create_reg_knowledge.sql', '005_regwiki_editorial.sql', '006_regwiki_imports.sql', '011_regwiki_download_grants.sql', '013_regwiki_import_search.sql']) {
      await db.exec(await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    }
    const pool = {
      query: (...args) => db.query(...args),
      connect: async () => ({ query: (...args) => db.query(...args), release() {} }),
    };
    await seedKnowledge(pool);
    server = createApp(pool, { adminKey: 'test-admin-key' }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    async function request(path, { method = 'GET', body, admin = false, status = 200 } = {}) {
      const response = await fetch(base + path, {
        method,
        headers: {
          ...(admin && { Authorization: 'Bearer test-admin-key' }),
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
      });
      const data = await response.json();
      assert.equal(response.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
      return data;
    }
    const admin = '/api/regwiki/admin';
    await request(`${admin}/content`, { status: 401 });
    await request(`${admin}/audit`, { status: 401 });
    const { id } = await request(`${admin}/content`, { admin: true, method: 'POST', status: 201, body: { kind: 'document', title: '测试合规制度' } });
    const content = `${admin}/content/${id}`;
    const save = (title, revision, status = 200) => request(content, {
      admin: true, status, method: 'PATCH', body: { title, data: { plain_text: '第一条　测试正文。' }, revision },
    });
    const transition = (action, revision, status = 200) => request(`${content}/transition`, {
      admin: true, method: 'POST', status, body: { action, revision },
    });
    const catalog = () => request('/api/knowledge');
    await save('测试合规制度', 1);
    await save('过期编辑', 1, 409);
    assert(!(await catalog()).nodes.some(node => node.id === id));
    await transition('publish', 2, 409);
    await transition('submit', 2);
    assert(!(await catalog()).nodes.some(node => node.id === id));
    await transition('return', 3);
    await save('测试合规制度', 4);
    await transition('submit', 5);
    assert.equal((await transition('publish', 6)).version, 1);
    assert.equal((await catalog()).nodes.find(node => node.id === id).data.plain_text, '第一条　测试正文。');

    await save('测试合规制度修订', null);
    assert.equal((await catalog()).nodes.find(node => node.id === id).title, '测试合规制度');
    await transition('submit', 1);
    assert.equal((await transition('publish', 2)).version, 2);
    const { versions } = await request(content, { admin: true });
    assert.deepEqual(versions.map(v => v.title), ['测试合规制度修订', '测试合规制度']);

    const correction = await request('/api/regwiki/corrections', {
      method: 'POST', status: 201, body: { nodeId: id, category: '内容错误', description: '请核对正文。', source: 'https://example.org/' },
    });
    await request(`${admin}/corrections`, { status: 401 });
    const correctionPath = `${admin}/corrections/${correction.id}`;
    await request(correctionPath, { admin: true, method: 'PATCH', body: { status: 'processing', note: '已受理' } });
    await request(correctionPath, { admin: true, method: 'PATCH', body: { status: 'resolved', note: '已核对' } });
    await request(correctionPath, { admin: true, method: 'PATCH', status: 409, body: { status: 'rejected', note: '重复操作' } });
    const { items } = await request(`${admin}/corrections?status=resolved`, { admin: true });
    assert.equal(items[0].id, correction.id);

    await transition('offline', null);
    assert(!(await catalog()).nodes.some(node => node.id === id));
    await request(`/api/knowledge/graph/${id}`, { status: 404 });
    const directory = 'safe/fx-1-4';
    const unassigned = await fetch(`${base}${admin}/imports?filename=unassigned.txt&tag=validation`, {
      method: 'POST', headers: { Authorization: 'Bearer test-admin-key', 'Content-Type': 'application/octet-stream' },
      body: '规则正文',
    });
    assert.equal(unassigned.status, 400);
    const upload = await fetch(`${base}${admin}/imports?${new URLSearchParams([['filename', '制度原稿.txt'], ['directory', directory], ['tag', 'collection-spec'], ['tag', 'faq']])}`, {
      method: 'POST', headers: { Authorization: 'Bearer test-admin-key', 'Content-Type': 'application/octet-stream' },
      body: '原始制度正文',
    });
    const imported = await upload.json();
    assert.equal(upload.status, 201, JSON.stringify(imported));
    const importedDraft = await request(`${admin}/content/${imported.draftId}`, { admin: true });
    assert.equal(importedDraft.item.data.plain_text, '原始制度正文');
    assert.equal(importedDraft.item.data.reporting_directory, directory);
    assert.deepEqual(importedDraft.item.data.reporting_tags, ['collection-spec', 'faq']);
    const importedPath = `${admin}/content/${imported.draftId}`;
    await request(importedPath, {
      method: 'PATCH', admin: true, status: 400,
      body: { title: importedDraft.item.title, revision: importedDraft.item.revision, data: { reporting_directory: 'safe/invalid' } },
    });
    await request(importedPath, {
      method: 'PATCH', admin: true, status: 400,
      body: { title: importedDraft.item.title, revision: importedDraft.item.revision, data: { reporting_tags: ['invalid'] } },
    });
    await request(importedPath, {
      method: 'PATCH', admin: true,
      body: { title: importedDraft.item.title, revision: importedDraft.item.revision,
        data: { ...importedDraft.item.data, reporting_tags: ['collection-spec', 'validation'] } },
    });
    const edited = (await request(importedPath, { admin: true })).item;
    await request(importedPath + '/transition', {
      method: 'POST', admin: true, body: { action: 'submit', revision: edited.revision },
    });
    const reviewing = (await request(importedPath, { admin: true })).item;
    await request(importedPath + '/transition', {
      method: 'POST', admin: true, body: { action: 'publish', revision: reviewing.revision },
    });
    const published = (await catalog()).nodes.find(node => node.id === imported.draftId);
    assert.equal(published.data.reporting_directory, directory);
    assert.deepEqual(published.data.reporting_tags, ['collection-spec', 'validation']);
    const original = await fetch(`${base}${admin}/imports/${imported.id}/file`, { headers: { Authorization: 'Bearer test-admin-key' } });
    assert.equal(await original.text(), '原始制度正文');
    const invalid = await fetch(`${base}${admin}/imports?filename=invalid.pdf`, {
      method: 'POST', headers: { Authorization: 'Bearer test-admin-key', 'Content-Type': 'application/octet-stream' },
      body: 'not a PDF',
    });
    assert.equal(invalid.status, 422);
    const imports = (await request(`${admin}/imports`, { admin: true })).items;
    assert.deepEqual(new Set(imports.map(item => item.status)), new Set(['succeeded', 'failed']));
    assert(!imports.some(item => Object.hasOwn(item, 'source')));
    const { id: unfiled } = await request(`${admin}/content`, { admin: true, method: 'POST', status: 201,
      body: { kind: 'document', title: '检核说明' } });
    const unfiledPath = `${admin}/content/${unfiled}`;
    await request(unfiledPath, { method: 'PATCH', admin: true,
      body: { title: '检核说明', revision: 1, data: { plain_text: '检核规则正文', reporting_tags: ['validation'] } } });
    await request(unfiledPath + '/transition', { method: 'POST', admin: true, status: 400,
      body: { action: 'submit', revision: 2 } });
    assert.ok(!(await catalog()).nodes.some(node => node.id === unfiled));
    const { id: workbook } = await request(`${admin}/content`, { admin: true, method: 'POST', status: 201,
      body: { kind: 'report', title: '报送清单' } });
    const workbookPath = `${admin}/content/${workbook}`;
    const reviewPath = workbookPath + '/transition';
    const previewPath = `${base}/api/regwiki/workbooks/${workbook}`;
    const submit = { method: 'POST', admin: true, body: { action: 'submit', revision: 1 } };
    await request(reviewPath, { ...submit, status: 400 });
    await db.query(`INSERT INTO regwiki_imports (id, filename, sha256, source, status, draft_id, summary)
      VALUES (gen_random_uuid(), '清单.xlsx', $1, $2, 'succeeded', $3, $4)`,
      ['a'.repeat(64), Buffer.from('original file'), workbook, { sheet_count: 1, sheets: [{ name: '字段清单', preview: [['字段']] }] }]);
    const viewerFile = `${base}/api/regwiki/files/${workbook}`;
    assert.equal((await fetch(previewPath)).status, 404);
    assert.equal((await fetch(viewerFile)).status, 404);
    assert.equal((await fetch(viewerFile + '/download')).status, 403);
    await request(reviewPath, submit);
    await request(reviewPath, { method: 'POST', admin: true, body: { action: 'publish', revision: 2 } });
    assert.equal((await fetch(previewPath).then(response => response.json())).sheets[0].name, '字段清单');
    const endpoint = admin + '/download-grants';
    await request(endpoint, { method: 'POST', status: 401, body: { scope: workbook } });
    assert.equal((await fetch(previewPath + '/download')).status, 403);
    assert.equal((await fetch(viewerFile + '/download')).status, 403);
    assert.equal((await fetch(viewerFile + '/original')).status, 403);
    assert.equal((await fetch(viewerFile).then(response => response.json())).format, 'xlsx');
    const { token } = await request(endpoint, { method: 'POST', admin: true, status: 201, body: { scope: workbook } });
    const auth = { headers: { Authorization: 'Bearer ' + token } };
    assert.equal(await fetch(previewPath + '/download', auth).then(response => response.text()), 'original file');
    assert.equal(await fetch(viewerFile + '/download', auth).then(response => response.text()), 'original file');
    assert.equal((await fetch(viewerFile + '/original', auth)).status, 404);
    assert.equal((await fetch(`${base}/api/regwiki/files/${imported.draftId}/download`, auth)).status, 403);
    await db.query("UPDATE regwiki_download_grants SET expires_at = now() - interval '1 minute' WHERE file_scope = $1", [workbook]);
    assert.equal((await fetch(viewerFile + '/download', auth)).status, 403);
    const renewal = await request(endpoint, { method: 'POST', admin: true, status: 201, body: { scope: workbook } });
    assert.equal((await fetch(base + '/regwiki/viewer')).status, 200);
    await request(reviewPath, { method: 'POST', admin: true, body: { action: 'offline' } });
    assert.equal((await fetch(previewPath)).status, 404);
    assert.equal((await fetch(viewerFile + '/download', { headers: { Authorization: 'Bearer ' + renewal.token } })).status, 404);
    const events = (await request(`${admin}/audit`, { admin: true })).items.map(item => item.action);
    assert(events.includes('correction:resolved') && events.includes('offline'));
    assert.equal((await fetch(base + '/regwiki/admin')).status, 200);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await db.close();
  }
});
