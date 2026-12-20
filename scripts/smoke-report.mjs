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
  await wiki.goto(base + '/regwiki?view=assistant');
  await openSettings(wiki);
  await wiki.getByText('当前浏览器尚未保存模型配置。').waitFor();
  await wiki.getByLabel('API Key', { exact: true }).fill(apiKey);
  await wiki.getByRole('button', { name: '保存配置' }).click();
  await wiki.getByText('已保存，三个产品均可使用。').waitFor();
  await wiki.reload();
  await wiki.getByText('当前使用 DeepSeek').waitFor();
  assert.equal(await wiki.getByLabel('API Key', { exact: true }).inputValue(), '');
  await wiki.getByRole('link', { name: '返回 RegWiki' }).click();
  await wiki.getByLabel('你的问题').fill('汇发〔2025〕47号针对跨境贸易轧差净额结算有哪些要求？');
  await wiki.getByRole('button', { name: '生成带引用的回答' }).click();
  await wiki.getByText('按交易实需核对结算要件。').waitFor();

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
