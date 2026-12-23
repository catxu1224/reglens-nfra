import test from 'node:test';
import assert from 'node:assert/strict';
import { reflowPdf, flowingPages } from '../regwiki-reading.mjs';
import { hasRegWikiCorpus, readCorpusBody } from '../server/regwiki-corpus.mjs';

test('PDF reading joins wrapped text while preserving structure and columns', () => {
  const text = '第一章 总则\n第一条 规定适用于所有符合条件的金融机\n构。\n第二条 具体要求如下：\n（一）项目一\n（二）项目二\n\n序号    名称    数值\n01    机构    123\n问：业务如何办理？\n答：见附件。';
  assert.equal(reflowPdf(text), text.replace('机\n构','机构'));
});

test('SAFE p38 joins splits inside questions and answers', { skip: !hasRegWikiCorpus }, async () => {
  const page = (await readCorpusBody(null, 'safe-5-2')).pages.find(p => p.page === 38);
  const output = reflowPdf(page.text);
  assert.match(output, /如何理解？是否包括/);
  assert.match(output, /专用账户进行管理吗？\n答：/);
  assert.match(output, /出口保理、出口贴现/);
  assert.equal(output.replace(/\s/g,''), page.text.replace(/\s/g,''));
});

test('continuous reading joins split sentences, keeps article boundaries and handles numbering after covers', () => {
  const pages = ['封面。', '目录。', '1\n第五条 落实监督检', '2\n查要求，保留金额100元。', '3\n第六条 新条款。'];
  assert.equal(flowingPages(pages.map((text,i) => ({page:i+1,text}))).join(''),
    '封面。\n目录。\n第五条 落实监督检查要求，保留金额100元。\n第六条 新条款。');
  assert.equal(flowingPages([{page:60,text:'审核\n60'}, {page:61,text:'61'}, {page:62,text:'资料。\n62'}]).join(''), '审核资料。');
});
