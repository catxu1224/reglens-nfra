import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createApp } from '../server/app.mjs';

const directory = await mkdtemp(join(tmpdir(), 'reg-browser-profile-'));
const apiKey = 'test-key-123';
let reportCalls = 0;
let knowledgeCalls = 0;
const completion = content => Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
const server = createApp(null, {
  modelProfileDirectory: directory,
  reportAiFetch: async (url, options) => {
    const { model, messages } = JSON.parse(options.body);
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey);
    assert.equal(model, reportCalls < 2 ? 'deepseek-flash' : 'qwen-plus');
    assert.match(url, reportCalls < 2 ? /api\.deepseek\.com/ : /dashscope-intl\.aliyuncs\.com/);
    assert.equal(JSON.parse(messages[1].content).period, '2026年10月');
    if (++reportCalls === 2) return new Response(null, { status: 402 });
    if (reportCalls === 4) return new Response(null, { status: 401 });
    return completion({ summary: '本期信贷管理处罚较多。', recommendations: ['核对授信流程。'], legalNotes: [] });
  },
  regwikiQaFetch: async (_url, options) => {
    ++knowledgeCalls;
    assert.equal(options.headers.Authorization, 'Bearer ' + apiKey);
    if (knowledgeCalls === 3) return new Response(null, { status: 402 });
    const { messages } = JSON.parse(options.body);
    const { sources } = JSON.parse(messages[1].content);
    if (!sources) {
      assert.equal(JSON.parse(options.body).stream, true);
      const stream = new ReadableStream({
        start(controller) {
          const send = content => controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n'));
          send('先显示第一段');
          setTimeout(() => {
            send('，随后显示第二段。');
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
            controller.close();
          }, 650);
        },
      });
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
    }
    return completion({ insufficient: false, claims: [{
      text: '按交易实需核对结算要件。', citations: [{ id: sources[0].id, quote: sources[0].excerpt.slice(0, 28) }],
    }] });
  },
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const openSettings = page => page.getByRole('navigation', { name: '系列产品导航' }).getByRole('link', { name: '模型设置' }).click();
  async function choosePeriod() {
    await page.locator('#generateReport:not([disabled])').waitFor({ timeout: 30000 });
    await page.locator('#periodFilter .multi-trigger').click();
    await page.locator('#periodFilter input[data-leaf][value="2026-10"]').check();
    await page.locator('#periodFilter .multi-trigger').click();
  }

  await page.goto(base);
  await page.getByRole('navigation', { name: '系列产品导航' }).getByRole('link', { name: 'RegLens' }).click();
  await choosePeriod();
  await page.locator('#generateReport').click();
  await page.locator('#aiSettingsStatus').getByRole('link', { name: '前往模型设置' }).waitFor();
  assert.equal(reportCalls, 0);

  const wiki = await context.newPage();
  await wiki.goto(base + '/regwiki');
  await wiki.locator('#qaAsk').waitFor();
  assert.equal(await wiki.title(), 'RegWiki｜银行业监管知识百科');
  assert.equal(await wiki.locator('.reg-nav a[href="/regwiki"]').innerText(), 'RegWiki');
  assert.equal(await wiki.locator('.knowledge-counts strong').count(), 4);
  assert.equal(await wiki.locator('.wiki-nav a[href="?view=assistant"]').count(), 0);
  assert.equal(await wiki.locator('#wikiNav a[href="?view=search"]').count(), 0);
  assert.equal(await wiki.locator('#wikiNav a[href="?view=document"]').count(), 1);
  assert.deepEqual(await wiki.locator('#wikiNav > a, #wikiNav > details > summary').evaluateAll(items =>
    items.map(item => item.lastChild.textContent.trim())), ['工作台', '监管制度文档库', '监管报送', '知识关联', '管理后台']);
  assert.deepEqual(await wiki.locator('#wikiNav > details').last().locator('a').allTextContents(),
    ['监管术语与标准', '业务合规约束库', '能力评估框架', '共享知识图谱', '年报与披露资料', '金融机构名单', '专题研究', '收藏与历史']);
  assert.equal(await wiki.locator('#wikiNav > a:nth-child(2)').getAttribute('href'), '?view=document');
  assert.equal(await wiki.locator('h1').innerText(), '银行业监管知识百科');
  const total = await wiki.locator('.knowledge-counts strong').first().innerText();
  assert.equal(await wiki.locator('.topbar .subtitle').innerText(), `共 ${total} 条知识资料`);
  assert.equal(await wiki.locator('.knowledge-exact label').count(), 5);
  await wiki.locator('.knowledge-search input[type=search]').fill('商业银行资本管理办法');
  await wiki.locator('.knowledge-exact select[name=regulator]').selectOption('nfra');
  await wiki.locator('.knowledge-search button').click();
  await wiki.waitForURL(/view=document/);
  await wiki.locator('.knowledge-items h3 a').first().waitFor();
  assert.match(await wiki.locator('.knowledge-items h3').first().innerText(), /商业银行资本管理办法/);
  await wiki.locator('#wikiNav > a[href="?view=document"][aria-current=page]').waitFor();
  await wiki.goto(base + '/regwiki?view=search&q=资本&regulator=nfra');
  await wiki.locator('.knowledge-search').waitFor();
  assert.equal(new URL(wiki.url()).searchParams.get('view'), 'document');
  assert.equal(await wiki.locator('.knowledge-search input[type=search]').inputValue(), '资本');
  assert.equal(await wiki.locator('select[name=regulator]').inputValue(), 'nfra');
  await wiki.goto(base + '/regwiki');
  const field = wiki.getByLabel('你的问题');
  await field.fill('测试换行');
  await field.press('Control+Enter');
  assert.equal(await field.inputValue(), '测试换行\n');
  await wiki.locator('#qaShortcut').selectOption('modifier');
  await openSettings(wiki);
  await wiki.getByText('当前浏览器尚未保存模型配置。').waitFor();
  await wiki.getByLabel('API Key', { exact: true }).fill(apiKey);
  await wiki.getByRole('button', { name: '保存配置' }).click();
  await wiki.getByText('已保存，三个产品均可使用。').waitFor();
  await wiki.reload();
  await wiki.getByText('当前使用 DeepSeek').waitFor();
  assert.equal(await wiki.getByLabel('API Key', { exact: true }).inputValue(), '');
  await wiki.getByRole('link', { name: '返回 RegWiki' }).click();
  await field.fill('汇发〔2025〕47号针对跨境贸易轧差净额结算有哪些要求？');
  assert.equal(await wiki.locator('#qaShortcut').inputValue(), 'modifier');
  await field.press('Enter');
  assert.ok((await field.inputValue()).endsWith('\n'));
  await field.press('Control+Enter');
  await wiki.getByText('按交易实需核对结算要件。').waitFor();
  await wiki.locator('.qa-ref').first().click();
  assert.equal(new URL(wiki.url()).hash, '#qa-evidence-S1');
  assert.equal(await wiki.locator('#qa-evidence-S1 details').getAttribute('open'), '');

  const reader = await context.newPage();
  for (const [path, selector] of [
    ['/regwiki?view=document&id=safe-9', '.pdf-flow:has(#source-page-60)'],
    ['/regwiki/viewer?id=safe-9', '.pdf-flow:has(#page-60)'],
  ]) {
    await reader.goto(base + path);
    const paragraph = reader.locator(selector);
    assert.match(await paragraph.textContent(), /监督检查；银行应当配合/);
    assert.doesNotMatch(await paragraph.textContent(), /PDF 第|\n6[0-4]\n/);
    if (path.includes('/viewer')) {
      await reader.getByText('查看原始换行', {exact:true}).click();
      await reader.getByText('恢复网页排版', {exact:true}).click();
    } else {
      assert.doesNotMatch(await reader.locator('.knowledge-corpus').innerText(), /汇编原件与正文|查看原始换行|汇编 · 收录截至/);
      assert.ok(await reader.locator('.knowledge-corpus a[href="#source-page-61"]').count());
    }
    let previous = 0;
    for (const width of [390, 1440, 1920]) {
      await reader.setViewportSize({ width, height: 900 });
      const sizes = await paragraph.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [el.clientWidth, Math.max(...Array.from(range.getClientRects(), r => r.width)), document.documentElement.scrollWidth];
      });
      assert.ok(sizes[0] > previous && sizes[1] > sizes[0] * .93);
      assert.equal(sizes[2], width);
      previous = sizes[0];
    }
  }
  await reader.close();

  const insight = await context.newPage();
  await insight.goto(base + '/reginsight?id=safe-202606-31');
  await insight.getByRole('button', { name: '提炼外规要求' }).click();
  await insight.getByRole('button', { name: '将草稿追加到外规条款' }).click();
  assert.match(await insight.getByLabel('外规条款及业务要求').inputValue(), /按交易实需核对结算要件/);
  assert.equal(knowledgeCalls, 2);

  await page.locator('#regenerateReport').click();
  await page.getByText('本期信贷管理处罚较多。').waitFor();
  assert.match(await page.locator('#reportBody h2').innerText(), /2026年10月/);
  assert.equal(await page.locator('.report-chart-card').count(), 4);
  assert.equal(await page.locator('.report-fine').count(), 10);
  assert.equal(await page.locator('#reportPrint').isEnabled(), true);
  if (process.env.REPORT_SCREENSHOT) await page.screenshot({ path: process.env.REPORT_SCREENSHOT, fullPage: true });
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('#reportView').evaluate(element => getComputedStyle(element).display), 'block');
  assert.equal(await page.locator('.sidebar').evaluate(element => getComputedStyle(element).display), 'none');
  assert.equal(await page.locator('.reg-header').isVisible(), false);
  await page.emulateMedia({ media: 'screen' });

  await wiki.getByRole('button', { name: '生成带引用的回答' }).click();
  await wiki.getByText(/DeepSeek API 账户余额不足/).waitFor();
  await wiki.getByRole('heading', { name: '检索证据' }).waitFor();
  await wiki.bringToFront();
  const mode = wiki.locator('select[name=answerMode]');
  assert.equal(await mode.inputValue(), 'smart');
  await field.fill('金融许可证号在哪个网站上可以查询到？');
  await field.press('Control+Enter');
  const service = wiki.locator('.qa-service a');
  await service.waitFor();
  assert.equal(await service.getAttribute('href'), 'https://xkz.nfra.gov.cn/jr/');
  await wiki.locator('#qaAsk[data-state=idle]').waitFor();
  assert.equal(knowledgeCalls, 3);
  await field.fill('大熊猫一般生活在什么地方？');
  await field.press('Control+Enter');
  await wiki.getByText('先显示第一段', { exact: true }).waitFor({ timeout: 4000 });
  assert.equal(await wiki.locator('#qaAsk').getAttribute('data-state'), 'running');
  await wiki.getByText('先显示第一段，随后显示第二段。').waitFor();
  await wiki.locator('#qaAsk[data-state=idle]').waitFor();
  await wiki.getByRole('heading', { name: 'AI 补充分析' }).waitFor();
  await mode.selectOption('strict');
  await field.press('Control+Enter');
  await wiki.getByText('当前范围内没有找到足够的证据。').waitFor();
  assert.equal(knowledgeCalls, 4);
  await mode.selectOption('general');
  await field.press('Control+Enter');
  await wiki.getByRole('heading', { name: '通用模型回答' }).waitFor();
  await wiki.locator('#qaAsk[data-state=idle]').waitFor();
  assert.equal(knowledgeCalls, 5);
  assert.equal(await wiki.locator('.qa-ref').count(), 0);
  await page.locator('#regenerateReport').click();
  await page.locator('#reportStatus').getByText(/DeepSeek API 账户余额不足/).waitFor();

  await openSettings(wiki);
  await wiki.getByText('当前使用 DeepSeek').waitFor();
  await wiki.getByLabel('模型服务商').selectOption('qwen');
  await wiki.getByLabel('API Key 地域').selectOption('singapore');
  await wiki.getByLabel('API Key', { exact: true }).fill(apiKey);
  await wiki.getByRole('button', { name: '保存配置' }).click();
  await wiki.getByText('已保存，三个产品均可使用。').waitFor();
  await page.locator('#regenerateReport').click();
  await page.getByText('本期信贷管理处罚较多。').waitFor();
  await page.locator('#regenerateReport').click();
  await page.locator('#reportStatus').getByText('API Key 无效、地域不匹配或无权调用该模型。').waitFor();
  assert.equal(await page.locator('#reportPrint').isEnabled(), false);

  const independent = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await independent.goto(base + '/settings/model');
  await independent.getByText('当前浏览器尚未保存模型配置。').waitFor();
  assert.equal(await independent.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await wiki.getByRole('button', { name: '清除配置' }).click();
  await wiki.getByText('已清除当前浏览器的模型配置。').waitFor();
  await page.locator('#regenerateReport').click();
  await page.locator('#aiSettingsStatus').getByRole('link', { name: '前往模型设置' }).waitFor();
  assert.equal(reportCalls, 4);
  console.log('Shared model browser smoke passed across RegWiki, RegLens and RegInsight.');
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
