import { enablePdfReading, pdfArticle } from './regwiki-reading.mjs?v=3';
const params = new URLSearchParams(location.search);
const id = params.get('id') || '';
const host = document.querySelector('#viewer');
const title = document.querySelector('#fileTitle');
const actions = document.querySelector('#fileActions');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const api = '/api/regwiki/files/' + encodeURIComponent(id);
const httpsLink = url => typeof url === 'string' && /^https?:\/\//i.test(url) ? url : '';

async function json(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw Object.assign(new Error('暂时无法读取文件。'), { status: response.status });
  return response.json();
}
function name(value) {
  title.textContent = value;
  document.title = value + ' · RegWiki';
}
function link(url, label, external = false) {
  return `<a href="${escape(url)}"${external ? ' target="_blank" rel="noopener noreferrer"' : ''}>${label}</a>`;
}
function markBusy(busy) {
  host.setAttribute('aria-busy', String(busy));
}

function columnName(index) {
  let label = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  }
  return label;
}
async function workbook() {
  host.innerHTML = `<section class="sheet">
    <div class="sheet-toolbar">
      <strong>工作表</strong>
      <button type="button" id="resetFilters" disabled>清除筛选</button>
      <span id="sheetStatus" role="status"></span>
    </div>
    <div class="sheet-grid" id="sheetGrid" tabindex="0"></div>
    <div class="sheet-tabs" id="sheetTabs" aria-label="工作表"></div>
    <footer class="sheet-pages">
      <div><button type="button" id="previousColumns">前一组列</button><span id="columnsRange"></span><button type="button" id="nextColumns">后一组列</button></div>
      <div><button type="button" id="previousRows">上一页</button><span id="rowsRange"></span><button type="button" id="nextRows">下一页</button></div>
    </footer>
    <div class="column-filter" id="columnFilter" popover="auto" aria-labelledby="filterColumnTitle" role="dialog">
      <form id="columnOptions">
        <h2 id="filterColumnTitle"></h2>
        <label>文本包含<input name="contains" maxlength="100" placeholder="输入关键词"></label>
        <div class="column-value-search">
          <label>查找列值<input name="facetQuery" maxlength="100" placeholder="搜索可勾选的值"></label>
          <button type="button" id="findValues">查找</button>
        </div>
        <p class="column-filter-status" id="columnFilterStatus" role="status"></p>
        <div class="column-values" id="columnValues"></div>
        <p class="column-filter-status" id="columnSelections"></p>
        <div class="column-filter-actions"><button type="button" id="clearColumn">清除本列</button><button type="submit">应用筛选</button></div>
      </form>
    </div>
  </section>`;
  const get = selector => host.querySelector(selector);
  const status = get('#sheetStatus');
  const grid = get('#sheetGrid');
  const tabs = get('#sheetTabs');
  const menu = get('#columnFilter');
  const form = get('#columnOptions');
  const valueList = get('#columnValues');
  const conditions = new Map();
  const requestedSheet = Number(params.get('sheet'));
  const requestedRow = Number(params.get('row'));
  const offset = Number.isInteger(requestedRow) && requestedRow >= 2 && requestedRow <= 1048576 ? Math.floor((requestedRow-2)/50)*50 : 0;
  const state = { sheet: Number.isInteger(requestedSheet) && requestedSheet >= 0 && requestedSheet <= 999 ? requestedSheet : 0, offset, column: 0 };
  let sequence = 0;
  let optionRequest = 0;
  let menuColumn = 0;
  let menuValues = new Set();
  let anchor;

  function sheetFilters() {
    if (!conditions.has(state.sheet)) conditions.set(state.sheet, new Map());
    return conditions.get(state.sheet);
  }
  async function preview(extra = {}) {
    const response = await fetch(api + '/preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...state, filters: [...sheetFilters().values()], ...extra }),
    });
    if (!response.ok) throw new Error('暂时无法读取工作表。');
    return response.json();
  }
  async function load() {
    const token = ++sequence;
    status.textContent = '正在读取工作表…';
    markBusy(true);
    for (const button of host.querySelectorAll('.sheet-pages button')) button.disabled = true;
    try {
      const info = await preview();
      if (token !== sequence) return;
      const active = sheetFilters();
      tabs.innerHTML = info.sheets.map((label, index) => `<button type="button" data-sheet="${index}"
        ${info.sheet === index ? 'aria-current="true"' : ''}>${escape(label)}</button>`).join('');
      const columns = Array.from({ length: info.columnEnd - info.column }, (_, i) => columnName(info.column + i));
      grid.innerHTML = `<table aria-label="${escape(info.sheets[info.sheet])}"><thead>
        <tr class="sheet-letters"><th scope="col"><span class="visually-hidden">行号</span></th>${columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr>
        <tr class="sheet-field-names"><th scope="row">1</th>${columns.map((label, index) => {
          const col = info.column + index + 1;
          const heading = info.headers[index] || label + ' 列';
          return `<th scope="col"><div class="sheet-heading"><span title="${escape(heading)}">${escape(heading)}</span>
            <button type="button" data-filter="${col}" data-heading="${escape(heading)}" aria-haspopup="dialog" aria-expanded="false"
              aria-label="筛选 ${escape(heading)}（${label} 列）" class="${active.has(col) ? 'has-filter' : ''}"><span aria-hidden="true">▾</span></button>
          </div></th>`;
        }).join('')}</tr></thead><tbody>
        ${info.rows.map(row => `<tr${row.number === requestedRow && info.sheet === requestedSheet ? ' class="rule-target"' : ''}><th scope="row">${row.number}</th>
          ${columns.map((_, index) => `<td>${escape(row.cells[index])}</td>`).join('')}</tr>`).join('')}</tbody></table>
        ${info.rows.length ? '' : '<p class="sheet-empty">没有匹配的行。</p>'}`;
      grid.scrollTop = 0;
      grid.querySelector('.rule-target')?.scrollIntoView({block:'center'});
      get('#columnsRange').textContent = `${columns[0]}–${columns.at(-1)} 列`;
      get('#rowsRange').textContent = `第 ${Math.floor(info.offset / 50) + 1} 页`;
      get('#previousRows').disabled = info.offset === 0;
      get('#nextRows').disabled = !info.hasNext;
      get('#previousColumns').disabled = info.column === 0;
      get('#nextColumns').disabled = info.columnEnd >= info.columns;
      get('#resetFilters').disabled = !active.size;
      status.textContent = active.size ? `已筛选 ${active.size} 列 · 本页 ${info.rows.length} 行`
        : `本页 ${info.rows.length} 行 · 共 ${info.columns} 列`;
    } catch {
      if (token === sequence) status.textContent = '暂时无法读取工作表，请修改筛选条件或重试。';
    } finally {
      if (token === sequence) markBusy(false);
    }
  }
  function updateSelections() {
    get('#columnSelections').textContent = menuValues.size ? `已勾选 ${menuValues.size} 个值` : '不勾选时按文本条件筛选';
  }
  async function showValues() {
    const token = ++optionRequest;
    const query = form.elements.facetQuery.value.trim();
    const notice = get('#columnFilterStatus');
    notice.textContent = '正在读取列值…';
    valueList.replaceChildren();
    try {
      const data = await preview({ facetColumn: menuColumn, facetQuery: query });
      if (token !== optionRequest || !menu.matches(':popover-open')) return;
      const values = [...new Set([...menuValues, ...data.values])];
      valueList.innerHTML = values.map(value => `<label><input type="checkbox" value="${escape(value)}"
        ${menuValues.has(value) ? ' checked' : ''}> <span>${escape(value || '（空白）')}</span></label>`).join('');
      notice.textContent = data.more ? '当前显示部分列值，可搜索更多。' : values.length ? '' : '没有匹配的值。';
      positionMenu();
    } catch {
      if (token === optionRequest) notice.textContent = '无法读取列值，仍可使用文本条件。';
    }
  }
  function positionMenu() {
    if (!anchor?.isConnected || !menu.matches(':popover-open')) return;
    const box = anchor.getBoundingClientRect();
    const maxLeft = innerWidth - menu.offsetWidth - 8;
    menu.style.left = Math.max(8, Math.min(box.right - menu.offsetWidth, maxLeft)) + 'px';
    menu.style.top = Math.max(8, Math.min(box.bottom + 5, innerHeight - menu.offsetHeight - 8)) + 'px';
  }
  grid.addEventListener('click', event => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    if (menu.matches(':popover-open')) {
      menu.hidePopover();
      if (anchor === button) return;
    }
    anchor?.setAttribute('aria-expanded', 'false');
    anchor = button;
    anchor.setAttribute('aria-expanded', 'true');
    menuColumn = Number(button.dataset.filter);
    const saved = sheetFilters().get(menuColumn);
    menuValues = new Set(saved?.values || []);
    form.elements.contains.value = saved?.contains || '';
    form.elements.facetQuery.value = '';
    get('#filterColumnTitle').textContent = button.dataset.heading;
    updateSelections();
    menu.showPopover();
    positionMenu();
    showValues();
  });
  menu.addEventListener('toggle', event => {
    if (event.newState === 'closed' && !menu.matches(':popover-open')) {
      ++optionRequest;
      anchor?.setAttribute('aria-expanded', 'false');
    }
  });
  window.addEventListener('resize', positionMenu);
  grid.addEventListener('scroll', () => { if (menu.matches(':popover-open')) menu.hidePopover(); });
  valueList.addEventListener('change', event => {
    const box = event.target;
    if (!box.matches('input[type="checkbox"]')) return;
    if (box.checked && menuValues.size >= 120) {
      box.checked = false;
      get('#columnFilterStatus').textContent = '每列最多勾选 120 个值，可用文本条件继续筛选。';
    } else if (box.checked) menuValues.add(box.value);
    else menuValues.delete(box.value);
    updateSelections();
  });
  get('#findValues').addEventListener('click', showValues);
  form.elements.facetQuery.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      showValues();
    }
  });
  function apply(column, filter) {
    if (filter?.values.length || filter?.contains) sheetFilters().set(column, filter);
    else sheetFilters().delete(column);
    menu.hidePopover();
    state.offset = 0;
    load();
  }
  get('#clearColumn').addEventListener('click', () => apply(menuColumn));
  form.addEventListener('submit', event => {
    event.preventDefault();
    apply(menuColumn, { column: menuColumn, values: [...menuValues], contains: form.elements.contains.value.trim() });
  });
  get('#resetFilters').addEventListener('click', () => {
    sheetFilters().clear();
    state.offset = 0;
    load();
  });
  tabs.addEventListener('click', event => {
    const tab = event.target.closest('[data-sheet]');
    if (!tab || state.sheet === Number(tab.dataset.sheet)) return;
    Object.assign(state, { sheet: Number(tab.dataset.sheet), offset: 0, column: 0 });
    grid.scrollLeft = 0;
    load();
  });
  for (const [selector, key, delta] of [
    ['#previousRows', 'offset', -50], ['#nextRows', 'offset', 50],
    ['#previousColumns', 'column', -32], ['#nextColumns', 'column', 32],
  ]) get(selector).addEventListener('click', () => {
    state[key] = Math.max(0, state[key] + delta);
    if (key === 'column') grid.scrollLeft = 0;
    load();
  });
  await load();
}

function readingPane(entries, content) {
  host.innerHTML = `<div class="reading-pane"><aside><details class="outline" open>
    <summary>文档目录</summary><nav aria-label="文档章节">${entries.length ? entries.map(({ href, title, level }) =>
      `<a href="${escape(href)}" style="--depth:${Math.min(5, Math.max(0, (Number(level) || 1) - 1))}">${escape(title)}</a>`
    ).join('') : '<p>此文件没有可识别的章节标题。</p>'}</nav></details></aside>
    <article class="reading-content">${content}</article></div>`;
}
function openPdfAnchor() {
  if (/^#page-\d+$/.test(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

async function pdf(meta) {
  const count = meta.pageCount || (await json(api + '/preview?page=1')).pageCount;
  let page = Math.min(count, Number(/^#page-(\d+)$/.exec(location.hash)?.[1]) || 1);
  let zoom = 1;
  const toggle = document.createElement('button');
  actions.prepend(toggle);
  function layout() {
    toggle.textContent = '文字阅读';
    document.body.classList.add('page-mode');
    host.innerHTML = `<div class="paper-tools">
      <button id="prior">上一页</button>
      <label><input aria-label="页码" type="number" min="1" max="${count}"> / ${count}</label>
      <button id="following">下一页</button>
      <button id="smaller" aria-label="缩小">−</button><output></output><button id="larger" aria-label="放大">＋</button>
      <button id="width">适合宽度</button><button id="fit">整页</button>
    </div><div class="paper-stage" tabindex="0"><p role="status"></p><img hidden></div>`;
    const get = selector => host.querySelector(selector);
    const stage = get('.paper-stage'), status = get('p'), image = get('img'), input = get('input');
    function scale(value) {
      zoom = Math.min(3, Math.max(0.1, value));
      image.style.width = 100 * zoom + '%';
      get('output').textContent = Math.round(100 * zoom) + '%';
      get('#smaller').disabled = zoom <= 0.1;
      get('#larger').disabled = zoom >= 3;
    }
    function show(n) {
      page = Math.max(1, Math.min(count, Math.round(n) || page));
      input.value = page;
      get('#prior').disabled = page === 1;
      get('#following').disabled = page === count;
      image.hidden = true;
      status.textContent = '正在加载第 ' + page + ' 页…';
      image.alt = meta.title + ' · 第 ' + page + ' 页';
      image.onload = () => {
        status.textContent = '';
        image.hidden = false;
        stage.scrollTo(0, 0);
      };
      image.onerror = () => {
        status.textContent = '本页暂时无法显示，可切换到文字阅读。 ';
        const retry = document.createElement('button');
        retry.textContent = '重试';
        retry.onclick = () => show(page);
        status.append(retry);
      };
      image.src = api + '/page?page=' + page;
    }
    input.onchange = () => show(input.valueAsNumber);
    input.onkeydown = e => { if (e.key === 'Enter') input.blur(); };
    get('#prior').onclick = () => show(page - 1);
    get('#following').onclick = () => show(page + 1);
    get('#smaller').onclick = () => scale(zoom - .2);
    get('#larger').onclick = () => scale(zoom + .2);
    get('#width').onclick = () => scale(1);
    get('#fit').onclick = () => {
      if (image.naturalHeight) scale(Math.min(1, (stage.clientHeight - 32) * image.naturalWidth / image.naturalHeight / (stage.clientWidth - 32)));
    };
    stage.onkeydown = e => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') show(page + (e.key === 'ArrowRight' ? 1 : -1));
    };
    scale(zoom);
    show(page);
    toggle.onclick = async () => {
      toggle.disabled = true;
      try {
        await pdfText();
        document.body.classList.remove('page-mode');
        toggle.textContent = 'PDF 原版';
        toggle.onclick = layout;
        document.getElementById('page-' + page)?.scrollIntoView();
      } catch {
        status.textContent = '文字版加载失败，请稍后再试。';
      } finally {
        toggle.disabled = false;
      }
    };
  }
  layout();
}

async function pdfText() {
  const data = await json(api + '/preview?continuous=1');
  const headings = data.headings.map(entry => ({ ...entry, href: '#page-' + entry.page }));
  readingPane(headings, data.pages.some(p => p.text.trim())
    ? pdfArticle(data.pages, 'page-', escape) : '<p>此文件没有可提取的文字。</p>');
  enablePdfReading(host, '.pdf-article');
  openPdfAnchor();
}

async function textDocument() {
  const data = await json(api + '/preview');
  const entries = data.blocks.flatMap(({ text, level }, index) =>
    level ? [{ title: text, level, href: '#section-' + index }] : []);
  readingPane(entries, data.blocks.map(({ text, level }, index) => level
    ? `<h2 id="section-${index}">${escape(text)}</h2>`
    : `<div class="file-text">${escape(text)}</div>`).join('')
    + (data.truncated ? '<p>其余内容请下载原件查看。</p>' : ''));
}

async function catalogDocument() {
  const { nodes } = await json('/api/knowledge');
  const node = nodes.find(item => item.id === id && ['document', 'report'].includes(item.kind));
  if (!node) throw new Error('文件不存在或尚未发布。');
  const data = node.data;
  name(node.title);
  actions.innerHTML = link(`/regwiki?view=${node.kind}&id=${encodeURIComponent(id)}`, '资料详情');
  const body = data.source_id || data.official_body
    ? await json(`/api/knowledge/documents/${encodeURIComponent(id)}/content`).catch(() => null) : null;
  const source = httpsLink(data.source_url || data.official_catalog?.official_url);
  if (source) actions.innerHTML += link(source, '打开原文', true);
  if (body?.sourceDownloads && data.source_id) {
    actions.innerHTML += link(downloadRequestUrl('source-' + data.source_id), '获取汇编原件下载权限', true);
  }
  const pages = body?.pages || [];
  const entries = (body?.sections || [])
    .map(section => ({ title: section.label, href: '#page-' + Number(section.page) }));
  const attachments = (body?.attachments || []).filter(file => httpsLink(file.url));
  const content = data.plain_text || body?.text || (!pages.length ? data.description || data.summary : '');
  readingPane(entries, (content ? `<div class="file-text">${escape(content)}</div>` : '')
    + pdfArticle(pages, 'page-', escape)
    + (attachments.length ? '<h2>官方附件</h2><ul>' + attachments.map(file =>
      `<li>${link(file.url, escape(file.title), true)}</li>`).join('') + '</ul>' : '')
    + (!content && !pages.length && !attachments.length ? '<p>暂无可预览内容，可通过资料详情查看来源。</p>' : ''));
  if (pages.length) {
    enablePdfReading(host, '.pdf-article');
    openPdfAnchor();
  }
}
function downloadRequestUrl(scope) {
  return '/regwiki/viewer?download=' + encodeURIComponent(scope);
}

async function authorizedDownload(scope) {
  if (!/^[a-z0-9-]{1,80}$/i.test(scope)) throw new Error('文件链接无效。');
  const corpus = /^source-(nfra|pboc|safe)$/.exec(scope);
  const path = corpus ? '/api/knowledge/sources/' + corpus[1] + '/pdf' : '/api/regwiki/files/' + encodeURIComponent(scope) + '/download';
  const token = new URLSearchParams(location.hash.slice(1)).get('grant') || '';
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  name('原件下载');
  if (!/^[a-f0-9]{64}$/.test(token)) {
    host.innerHTML = `<section class="reading-content"><h2>下载原件需要管理员授权</h2>
      <p>请将资料链接发给管理员，请其签发下载授权链接。</p>${corpus ? '' : link('/regwiki/viewer?id=' + encodeURIComponent(scope), '返回只读预览')}</section>`;
    return;
  }
  host.innerHTML = '<section class="reading-content"><h2>下载授权</h2><p role="status">该链接仅用于这一份文件。</p><button type="button">下载原件</button></section>';
  const button = host.querySelector('button');
  const status = host.querySelector('[role="status"]');
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '正在验证下载权限…';
    try {
      const response = await fetch(path, { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
      if (response.status === 403) {
        status.textContent = '授权无效、已过期或与此文件不匹配，请联系管理员。';
        return;
      }
      if (!response.ok) throw new Error('下载暂不可用，请联系管理员。');
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(response.headers.get('content-disposition') || '');
      const plain = /filename="([^"]+)"/i.exec(response.headers.get('content-disposition') || '');
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = encoded ? decodeURIComponent(encoded[1]) : plain?.[1] || 'RegWiki-原件';
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      status.textContent = '已开始下载。';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

try {
  if (params.has('download')) await authorizedDownload(params.get('download'));
  else {
    if (!/^[a-z0-9-]{1,80}$/i.test(id)) throw new Error('文件链接无效。');
    const meta = await json(api).catch(error => {
      if (error.status !== 404) throw error;
      return null;
    });
    if (meta) {
      name(meta.title || meta.filename);
      actions.innerHTML = link(downloadRequestUrl(id), '获取原件下载权限', true);
      if (meta.format === 'xlsx') await workbook();
      else if (meta.format === 'pdf') await pdf(meta);
      else await textDocument();
    } else await catalogDocument();
  }
} catch (error) {
  host.innerHTML = `<p role="status">${escape(error.message || '文件暂时无法预览。')}</p>`;
} finally {
  markBusy(false);
}
