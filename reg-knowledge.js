import { enablePdfReading, pdfArticle } from './regwiki-reading.mjs?v=4';
import { qaAgency, qaCollection, matchesQaScope, qaDocumentLimit, reportingDirectoryList, reportingDirectoryById, safeReportingManual, reportingFileTags, reportingFileTagNames } from './reporting-directories.mjs?v=3';
import { modelErrorMessage, modelProviderNames, readModelProfile } from './model-settings.js?v=4';
const workspace = document.querySelector('#knowledgeWorkspace');
const params = new URLSearchParams(location.search);
const product = workspace.dataset.product;
if (product === 'wiki' && params.get('view') === 'search') {
  params.set('view', 'document');
  history.replaceState(history.state, '', location.pathname + '?' + params + location.hash);
}
const view = params.get('view') === 'assistant' ? 'home' : params.get('view') || 'home';
const query = params.get('q') || '';
const requestedId = params.get('id');
const regulators = { nfra: '国家金融监督管理总局', pboc: '中国人民银行', safe: '国家外汇管理局' };
const precision = Object.fromEntries(['regulator', 'issuer', 'year', 'document_code', 'official_catalog'].map(
  key => [key, (params.get(key) || '').trim()]
));

const labels = {
  document: '监管制度文档库', term: '监管术语与标准', constraint: '业务合规约束库',
  framework: '能力评估框架', report: '监管报表库', metric: '监管指标库',
  quality: '监管数据质量', annual: '年报与披露资料', institution: '金融机构名单',
  topic: '专题研究', system: '监管报送体系', penalty: '关联处罚',
  graph: '共享知识图谱', assistant: '知识问答', saved: '收藏与历史',
};
const fields = {
  document_code: '文号', related_document_code: '所涉制度文号', publish_year: '发布年份', issuing_agency: '发文机关', source_as_of: '汇编截止日期', catalog_number: '汇编编号', document_type: '制度类型', validity: '原库标注的效力',
  publish_date: '发布日期', effective_date: '生效日期', category: '主题', code: '编码',
  unit: '单位', definition: '定义', formula: '计算公式', requirement_text: '监管要求',
  applicability: '适用范围', english_name: '英文名称', abbreviation: '缩写', term_type: '术语类型',
  frequency: '报送频度', report_type: '类型', applicable_scope: '适用范围', report_year: '报告年度',
  publication: '资料状态', region: '地区', short_name: '简称', institution_type: '机构类型', regulator: '汇编归属',
  disclosure_status: '披露状态', constraint_type: '约束类别', basis: '依据', severity: '原型风险级别',
};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const wikiUrl = (section, id) => `/regwiki?view=${encodeURIComponent(section)}${id ? `&id=${encodeURIComponent(id)}` : ''}`;
const reportingUrl = directory => '/regwiki?view=reporting' + (directory ? '&directory=' + encodeURIComponent(directory) : '');
const insightUrl = id => `/reginsight?id=${encodeURIComponent(id || '')}`;
const linkFor = node => node.kind === 'penalty'
  ? `/reglens?case=${encodeURIComponent(node.id)}`
  : wikiUrl(node.kind, node.id);
const note = '<p class="knowledge-notice">制度汇编按所附资料的截止日期收录。效力、修订标记和表格请以正式原文及监管机关公告为准。</p>';
const settingsUrl = () => '/settings/model?return=' + encodeURIComponent(location.pathname + location.search);
const empty = '<p>未找到匹配的资料。</p>';

async function getJSON(url) {
  const result = await fetch(url);
  if (!result.ok) throw new Error(`HTTP ${result.status}`);
  return result.json();
}

function heading(title, description) {
  return `<header class="topbar"><div>
    <p class="eyebrow">${product === 'wiki' ? 'REGWIKI' : 'REGINSIGHT'}</p>
    <h1>${escape(title)}</h1><p class="subtitle">${escape(description)}</p>
  </div></header>`;
}

function catalogForm(section, value, placeholder, nodes) {
  const select = (key, label, values) => `<label>${label}<select name="${key}"><option value="">全部</option>${
    values.map(([value, name]) => `<option value="${escape(value)}"${precision[key] === String(value) ? ' selected' : ''}>${escape(name)}</option>`).join('')
  }</select></label>`;
  let exact = '';
  if (nodes) {
    const docs = nodes.filter(node => node.kind === 'document' && (!precision.regulator || precision.regulator === node.data.regulator));
    const issuers = [...new Set(docs.flatMap(({ data }) => data.issuing_agencies || [data.issuing_agency]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const years = [...new Set(docs.map(({ data }) => data.publish_year || Number(data.publish_date?.slice(0, 4))).filter(Boolean))].sort((a, b) => b - a);
    exact = `<fieldset class="knowledge-exact"><legend>制度精确筛选</legend>
      ${select('regulator', '汇编归属', Object.entries(regulators))}
      ${select('issuer', '发文机关', issuers.map(x => [x, x]))}
      ${select('year', '发布年份', years.map(x => [x, x]))}
      ${select('official_catalog', '官方目录', [['2026-06-30', 'SAFE · 2026-06-30']])}
      <label>完整文号<input name="document_code" value="${escape(precision.document_code)}" maxlength="100"></label>
    </fieldset>`;
  }
  return `<form class="knowledge-search" action="/regwiki">
    <input type="hidden" name="view" value="${escape(section)}">
    <input type="search" name="q" value="${escape(value)}" placeholder="${escape(placeholder)}" aria-label="${escape(placeholder)}" maxlength="120">
    <button type="submit">搜索</button>
    ${exact}
  </form>`;
}

function reportingTagBadges(data) {
  const labels = (data.reporting_tags || []).map(tag => reportingFileTagNames.get(tag)).filter(Boolean);
  return labels.length ? `<ul class="reporting-tag-list" aria-label="报送资料标签">${labels.map(label =>
    `<li>${escape(label)}</li>`).join('')}</ul>` : '';
}

const downloadRequestUrl = scope => '/regwiki/viewer?download=' + encodeURIComponent(scope);
const viewerUrl = id => '/regwiki/viewer?id=' + encodeURIComponent(id);

function cards(nodes, graph = false) {
  return nodes.length ? `<div class="knowledge-items">${nodes.map(node => {
    const { data } = node;
    const metadata = [labels[node.kind], data.document_code || data.code, data.publication || data.category || data.publish_date || data.publish_year, regulators[data.regulator], data.validity].filter(Boolean).join(' · ');
    const previewable = !graph && ['document', 'report'].includes(node.kind);
    const openFile = previewable && view === 'reporting';
    return `<article class="panel knowledge-panel"><p>${escape(metadata)}</p>
      <h3><a href="${graph ? wikiUrl('graph', node.id) : openFile ? viewerUrl(node.id) : linkFor(node)}">${escape(node.title)}</a></h3>
      ${previewable ? openFile ? `<p><a href="${linkFor(node)}">资料详情</a></p>`
        : `<p><a href="${viewerUrl(node.id)}">在线预览</a></p>` : ''}
      ${reportingTagBadges(data)}
      <p>${escape(data.summary || data.definition || data.description || data.issuing_agency || data.frequency || '')}</p></article>`;
  }).join('')}</div>` : empty;
}

function relatedLinks(graph) {
  const focus = graph.nodes.find(node => node.id === graph.focus);
  const nodesById = new Map(graph.nodes.map(node => [node.id, node]));
  const listedCases = graph.nodes.some(node => node.kind === 'penalty' && node.id !== graph.focus);
  if (!graph.edges.length) return '<p>暂未记录直接关系。</p>';
  return `<ul>${graph.edges.map(edge => {
    const outgoing = edge.source === graph.focus;
    const node = nodesById.get(outgoing ? edge.target : edge.source);
    return `<li>${escape(edge.relation)}（${outgoing ? '指向' : '来自'}）<a href="${linkFor(node)}">${escape(node.title)}</a>${node.kind !== 'penalty' ? ` · <a href="${wikiUrl('graph', node.id)}">查看关系</a>` : ''}</li>`;
  }).join('')}</ul>${listedCases && focus.kind === 'document' ? '<p>处罚引用最多展示最近 12 条。</p>' : ''}`;
}

function versions(data) {
  return data.versions?.length ? `<h3>版本与来源</h3><ul>${data.versions.map(version => {
    const url = version.source_url;
    return `<li>${escape(version.version_no)} ${escape(version.effective_date || '')}
      ${/^https?:\/\//i.test(url || '') ? ` <a href="${escape(url)}" target="_blank" rel="noreferrer">查看来源（新窗口）</a>` : ''}</li>`;
  }).join('')}</ul>` : '';
}

function reportConfiguration(data) {
  const sections = [['表单', data.forms], ['字段', data.fields], ['校验规则', data.rules]];
  const available = sections.filter(([, items]) => items?.length);
  if (!available.length) return '<p>当前快照尚未提供表样、字段和校验规则。</p>';
  return available.map(([label, items]) => `<details><summary>${label}（${items.length}）</summary><ul>${items.map(item =>
    `<li>${escape([item.code, item.name || item.title, item.description || item.expression].filter(Boolean).join(' · ') || JSON.stringify(item))}</li>`
  ).join('')}</ul></details>`).join('');
}

function renderCorpus(node, body) {
  const { data } = node;
  return `<section class="panel knowledge-panel knowledge-corpus">
    ${body?.sourceDownloads ? `<p><a href="${downloadRequestUrl('source-' + data.source_id)}" target="_blank" rel="noopener">获取汇编原件下载权限</a></p>` : ''}
    ${!body ? '<p>汇编正文暂时无法读取。</p>' : ''}
    ${body && !body.pages.length ? '<p>原汇编标注暂缺或无正文，仅收录目录信息。</p>' : ''}
    ${body?.sections.length ? `<details><summary>条款与章节索引（${body.sections.length}）</summary><ul>${body.sections.map(section =>
      `<li><a href="#source-page-${escape(section.page)}">${escape(section.label)}</a></li>`
    ).join('')}</ul></details>` : ''}
    ${pdfArticle(body?.pages, 'source-page-', escape)}
  </section>`;
}

function renderOfficialBody(body) {
  return `<section class="panel knowledge-panel knowledge-corpus"><h2 id="official-text">官方正文</h2>
    ${body?.text ? `<p class="knowledge-original">${escape(body.text)}</p>` : '<p>正文暂时无法读取。可打开官方原文。</p>'}
    ${(body?.attachments || []).map((attachment, index) => `<details>
      <summary>${escape(attachment.title)}</summary>
      <p><a href="${escape(attachment.url)}" target="_blank" rel="noreferrer">打开官方 PDF</a></p>
      ${!attachment.pages.length ? '<p>此附件请查看 PDF 原件。</p>' : ''}
      ${pdfArticle(attachment.pages, `official-attachment-${index}-page-`, escape)}
    </details>`).join('')}
  </section>`;
}

function workbookPreview(node, workbook) {
  if (!workbook) return '';
  return `<section class="panel knowledge-panel knowledge-corpus"><h2>工作簿预览</h2>
    <p>${escape(workbook.filename)} · ${escape(workbook.sheet_count)} 张工作表 · <a href="${downloadRequestUrl(node.id)}" target="_blank" rel="noopener">获取原件下载权限</a></p>
    ${workbook.sheets.map(sheet => `<details><summary>${escape(sheet.name)}（${escape(sheet.rows)} 行）</summary>
      <div class="workbook-preview" tabindex="0"><table aria-label="${escape(sheet.name)}"><tbody>${sheet.preview.map(row =>
        `<tr>${row.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    </details>`).join('')}</section>`;
}

function detail(node, graph, corpus, workbook) {
  const { data } = node;
  const catalog = data.official_catalog;
  const directory = reportingDirectoryById.get(data.reporting_directory);
  const metadata = Object.entries(fields).filter(([key]) => data[key] != null)
    .map(([key, label]) => `<dt>${label}</dt><dd>${escape(key === 'regulator' ? regulators[data[key]] || data[key] : data[key])}</dd>`).join('');
  return `<p><a href="${wikiUrl(node.kind)}">返回${labels[node.kind]}</a></p>
    ${heading(node.title, data.summary || data.description || labels[node.kind])}
    ${['document', 'report'].includes(node.kind) ? `<p><a href="${viewerUrl(node.id)}">在线预览</a></p>` : ''}${note}
    <div class="knowledge-columns">
      <section class="panel knowledge-panel"><h2>资料详情</h2>${metadata ? `<dl>${metadata}</dl>` : ''}
        ${directory ? `<p>报送体系目录 <a href="${reportingUrl(directory.id)}">${escape(directory.title)}</a></p>` : ''}
        ${reportingTagBadges(data)}
        ${versions(data)}
        ${catalog ? `<p><a href="${escape(catalog.url)}#page=${escape(catalog.page)}" target="_blank" rel="noreferrer">外汇局官方目录</a> · 截至 ${escape(catalog.as_of)} · 第 ${escape(catalog.number)} 项 · ${escape(catalog.category)}</p>` : ''}
        ${catalog?.official_url ? `<p><a href="${escape(catalog.official_url)}" target="_blank" rel="noreferrer">打开外汇局原文</a></p>` : ''}
        ${/^https?:\/\//i.test(data.source_url || '') ? `<p><a href="${escape(data.source_url)}" target="_blank" rel="noreferrer">打开资料原文（新窗口）</a></p>` : ''}
        ${data.plain_text ? `<h3 id="document-text">制度正文</h3><p class="knowledge-original">${escape(data.plain_text)}</p>` : ''}
        ${node.kind === 'document' && !data.plain_text && !data.source_id && !data.official_body ? '<p>当前收录制度摘要。请通过来源核对完整条款。</p>' : ''}
        ${node.kind === 'report' ? reportConfiguration(data) : ''}
        ${(data.explanations || []).map(item => `<details><summary>${escape(item.question)}</summary><p>${escape(item.answer)}</p></details>`).join('')}
        ${(data.domains || []).map(([name, items]) => `<details><summary>${escape(name)}</summary><ul>${items.map(x => `<li>${escape(x)}</li>`).join('')}</ul></details>`).join('')}
        ${(data.levels || []).map(([level, name, description]) => `<details><summary>${escape(level)} ${escape(name)}</summary><p>${escape(description)}</p></details>`).join('')}
      </section>
      <section class="panel knowledge-panel"><h2>知识关联</h2>${relatedLinks(graph)}
        <p><a href="${wikiUrl('graph', node.id)}">在共享知识图谱中查看</a></p>
        ${['document', 'report'].includes(node.kind) ? `<p><a href="${wikiUrl('home', node.id)}">就此资料提问</a>
          ${node.kind === 'document' ? ` · <a href="${insightUrl(node.id)}">在 RegInsight 中内化此制度</a>` : ''}</p>` : ''}
      </section>
    </div>
    ${data.source_id ? renderCorpus(node, corpus) : ''}
    ${data.official_body ? renderOfficialBody(corpus) : ''}${workbookPreview(node, workbook)}`;
}

function match(node) {
  const { data } = node;
  const normalizeCode = value => String(value || '').normalize('NFKC').replace(/\s/g, '').replace(/[\[\]【】]/g, c => c === '[' || c === '【' ? '〔' : '〕');
  const tagTerms = (data.reporting_tags || []).map(tag => reportingFileTagNames.get(tag)).filter(Boolean);
  if (data.reporting_tags?.includes('validation')) tagTerms.push('校验规则');
  const agency = data.regulator || data.reporting_directory?.split('/')[0];
  const searchable = `${node.title} ${JSON.stringify(data)} ${tagTerms.join(' ')}`.normalize('NFKC').toLowerCase();
  const terms = query.normalize('NFKC').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (!precision.regulator || agency === precision.regulator)
    && (!precision.official_catalog || data.official_catalog?.as_of === precision.official_catalog)
    && (!precision.issuer || (data.issuing_agencies || [data.issuing_agency]).includes(precision.issuer))
    && (!precision.year || String(data.publish_year || data.publish_date?.slice(0, 4)) === precision.year)
    && (!precision.document_code || normalizeCode(data.document_code) === normalizeCode(precision.document_code))
    && terms.every(term => searchable.includes(term));
}

function paginatedCards(nodes, graph = false) {
  const size = 30;
  const total = Math.max(1, Math.ceil(nodes.length / size));
  const requestedPage = Number.parseInt(params.get('page'), 10) || 1;
  const page = Math.min(total, Math.max(1, requestedPage));
  const pageUrl = number => {
    const destination = new URLSearchParams(params);
    destination.set('page', number);
    return '/regwiki?' + destination;
  };
  return cards(nodes.slice((page - 1) * size, page * size), graph)
    + (total > 1 ? `<nav class="knowledge-page-links" aria-label="搜索结果分页">
      ${page > 1 ? `<a href="${escape(pageUrl(page - 1))}">上一页</a>` : ''}
      <span>第 ${page} / ${total} 页</span>
      ${page < total ? `<a href="${escape(pageUrl(page + 1))}">下一页</a>` : ''}
    </nav>` : '');
}

function readPersonalList(name) {
  try {
    const values = JSON.parse(localStorage.getItem(`regwiki-${name}`));
    return Array.isArray(values) ? values : [];
  } catch {
    return [];
  }
}

function savePersonalList(name, values) {
  try {
    localStorage.setItem(`regwiki-${name}`, JSON.stringify(values.slice(0, 100)));
    return true;
  } catch {
    return false;
  }
}

function addBookmark(node) {
  savePersonalList('history', [node.id, ...readPersonalList('history').filter(id => id !== node.id)]);
  const button = document.createElement('button');
  button.type = 'button';
  const update = () => {
    const saved = readPersonalList('favorites').includes(node.id);
    button.setAttribute('aria-pressed', String(saved));
    button.textContent = saved ? '取消收藏' : '收藏资料';
  };
  update();
  button.addEventListener('click', () => {
    const ids = readPersonalList('favorites');
    if (savePersonalList('favorites', ids.includes(node.id) ? ids.filter(id => id !== node.id) : [node.id, ...ids])) update();
    else button.textContent = '浏览器无法保存收藏';
  });
  workspace.querySelector('.knowledge-columns section').append(button);
}

function addCorrection(node) {
  const panel = document.createElement('details');
  panel.innerHTML = `<summary>提交纠错</summary><form>
    <label class="knowledge-field">纠错类别<select name="category"><option>内容错误</option><option>资料过期</option><option>来源错误</option><option>补充建议</option></select></label>
    <label class="knowledge-field">问题描述<textarea name="description" required maxlength="3000"></textarea></label>
    <label class="knowledge-field">参考来源（选填）<input name="source" type="url" maxlength="1000"></label>
    <button type="submit">提交纠错</button><p role="status"></p>
  </form>`;
  const form = panel.querySelector('form');
  const button = form.querySelector('button');
  const status = form.querySelector('[role="status"]');
  panel.addEventListener('toggle', async () => {
    if (!panel.open) return;
    try {
      const config = await getJSON('/api/regwiki/status');
      if (!config.database) {
        button.disabled = true;
        status.textContent = '连接共享数据库后可提交纠错。';
      }
    } catch {
      status.textContent = '纠错服务暂时不可用。';
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      const response = await fetch('/api/regwiki/corrections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), nodeId: node.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      form.reset();
      status.textContent = `已提交纠错。记录编号：${data.id}`;
    } catch (error) {
      status.textContent = error.message || '提交未成功，请重试。';
    } finally {
      button.disabled = false;
    }
  });
  workspace.querySelector('.knowledge-columns section').append(panel);
}

function bindFileTabs() {
  const bar = document.querySelector('#fileTabs');
  const desk = bar.parentElement;
  const back = document.querySelector('#returnToWiki');
  const files = new Map();
  let current = null;
  let originY = 0;
  let originLink;

  function activate(tab) {
    if (!current && tab) originY = window.scrollY - bar.offsetHeight;
    current = tab;
    bar.hidden = !files.size;
    workspace.hidden = !!tab;
    desk.classList.toggle('viewing-file', !!tab);
    for (const entry of files.values()) {
      entry.frame.hidden = entry !== tab;
      entry.button.setAttribute('aria-pressed', String(entry === tab));
    }
    if (tab) {
      window.scrollTo(0, 0);
      tab.button.focus({ preventScroll: true });
      tab.button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else {
      window.scrollTo(0, Math.max(0, originY + bar.offsetHeight));
      originLink?.focus({ preventScroll: true });
    }
  }
  back.onclick = () => { if (current) activate(null); };
  workspace.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin || url.pathname !== '/regwiki/viewer' || !url.searchParams.has('id')) return;
    event.preventDefault();
    originLink = link;
    const key = url.href;
    if (files.has(key)) return activate(files.get(key));
    const label = link.closest('article')?.querySelector('h3')?.textContent ||
      workspace.querySelector('h1')?.textContent || '文件预览';
    const item = document.createElement('span');
    const button = document.createElement('button');
    const close = document.createElement('button');
    const frame = document.createElement('iframe');
    frame.className = 'wiki-file-frame';
    frame.title = button.title = button.textContent = label;
    close.textContent = '×';
    close.title = '关闭 ' + label;
    close.setAttribute('aria-label', close.title);
    const tab = { frame, button };
    button.onclick = () => activate(tab);
    close.onclick = () => {
      files.delete(key);
      frame.remove();
      item.remove();
      if (current === tab) activate(null);
      else if (!files.size) bar.hidden = true;
    };
    frame.onload = () => {
      const title = frame.contentDocument?.getElementById('fileTitle')?.textContent;
      if (title && title !== '文件预览') {
        frame.title = button.title = button.textContent = title;
        close.title = '关闭 ' + title;
        close.setAttribute('aria-label', close.title);
      }
    };
    frame.src = url.href;
    item.append(button, close);
    files.set(key, tab);
    bar.append(item);
    desk.append(frame);
    activate(tab);
  });
}

function selectWikiMenu() {
  for (const link of document.querySelectorAll('.wiki-nav a')) {
    const linkView = new URL(link.href).searchParams.get('view') || 'home';
    if (linkView !== view) continue;
    link.classList.add('active');
    link.setAttribute('aria-current', 'page');
    const group = link.closest('details');
    if (group) group.open = true;
    break;
  }
}

const sourceNumber = id => String(id).replace(/^S(?=\d+$)/, '');
function citedText(claim) {
  const refs = new Map(claim.citations.map(({ id, quote }) => [id, quote]));
  const used = new Set();
  function link(id) {
    if (!refs.has(id)) return '';
    used.add(id);
    const number = escape(sourceNumber(id));
    return `<sup><a class="qa-ref" href="#qa-evidence-${escape(id)}" aria-label="查看证据 ${number}" title="${escape(refs.get(id))}">[${number}]</a></sup>`;
  }
  const text = escape(claim.text).replace(/\[(S?\d+)\]/g, (mark, id) => {
    const key = id.startsWith('S') ? id : 'S' + id;
    return refs.has(key) ? link(key) : mark;
  });
  const linkToPage = claim.sourceLink ? ` <a href="${escape(claim.sourceLink)}" target="_blank" rel="noopener noreferrer">打开原文中的查询页 ↗</a>` : '';
  return text + linkToPage + [...refs.keys()].filter(id => !used.has(id)).map(link).join('');
}

function analysisTables(result) {
  if (!result.analysis) return '';
  const { planner, tool, tables } = result.analysis;
  const titles = { field_rules: '字段校验规则明细', validation: '字段非空校验核查', analyze_sheet: '全表统计', match_keys: '跨表关联', compare_keys: '清单比对' };
  return `<section class="qa-analysis" data-tool="${escape(tool)}"><p class="qa-meta">${planner === 'model' ? '模型选择工具' : '本地规则识别'} · ${titles[tool]} · 本地计算</p>
    ${result.sources.map(s => `<p class="qa-method" tabindex="-1" id="qa-evidence-${escape(s.id)}"><a href="${escape(s.wikiUrl)}" target="_blank" rel="noopener">[${escape(sourceNumber(s.id))}] ${escape(s.title)} ↗</a> ${escape(s.excerpt)}</p>`).join('')}
    ${tables.map(table => `<h3>${escape(table.title).replace(/^\[S(\d+)\]/, '[$1]')}</h3><div class="qa-table-scroll" tabindex="0">
      <table><thead><tr>${table.headers.map(h => `<th>${escape(h)}</th>`).join('')}</tr></thead>
      <tbody>${table.rows.map(row => `<tr>${row.map((value,i) => `<td>${table.sheetUrl && !i ? `<a href="${escape(table.sheetUrl)}&amp;row=${Number(value)}" target="_blank" rel="noopener">${escape(value)} ↗</a>` : escape(value)}</td>`).join('')}</tr>`).join('')}</tbody></table>
    </div>`).join('')}</section>`;
}

function modelPanel(general, partial, text = '') {
  const note = general ? '未检索知识库' : partial ? '仅上方结论有原文依据' : '当前范围内未找到足够依据';
  return `<section class="panel knowledge-panel qa-answer qa-model-text"><h2>${general ? '通用模型回答' : 'AI 补充分析'}</h2>
    <small>${note} · 以下内容由模型生成，未经原文核验</small><div>${escape(text)}</div></section>`;
}

function servicePanel(service, guidance = service.guidance) {
  return `<section class="panel knowledge-panel qa-answer qa-service"><h2>官方查询入口</h2>
    <a href="${escape(service.url)}" target="_blank" rel="noopener noreferrer">${escape(service.title)} ↗</a>
    <p class="qa-meta">${escape(service.url)}</p><div>${escape(guidance)}</div></section>`;
}

async function progressiveAnswer(response, results, input, signal) {
  let result, list, model, count = 0, displayed = 0, generalResponse = false;
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  async function type(node, text) {
    const chars = Array.from(text);
    const size = Math.max(3, Math.ceil(chars.length / 45));
    for (let i = 0; i < chars.length; i += size) {
      signal.throwIfAborted();
      if (reduced || document.hidden || displayed >= 6000) {
        node.append(chars.slice(i).join(''));
        break;
      }
      node.append(chars.slice(i, i + size).join(''));
      displayed += size;
      if (i + size < chars.length || model === node) await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
  async function showClaim(claim) {
    signal.throwIfAborted();
    if (!list) {
      const title = result?.analysis || result?.ranking === 'inventory' ? '计算结果' : '知识库依据';
      results.innerHTML = `<section class="panel knowledge-panel qa-answer"><h2>${title}</h2><ol></ol></section>`;
      list = results.querySelector('ol');
    }
    const item = document.createElement('li');
    list.append(item);
    await type(item, claim.text);
    count++;
  }
  function startModel() {
    results.insertAdjacentHTML('beforeend', modelPanel(input.answerMode === 'general' || generalResponse, count));
    model = results.querySelector('.qa-model-text div');
  }
  if (response.headers?.get('content-type')?.includes('application/x-ndjson')) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        signal.throwIfAborted();
        const event = JSON.parse(line);
        if (event.type === 'claim') await showClaim(event.claim);
        if (event.type === 'supplement') { generalResponse = event.general; startModel(); }
        if (event.type === 'delta') await type(model, event.text);
        if (event.type === 'result') result = event.result;
      }
    }
    if (!result) throw new Error('incomplete_answer');
  } else result = await response.json();
  signal.throwIfAborted();
  if (result.service) {
    results.innerHTML = servicePanel(result.service, '');
    await type(results.querySelector('.qa-service div'), result.service.guidance);
  }
  for (const claim of result.claims.slice(count)) await showClaim(claim);
  if (result.modelText && !model?.textContent) {
    if (!model) startModel();
    await type(model, result.modelText);
  }
  return result;
}

function renderAssistantResult(result, asOf, { retrievalOnly = false } = {}) {
  const status = {
    sources_only: retrievalOnly ? '' : '已找到相关资料。可在模型设置中保存 API Key 后生成带引用的回答。',
    insufficient: result.notice || (result.sources.length ? '已找到相关片段，但未生成可核验的结论。请查看下方原文。' : '当前范围内没有找到足够的证据。'),
    unconfigured: '请先在模型设置中保存 API Key，再使用通用模型。',
    model_error: modelErrorMessage(result.reason, result.provider) + (result.sources.length ? ' 下方仍可查看检索结果。' : ''),
  };
  const origins = { analysis: '工作表分析', inventory: 'Excel 全表计算', published: '已发布正文', uploaded: '上传资料', official: '官方正文', official_attachment: '官方附件', compilation: '制度汇编', knowledge: 'RegWiki 知识条目' };
  const answer = result.claims.length ? `<section class="panel knowledge-panel qa-answer"><h2>${result.analysis || result.ranking === 'inventory' ? '计算结果' : '知识库依据'}</h2>
    <ol>${result.claims.map(claim => `<li>${citedText(claim)}</li>`).join('')}</ol>
    ${analysisTables(result)}
    ${result.insufficient ? '<p class="knowledge-notice">现有证据只支持部分回答。</p>' : ''}</section>` : '';
  const evidence = result.analysis ? '' : result.sources.map(source => {
    const context = [source.regulator?.toUpperCase(), source.collection && scopeLabels[source.collection], source.code, source.issuer, source.published && `发布 ${source.published}`, source.effective && `生效 ${source.effective}`,
      source.validity && `原库效力标注 ${source.validity}`, source.catalogAsOf && `官方目录截至 ${source.catalogAsOf}`,
      source.compilationAsOf && `汇编截至 ${source.compilationAsOf}`].filter(Boolean).map(escape).join(' · ');
    const locator = [origins[source.origin], source.attachment, source.article, source.page && `PDF 第 ${source.page} 页`]
      .filter(Boolean).map(escape).join(' · ');
    const quotes = result.ranking === 'inventory' ? [] : [...new Set(result.claims.flatMap(claim => claim.citations.filter(citation => citation.id === source.id).map(citation => citation.quote)))];
    return `<article class="panel knowledge-panel qa-evidence" id="qa-evidence-${escape(source.id)}" tabindex="-1">
      <h3><span class="qa-source-tag">[${escape(sourceNumber(source.id))}]</span> <a href="${escape(source.wikiUrl)}">${escape(source.title)}</a></h3>
      ${context ? `<p class="qa-meta">${context}</p>` : ''}
      <p class="qa-meta">${locator}</p>
      ${quotes.map(quote => `<blockquote class="knowledge-original">${escape(quote)}</blockquote>`).join('')}
      <details${quotes.length || (source.origin === 'inventory' && result.claims.length) ? '' : ' open'}><summary>${source.origin === 'inventory' ? '查看统计依据' : '查看检索原文'}</summary><p class="knowledge-original">${escape(source.excerpt)}</p></details>
      <p class="qa-source-links"><a href="${escape(source.wikiUrl)}">定位库内原文</a>
        ${source.originalUrl ? `<a href="${escape(source.originalUrl)}" target="_blank" rel="noreferrer">打开官方来源</a>` : ''}</p>
    </article>`;
  }).join('');
  const model = result.modelText ? modelPanel(result.ranking === 'general', result.claims.length, result.modelText) : '';
  return (result.service ? servicePanel(result.service) : '') + answer + model + (status[result.status] ? `<p class="knowledge-notice" role="status">${escape(status[result.status])}</p>` : '')
    + (result.ranking === 'lexical_fallback' ? '<p class="knowledge-notice">语义重排暂不可用，已展示本地检索结果。</p>' : '')
    + (evidence ? `<section><h2>${result.service ? '库内相关资料' : result.claims.length ? '回答依据与相关资料' : '检索证据'}</h2>
      ${asOf ? `<p class="qa-meta">指定日期 ${escape(asOf)}。结果已排除已知在该日期之后发布或生效的资料，历史效力请结合公告核对。</p>` : ''}
      <div class="knowledge-items">${evidence}</div></section>` : '');
}

const scopeLabels = { both: '法规制度 + 监管报送制度', regulations: '法规制度', reporting: '监管报送制度', 'safe-2026': 'SAFE 官方目录（截至 2026-06-30）', '': '全部知识（含指标、术语和约束）' };
function renderScope() {
  return `<section class="qa-range" aria-label="提问范围">
    <div class="qa-agencies"><strong>提问范围</strong>
      <button type="button" data-agency="">全部机构</button>
      ${Object.entries(regulators).map(([key, label]) => `<button type="button" data-agency="${key}">${key.toUpperCase()} · ${label}</button>`).join('')}
      <small>机构可多选</small>
    </div>
    <div class="qa-controls">
      <label class="knowledge-field">资料类型<select name="collection">${Object.entries(scopeLabels).map(([key, label]) =>
        `<option value="${key}">${label}</option>`).join('')}</select></label>
      <label class="knowledge-field">资料选择<select name="mode"><option value="all">范围内全部资料</option><option value="pick">指定资料（可多选）</option></select></label>
      <label class="knowledge-field">截至日期（可选）<input type="date" name="asOf"></label>
    </div>
    <div id="qaPicker" hidden>
      <input type="search" aria-label="搜索资料" placeholder="搜索标题、文号或报送体系" maxlength="120">
      <div class="qa-picked"></div>
      <div class="qa-options"></div>
      <button type="button" id="qaMore">显示更多</button>
    </div>
    <div class="qa-meta" id="qaSummary" aria-live="polite"></div>
  </section>`;
}

function bindScope(form, nodes, scoped) {
  const { mode, collection } = form.elements;
  const picker = form.querySelector('#qaPicker');
  const search = picker.querySelector('input');
  const options = picker.querySelector('.qa-options');
  const picked = picker.querySelector('.qa-picked');
  const more = picker.querySelector('#qaMore');
  const summary = form.querySelector('#qaSummary');
  const buttons = [...form.querySelectorAll('[data-agency]')];
  const agencies = new Set();
  if (precision.official_catalog === '2026-06-30') {
    collection.value = 'safe-2026';
    agencies.add('safe');
  } else if (Object.hasOwn(regulators, precision.regulator)) agencies.add(precision.regulator);
  const files = nodes.filter(qaCollection);
  const selected = new Map(scoped ? [[scoped.id, scoped]] : []);
  if (requestedId) mode.value = 'pick';
  let limit = 40;
  function scope() {
    const officialCatalog = collection.value === 'safe-2026';
    return { agencies: [...agencies], officialCatalog, collection: officialCatalog ? 'regulations' : collection.value,
      documentIds: mode.value === 'pick' ? [...selected.keys()] : [] };
  }
  function refresh() {
    const input = scope();
    for (const button of buttons) {
      const key = button.dataset.agency;
      button.setAttribute('aria-pressed', String(key ? agencies.has(key) : !agencies.size));
    }
    picker.hidden = mode.value !== 'pick';
    const available = files.filter(node => matchesQaScope(node, input));
    const incompatible = [...selected.values()].filter(node => !matchesQaScope(node, input));
    const error = picker.hidden ? '' : incompatible.length ? '已选资料与当前范围冲突，请移除标红资料或调整筛选。'
      : !selected.size ? '请至少选择一份资料。' : '';
    mode.setCustomValidity(error);
    summary.textContent = error || (picker.hidden ? (collection.value ? `覆盖 ${available.length} 份已发布资料` : '检索全部符合条件的已发布知识')
      : `已选 ${selected.size} / ${qaDocumentLimit} 份 · 仅检索所选资料`);
    if (picker.hidden) return;
    picked.innerHTML = [...selected.values()].map(node =>
      `<button type="button" data-remove="${escape(node.id)}" class="${incompatible.includes(node) ? 'conflict' : ''}">${escape(node.title)} ×</button>`).join('');
    const term = search.value.trim().toLowerCase();
    const found = available.filter(({ title, data }) => [title, data.document_code, data.code, data.reporting_directory,
      reportingDirectoryById.get(data.reporting_directory)?.title].join(' ').toLowerCase().includes(term));
    options.innerHTML = found.slice(0, limit).map(node => {
      const checked = selected.has(node.id);
      const meta = [qaAgency(node).toUpperCase(), scopeLabels[qaCollection(node)], node.data.document_code || node.data.code, node.data.publish_year].filter(Boolean);
      return `<label><input type="checkbox" value="${escape(node.id)}" ${checked ? 'checked' : selected.size >= qaDocumentLimit ? 'disabled' : ''}>
        <span>${escape(node.title)}<small>${meta.map(escape).join(' · ')}</small></span></label>`;
    }).join('') || '<p>当前范围内没有匹配的资料。</p>';
    more.hidden = found.length <= limit;
  }
  for (const button of buttons) button.onclick = () => {
    const key = button.dataset.agency;
    if (!key) agencies.clear();
    else if (!agencies.delete(key)) agencies.add(key);
    if (collection.value === 'safe-2026' && (agencies.size !== 1 || !agencies.has('safe'))) collection.value = 'both';
    refresh();
  };
  collection.onchange = () => {
    if (collection.value === 'safe-2026') { agencies.clear(); agencies.add('safe'); }
    refresh();
  };
  mode.onchange = refresh;
  search.oninput = () => { limit = 40; options.scrollTop = 0; refresh(); };
  search.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  more.onclick = () => { limit += 40; refresh(); };
  picked.onclick = event => { if (selected.delete(event.target.dataset.remove)) refresh(); };
  options.onchange = event => {
    const box = event.target;
    if (box.checked) selected.set(box.value, files.find(node => node.id === box.value));
    else selected.delete(box.value);
    refresh();
    [...options.querySelectorAll('input')].find(item => item.value === box.value)?.focus({ preventScroll: true });
  };
  refresh();
  return scope;
}

function renderAssistant(nodes) {
  const scoped = nodes.find(node => node.id === requestedId && ['document', 'report'].includes(node.kind));
  const kinds = ['document', 'report', 'metric', 'term'];
  const examples = ['针对借据ID字段有哪些校验规则？', '一表通按表名统计字段数量', '商业银行资本充足率的最低监管要求是多少？'];
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ Cmd' : 'Ctrl';
  const documents = nodes.filter(node => node.kind === 'document');
  workspace.innerHTML = heading('银行业监管知识百科', `共 ${documents.length} 条知识资料`)
    + catalogForm('document', '', '按标题、文号或资料关键词搜索', documents)
    + `<div class="knowledge-items knowledge-counts">${kinds.map(kind =>
    `<div class="panel knowledge-panel"><strong>${nodes.filter(node => node.kind === kind).length}</strong><a href="${wikiUrl(kind)}">${labels[kind]}</a></div>`).join('')}</div>
    <form class="panel knowledge-panel qa-form" id="qaForm" autocomplete="off">
      <div class="qa-head">
        <h2>知识问答</h2>
        <a id="qaModelStatus" href="${settingsUrl()}" aria-live="polite">模型设置</a>
      </div>
      <div class="qa-composer">
        <textarea name="question" aria-label="你的问题" minlength="2" maxlength="420" required
          placeholder="输入问题，查询监管制度、报送口径或分析已上传的表格…">${escape(query)}</textarea>
        <div class="qa-toolbar">
          <select id="qaShortcut" aria-label="发送快捷键" title="发送快捷键">
            <option value="enter">回车发送 · ${modifier} + 回车换行</option>
            <option value="modifier">回车换行 · ${modifier} + 回车发送</option>
          </select>
          <button type="button" id="qaRetrieve">仅检索原文</button>
          <button type="submit" id="qaAsk" aria-label="生成带引用的回答"></button>
        </div>
      </div>
      ${scoped ? '' : `<div class="qa-examples" aria-label="示例问题"><span>试试</span>${examples.map(example =>
        `<button type="button" data-example="${escape(example)}">${escape(example)}</button>`).join('')}</div>`}
      <fieldset class="qa-options-panel" aria-label="问答设置">
        ${renderScope()}
        <div class="qa-mode"><label>问答方式 <select name="answerMode">
          <option value="smart">智能问答</option><option value="strict">严格知识库</option><option value="general">通用模型</option>
        </select></label><label id="qaAnalysis">分析方式 <select name="analysisMode">
          <option value="auto">自动选择</option><option value="sheet">Excel 数据分析</option><option value="text">制度原文问答</option>
        </select></label><small id="qaModeHint"></small></div>
      </fieldset>
    </form>
    <p id="qaStatus" role="status"></p>
    <div id="qaResults"></div>`;
  const form = workspace.querySelector('#qaForm');
  const controls = form.elements;
  const field = controls.question;
  const status = workspace.querySelector('#qaStatus');
  const results = workspace.querySelector('#qaResults');
  const button = form.querySelector('#qaAsk');
  const retrieve = form.querySelector('#qaRetrieve');
  const shortcut = form.querySelector('#qaShortcut');
  const modelStatus = form.querySelector('#qaModelStatus');
  const options = form.querySelector('.qa-options-panel');
  const examplesButtons = form.querySelectorAll('[data-example]');
  const readScope = bindScope(form, nodes, scoped);
  results.addEventListener('click', event => {
    const ref = event.target.closest('a.qa-ref');
    if (!ref) return;
    const evidence = document.getElementById(ref.hash.slice(1));
    if (evidence) {
      const details = evidence.querySelector('details');
      if (details) details.open = true;
      evidence.focus({ preventScroll: true });
    }
  });
  let configured = false;
  async function updateModel() {
    try {
      const profile = await readModelProfile();
      configured = profile.configured;
      modelStatus.textContent = configured ? `${modelProviderNames[profile.provider]} · ${profile.model}　模型设置` : '尚未配置模型 · 前往设置';
    } catch {
      modelStatus.textContent = '模型配置暂时无法读取 · 前往设置';
    }
  }
  updateModel();
  window.addEventListener('pageshow', event => { if (event.persisted) updateModel(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) updateModel(); });

  const preference = 'regwiki.qa.shortcut';
  try { if (localStorage.getItem(preference) === 'modifier') shortcut.value = 'modifier'; } catch {}
  shortcut.onchange = () => { try { localStorage.setItem(preference, shortcut.value); } catch {} };
  const actions = {
    idle: ['生成带引用的回答', '<path d="M12 20V4m-7 7 7-7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'],
    running: ['停止生成', '<rect x="5" y="5" width="14" height="14" rx="2"/>'],
    paused: ['继续生成', '<path d="M6 4a1 1 0 0 1 1.5-.86l13 8a1 1 0 0 1 0 1.72l-13 8A1 1 0 0 1 6 20Z"/>'],
  };
  let active = null;
  let pending = null;
  function setState(state) {
    const [defaultLabel, icon] = actions[state];
    const label = state === 'idle' && controls.answerMode.value === 'general' ? '发送给通用模型' : defaultLabel;
    const busy = state === 'running';
    button.dataset.state = state;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="currentColor">${icon}</svg>`;
    button.type = busy ? 'button' : 'submit';
    results.setAttribute('aria-busy', String(busy));
    field.readOnly = busy;
    options.disabled = retrieve.disabled = busy;
    for (const example of examplesButtons) example.disabled = busy;
  }
  function updateMode() {
    const mode = controls.answerMode.value;
    const general = mode === 'general';
    form.querySelector('#qaAnalysis').hidden = general;
    // A missing document selection should only block operations that use the scope.
    button.formNoValidate = general;
    form.querySelector('#qaModeHint').textContent = {
      smart: '按问题选择官方查询入口、知识库或通用模型。表格统计由服务器计算。',
      strict: '只根据所选资料回答，证据不足时不使用模型常识补充。',
      general: '仅向模型发送问题。上方范围只用于「仅检索原文」。',
    }[mode];
    if (!active && !pending) setState('idle');
  }
  controls.answerMode.onchange = updateMode;
  updateMode();
  function discardPause() {
    if (!pending || active) return;
    pending = null;
    setState('idle');
    status.textContent = '';
  }
  field.addEventListener('input', discardPause);
  options.addEventListener('change', discardPause);
  options.addEventListener('click', event => {
    if (event.target.closest('[data-agency], [data-remove]')) discardPause();
  });
  for (const example of examplesButtons) example.onclick = () => {
    discardPause();
    field.value = example.dataset.example;
    field.focus();
  };
  field.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
    const modified = event.ctrlKey || event.metaKey;
    if (active || event.repeat) { event.preventDefault(); return; }
    if (event.shiftKey || event.altKey) return;
    const send = shortcut.value === 'modifier' ? modified : !modified;
    if (send) {
      event.preventDefault();
      if (pending?.retrievalOnly) discardPause();
      form.requestSubmit(button);
    } else if (modified) {
      event.preventDefault();
      if (field.value.length - (field.selectionEnd - field.selectionStart) < field.maxLength) {
        field.setRangeText('\n', field.selectionStart, field.selectionEnd, 'end');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  };
  button.addEventListener('click', event => {
    if (!active) return;
    event.preventDefault();
    active.abort();
    active = null;
    setState('paused');
    status.textContent = '已暂停。点击继续，按原问题和范围重新发起请求。修改问题或范围可开始新提问。';
  });
  form.onsubmit = event => {
    event.preventDefault();
    if (!active) run(pending || snapshot(false));
  };
  retrieve.onclick = () => {
    if (!active && form.reportValidity()) run(snapshot(true));
  };
  function snapshot(retrievalOnly) {
    if (!retrievalOnly && controls.answerMode.value === 'general') {
      return { answerMode: 'general', question: field.value.trim(), agencies: [], documentIds: [], retrievalOnly };
    }
    return { ...readScope(), answerMode: retrievalOnly ? 'strict' : controls.answerMode.value, analysisMode: controls.analysisMode.value, question: field.value.trim(),
      retrievalOnly, asOf: controls.asOf.value };
  }
  async function run(input) {
    if (input.answerMode === 'general' && !field.reportValidity()) return;
    if (input.question.length < 2) { status.textContent = '请至少输入两个有效字符。'; field.focus(); return; }
    const controller = new AbortController();
    pending = input;
    active = controller;
    const { retrievalOnly } = input;
    const scopeName = [input.agencies.join(' + ').toUpperCase() || '全部机构', scopeLabels[controls.collection.value],
      input.documentIds.length ? `指定 ${input.documentIds.length} 份` : '全部资料'].join(' · ');
    setState('running');
    status.textContent = input.answerMode === 'general' ? '通用模型正在回答…' : input.answerMode === 'smart' && input.analysisMode === 'auto' ? '正在匹配查询渠道与资料…' : input.analysisMode === 'sheet' && !retrievalOnly ? '正在核对工作表并执行计算…'
      : configured && !retrievalOnly ? '正在检索并生成带引用的回答…' : '正在检索资料…';
    results.replaceChildren();
    if (status.getBoundingClientRect().top > window.innerHeight - 180) {
      form.querySelector('.qa-composer')?.scrollIntoView({ block: 'start' });
    }
    try {
      const response = await fetch('/api/knowledge/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' }, body: JSON.stringify(input), signal: controller.signal,
      });
      if (active !== controller) return;
      if (!response.ok) {
        status.textContent = response.status === 400 ? '请检查问题、日期及模型设置。' : '共享知识库暂时无法检索，请稍后重试。';
        return;
      }
      const result = await progressiveAnswer(response, results, input, controller.signal);
      if (active !== controller) return;
      results.innerHTML = renderAssistantResult(result, input.asOf, { retrievalOnly });
      const matched = new Set(result.sources.map(source => source.documentId));
      const missing = nodes.filter(node => input.documentIds.includes(node.id) && !matched.has(node.id));
      status.textContent = result.service ? '智能问答 · 官方直达页' + (matched.size ? ` · 另有 ${matched.size} 份库内相关资料` : ' · 当前范围内未找到直接相关的库内依据')
        : result.ranking === 'general' ? '通用模型 · 未检索知识库' : result.analysis ? `${scopeName}｜已分析 ${matched.size} 份资料、${result.sources.length} 张工作表。`
        : result.notice ? scopeName : `${scopeName}｜找到 ${matched.size} 份资料，共 ${result.sources.length} 段证据。`
        + (missing.length ? '以下资料未返回证据：' + missing.map(node => node.title).join('、') : '');
    } catch {
      if (active === controller) {
        results.replaceChildren();
        status.textContent = '连接中断，请重试。';
      }
    } finally {
      if (active === controller) {
        active = pending = null;
        setState('idle');
      }
    }
  }
}

function renderReportingDirectories(nodes) {
  const requested = params.get('directory');
  const selected = reportingDirectoryById.get(requested);
  if (requested && !selected) {
    workspace.innerHTML = heading('未找到报送体系目录', '可从目录首页重新选择。')
      + `<p><a href="${reportingUrl()}">返回报送体系目录</a></p>`;
    return;
  }
  const files = nodes.filter(node => ['document', 'report'].includes(node.kind) && node.data.reporting_directory);
  const childrenOf = id => reportingDirectoryList.filter(directory => directory.parent === id);
  const count = id => files.filter(node => node.data.reporting_directory === id || node.data.reporting_directory.startsWith(id + '/')).length;
  function branches(parent) {
    const items = childrenOf(parent);
    if (!items.length) return '';
    return `<ul class="reporting-tree">${items.map(({ id, title }) => {
      const children = branches(id);
      const link = `<a href="${reportingUrl(id)}">${escape(title)}</a><span class="reporting-count">${count(id)} 项资料</span>`;
      return `<li>${children ? `<details open><summary>${link}</summary>${children}</details>` : link}</li>`;
    }).join('')}</ul>`;
  }
  const upload = id => '/regwiki/admin' + (id ? '?directory=' + encodeURIComponent(id) : '') + '#imports';
  if (!selected) {
    workspace.innerHTML = heading('监管报送体系目录', '按监管机构和报送体系浏览制度与报表。')
      + `<p><a href="${upload('')}">到管理后台上传资料</a></p>
        <div class="reporting-categories">${childrenOf('').map(({ id, title }) => `<section class="panel knowledge-panel">
          <h2><a href="${reportingUrl(id)}">${escape(title)}</a></h2>
          ${branches(id) || '<p>可归档其他机构或跨机构的报送资料。</p>'}</section>`).join('')}</div>`;
    return;
  }
  const ancestors = [];
  for (let current = selected.parent; current;) {
    const directory = reportingDirectoryById.get(current);
    ancestors.unshift(directory);
    current = directory.parent;
  }
  const manual = selected.parent === safeReportingManual;
  const directFiles = files.filter(node => node.data.reporting_directory === selected.id);
  const sharedFiles = manual ? files.filter(node => node.kind === 'document' && node.data.reporting_directory === safeReportingManual) : [];
  const tag = params.get('tag');
  const currentTag = tag === 'untagged' || reportingFileTagNames.has(tag) ? tag : '';
  const hasTag = (node, filter) => {
    const tags = node.data.reporting_tags || [];
    return !filter || (filter === 'untagged' ? !tags.length : tags.includes(filter));
  };
  const documents = directFiles.filter(node => hasTag(node, currentTag));
  const common = sharedFiles.filter(node => hasTag(node, currentTag));
  const scopedFiles = [...directFiles, ...sharedFiles];
  const tagFilters = scopedFiles.length ? `<nav class="reporting-tag-filters" aria-label="按资料标签筛选">${[
    ['', '全部标签'], ...reportingFileTags, ['untagged', '未标注'],
  ].map(([filter, label]) => `<a href="${reportingUrl(selected.id)}${filter ? '&amp;tag=' + encodeURIComponent(filter) : ''}"
      ${filter === currentTag ? 'aria-current="true"' : ''}>${escape(label)}（${scopedFiles.filter(node => hasTag(node, filter)).length}）</a>`).join('')}</nav>` : '';
  const destination = manual ? safeReportingManual : selected.id;
  workspace.innerHTML = `<nav class="reporting-breadcrumb" aria-label="目录路径">
      <a href="${reportingUrl()}">报送体系目录</a>${ancestors.map(directory =>
        `<span aria-hidden="true"> / </span><a href="${reportingUrl(directory.id)}">${escape(directory.title)}</a>`).join('')}
    </nav>`
    + heading(selected.title, selected.id === safeReportingManual || manual ? '各业务模块共用《金融机构外汇数据采集 1.4》制度原文。' : '查看此目录下已发布的制度和报表。')
    + `<p><a href="${upload(destination)}">${manual ? '到管理后台上传共用制度' : '到管理后台上传资料'}</a>
      ${manual ? ` · <a href="${upload(selected.id)}">上传本模块补充资料</a>` : ''}</p>`
    + (childrenOf(selected.id).length ? `<section class="panel knowledge-panel"><h2>子目录</h2>${branches(selected.id)}</section>` : '')
    + tagFilters
    + (manual ? `<h2>共用制度</h2>${common.length ? cards(common) : sharedFiles.length
      ? '<p>共用制度没有匹配的标签。</p>' : '<p>共用制度待上传。</p>'}` : '')
    + `<h2>${manual ? '模块补充资料' : '本目录资料'}</h2>`
    + (documents.length ? paginatedCards(documents) : directFiles.length
      ? '<p>没有符合此标签的资料。</p>' : '<p>本目录暂无已发布资料。</p>');
}

const ybtStudy = {
  kind: 'topic', id: 'ybt-3', title: '一表通3.0制度研究',
  data: {
    category: '监管报送 · 交互式专题',
    summary: '对照一表通资源层 2.0 正式版与 3.0 征求意见稿，查看表级修订、拆分合并及字段血缘，支持筛选和导出。',
  },
};

async function renderWiki(nodes) {
  if (view === 'topic') {
    if (requestedId === ybtStudy.id) {
      document.title = ybtStudy.title + '｜RegWiki';
      workspace.innerHTML = `<header class="topbar"><div>
        <a href="${wikiUrl('topic')}">← 专题研究</a>
        <h1>${escape(ybtStudy.title)}</h1>
      </div></header>
      <iframe title="${escape(ybtStudy.title)}" src="/regwiki-ybt3.html"
        sandbox="allow-scripts allow-downloads"
        style="display:block;width:100%;height:max(65dvh,calc(100dvh - 200px));border:0;border-radius:12px"></iframe>`;
      return;
    }
    nodes = [ybtStudy, ...nodes.filter(node => node.id !== ybtStudy.id)];
  }
  if (view === 'reporting') return renderReportingDirectories(nodes);
  if (view === 'home') return renderAssistant(nodes);
  if (view === 'saved') {
    const byId = new Map(nodes.map(node => [node.id, node]));
    const selected = name => readPersonalList(name).map(id => byId.get(id)).filter(Boolean);
    workspace.innerHTML = heading(labels.saved, '收藏和阅读记录保存在当前浏览器。')
      + '<h2>我的收藏</h2>' + cards(selected('favorites'))
      + '<h2>浏览历史</h2>' + cards(selected('history'));
    return;
  }
  if (view === 'graph') {
    const graphTitle = heading(labels.graph, '沿制度依据、术语出处、报送体系和罚单明示引用浏览关联资料。');
    if (!requestedId) {
      const graphKinds = ['document', 'report', 'metric', 'term', 'constraint'];
      workspace.innerHTML = graphTitle + catalogForm('graph', query, '搜索图谱节点') + paginatedCards(nodes.filter(node => graphKinds.includes(node.kind) && match(node)), true);
      return;
    }
    const graph = await getJSON(`/api/knowledge/graph/${encodeURIComponent(requestedId)}`);
    const focus = graph.nodes.find(node => node.id === graph.focus);
    workspace.innerHTML = graphTitle + `<p><a href="${wikiUrl('graph')}">返回图谱检索</a></p>
      <section class="panel knowledge-panel"><h2>${escape(focus.title)}</h2><p><a href="${linkFor(focus)}">查看${focus.kind === 'penalty' ? 'RegLens 处罚详情' : '资料详情'}</a></p>
      ${relatedLinks(graph)}</section>`;
    return;
  }
  if (requestedId) {
    const node = nodes.find(item => item.id === requestedId && item.kind === view);
    if (node) {
      const encoded = encodeURIComponent(node.id);
      const [graph, corpus, workbook] = await Promise.all([
        getJSON(`/api/knowledge/graph/${encoded}`),
        node.data.source_id || node.data.official_body ? getJSON(`/api/knowledge/documents/${encoded}/content`).catch(() => null) : null,
        node.kind === 'report' ? getJSON(`/api/regwiki/workbooks/${encoded}`).catch(() => null) : null,
      ]);
      workspace.innerHTML = detail(node, graph, corpus, workbook);
      for (const panel of workspace.querySelectorAll('.knowledge-corpus')) {
        enablePdfReading(panel, '.pdf-article', panel.querySelector('h2'), { showToggle: !node.data.source_id });
      }
      if (node.data.plain_text?.includes('\n')) {
        const file = await getJSON('/api/regwiki/files/' + encoded).catch(() => null);
        if (file?.format === 'pdf') enablePdfReading(workspace, '#document-text + p', workspace.querySelector('#document-text'));
      }
      addBookmark(node);
      addCorrection(node);
      const anchor = document.getElementById(location.hash.slice(1));
      if (anchor && workspace.contains(anchor)) {
        const parent = anchor.closest('details');
        if (parent) parent.open = true;
        anchor.scrollIntoView();
      }
    } else {
      workspace.innerHTML = heading('未找到该资料', '请返回上一级重新查询。') + `<a href="${wikiUrl(view)}">返回${escape(labels[view] || '知识库')}</a>`;
    }
    return;
  }
  const results = nodes.filter(node => node.kind === view && match(node));
  if (precision.official_catalog) results.sort((a, b) => a.data.official_catalog.number - b.data.official_catalog.number);
  workspace.innerHTML = heading(labels[view] || '知识库', `共 ${results.length} 条知识资料`)
    + catalogForm(view, query, '按标题、文号或资料关键词搜索', view === 'document' ? nodes : undefined)
    + note + paginatedCards(results);
  if (view === 'document' && params.get('related') === 'penalties' && query.trim()) {
    const related = document.createElement('section');
    related.innerHTML = '<h2>RegLens 相关处罚</h2><p role="status">正在查询处罚…</p>';
    workspace.append(related);
    try {
      const { nodes: cases } = await getJSON(`/api/knowledge/penalties?q=${encodeURIComponent(query.trim())}`);
      related.innerHTML = '<h2>RegLens 相关处罚</h2>' + cards(cases);
    } catch {
      related.innerHTML = '<h2>RegLens 相关处罚</h2><p>处罚查询暂时不可用。</p>';
    }
  }
}

function downloadDraft(entries) {
  const file = new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const download = document.createElement('a');
  download.href = url;
  download.download = 'RegInsight-外规内化清单.json';
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function renderInsight(nodes) {
  const documents = nodes.filter(node => node.kind === 'document');
  const selected = documents.find(node => node.id === requestedId) || documents[0];
  workspace.innerHTML = heading('外规内化工作台', '从共享知识库选择监管制度，记录外规要求、内部条款、差距与整改任务。') + note;
  if (!selected) {
    workspace.innerHTML += '<p>共享知识库中暂无监管制度。</p>';
    return;
  }
  workspace.innerHTML += `<div class="knowledge-field"><label for="insightDocument">监管制度</label>
    <select id="insightDocument">${documents.map(node => `<option value="${escape(node.id)}"${node.id === selected.id ? ' selected' : ''}>${escape(node.title)}</option>`).join('')}</select></div>
    <div class="knowledge-columns">
      <section class="panel knowledge-panel" id="insightSource"></section>
      <form class="panel knowledge-panel" id="insightForm">
        <h2>外规与内规对标</h2>
        <div class="qa-model-actions">
          <button type="button" id="insightGenerate">提炼外规要求</button>
          <a href="${settingsUrl()}" id="insightModelLink">打开共享模型设置</a>
        </div>
        <p id="insightModelStatus" role="status"></p>
        <div id="insightModelResult"></div>
        <label class="knowledge-field">外规条款及业务要求<textarea name="requirement" maxlength="4000" required></textarea></label>
        <label class="knowledge-field">内部制度、条款或操作要求<textarea name="mapping" maxlength="4000"></textarea></label>
        <label class="knowledge-field">制度差距<textarea name="gap" maxlength="3000" required></textarea></label>
        <label class="knowledge-field">整改措施<textarea name="action" maxlength="3000"></textarea></label>
        <label class="knowledge-field">责任部门<input name="owner" maxlength="120"></label>
        <label class="knowledge-field">计划完成日期<input type="date" name="due"></label>
        <label class="knowledge-field">整改状态<select name="status"><option>待复核</option><option>整改中</option><option>已完成</option></select></label>
        <button type="submit">加入整改清单</button>
      </form>
    </div>
    <section class="panel knowledge-panel knowledge-draft">
      <h2>整改清单</h2><p>内容保留在当前页面，导出后供团队复核。</p>
      <div id="insightDraft" aria-live="polite"><p>尚未添加条目。</p></div>
      <button type="button" id="insightExport" disabled>导出清单</button>
    </section>`;
  const select = workspace.querySelector('#insightDocument');
  const source = workspace.querySelector('#insightSource');
  const form = workspace.querySelector('#insightForm');
  const draft = workspace.querySelector('#insightDraft');
  const exportButton = workspace.querySelector('#insightExport');
  const generate = form.querySelector('#insightGenerate');
  const modelStatus = form.querySelector('#insightModelStatus');
  const modelResult = form.querySelector('#insightModelResult');
  const modelLink = form.querySelector('#insightModelLink');
  const entries = [];
  const inProgress = new Map();
  let current = selected;
  let request = 0;
  let modelRequest = 0;

  generate.addEventListener('click', async () => {
    const token = ++modelRequest;
    generate.disabled = true;
    modelResult.replaceChildren();
    modelStatus.textContent = '正在从选定制度的摘录中提炼外规要求…';
    try {
      const response = await fetch('/api/knowledge/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          intent: 'internalization', documentId: current.id,
          question: '请提炼所选外规中可纳入业务流程的管理和操作要求，包括适用主体、具体动作、期限和例外。',
        }),
      });
      if (token !== modelRequest) return;
      if (response.status === 409) {
        modelStatus.textContent = '请先保存共享模型配置，再提炼外规要求。';
        modelLink.href = settingsUrl();
        return;
      }
      if (!response.ok) throw new Error('model_request_failed');
      const result = await response.json();
      if (token !== modelRequest) return;
      modelStatus.textContent = result.claims.length ? '已生成外规要求草稿，请逐条核对引用。' : '';
      modelResult.innerHTML = renderAssistantResult(result, '');
      if (!result.claims.length) return;
      const action = document.createElement('button');
      action.type = 'button';
      action.textContent = '将草稿追加到外规条款';
      action.addEventListener('click', () => {
        const requirement = form.elements.requirement;
        const sources = new Map(result.sources.map(item => [item.id, item]));
        const draftText = result.claims.map(claim => {
          const locators = new Set(claim.citations.map(({ id }) => {
            const item = sources.get(id);
            return [item.code || item.title, item.article, item.page && `第 ${item.page} 页`].filter(Boolean).join(' ');
          }));
          return `${claim.text}（${[...locators].join('；')}）`;
        }).join('\n');
        const combined = [requirement.value.trim(), draftText].filter(Boolean).join('\n\n');
        if (combined.length > requirement.maxLength) {
          modelStatus.textContent = '追加后超过外规条款字数上限。可以复制所需条目。';
          return;
        }
        requirement.value = combined;
        requirement.focus();
        action.disabled = true;
      });
      modelResult.prepend(action);
    } catch {
      if (token === modelRequest) modelStatus.textContent = '暂时无法提炼外规要求，请重试。';
    } finally {
      if (token === modelRequest) generate.disabled = false;
    }
  });

  async function showSource() {
    const document = current;
    const token = ++request;
    source.innerHTML = `<h2>${escape(document.title)}</h2><p>${escape(document.data.summary)}</p>
      <p><a href="${linkFor(document)}">查看 RegWiki 制度详情</a> · <a href="${wikiUrl('graph', document.id)}">共享知识图谱</a> · <a href="/regwiki?view=document&amp;related=penalties&amp;q=${encodeURIComponent(document.title)}">检索相关处罚</a></p>
      <div class="insight-relations"><p role="status">正在查找相关制度依据和处罚…</p></div>`;
    const relations = source.querySelector('.insight-relations');
    try {
      const graph = await getJSON(`/api/knowledge/graph/${encodeURIComponent(document.id)}`);
      if (token === request) relations.innerHTML = '<h3>制度关联与处罚引用</h3>' + relatedLinks(graph);
    } catch {
      if (token === request) relations.innerHTML = '<p>制度关系暂时无法读取。</p>';
    }
  }
  select.addEventListener('change', () => {
    inProgress.set(current.id, Object.fromEntries(new FormData(form)));
    current = documents.find(node => node.id === select.value);
    form.reset();
    for (const [name, value] of Object.entries(inProgress.get(current.id) || {})) {
      form.elements.namedItem(name).value = value;
    }
    history.replaceState(null, '', insightUrl(current.id));
    ++modelRequest;
    generate.disabled = false;
    modelStatus.textContent = '';
    modelResult.replaceChildren();
    modelLink.href = settingsUrl();
    showSource();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    if (!values.requirement.trim() || !values.gap.trim()) return;
    entries.push({ document_id: current.id, document_title: current.title, document_code: current.data.document_code, ...values });
    const entry = document.createElement('article');
    entry.className = 'panel knowledge-panel knowledge-draft';
    entry.innerHTML = `<h3>${escape(current.title)} · ${escape(values.status)}</h3>
      <p>${escape(values.requirement)}</p><p>${escape(values.gap)}</p>
      <p>${escape([values.action, values.owner, values.due].filter(Boolean).join(' · '))}</p>`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '移除此条';
    const saved = entries.at(-1);
    remove.addEventListener('click', () => {
      entries.splice(entries.indexOf(saved), 1);
      entry.remove();
      exportButton.disabled = entries.length === 0;
      if (!entries.length) draft.innerHTML = '<p>尚未添加条目。</p>';
    });
    entry.append(remove);
    if (entries.length === 1) draft.replaceChildren();
    draft.append(entry);
    exportButton.disabled = false;
    form.reset();
  });
  exportButton.addEventListener('click', () => downloadDraft(entries));
  await showSource();
}

if (product === 'wiki') {
  selectWikiMenu();
  bindFileTabs();
  const toggle = document.querySelector('#wikiNavToggle');
  if (toggle && view === 'home') {
    toggle.hidden = false;
    toggle.onclick = () => {
      const expanded = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.textContent = expanded ? '收起 ▴' : '目录 ▾';
    };
  }
}

try {
  const { nodes } = await getJSON('/api/knowledge');
  if (product === 'wiki') await renderWiki(nodes);
  else await renderInsight(nodes);
} catch (error) {
  workspace.innerHTML = heading(error.message === 'HTTP 404' ? '未找到该知识节点' : '共享知识暂时无法读取', '可返回工作台重新查询。')
    + `<a href="/reg${product}">返回工作台</a>`;
}
