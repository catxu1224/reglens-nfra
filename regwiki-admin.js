import { reportingDirectoryList, reportingFileTags } from './reporting-directories.mjs?v=2';

const workspace = document.querySelector('#adminWorkspace');
const notice = document.querySelector('#adminNotice');
const menus = document.querySelectorAll('[data-admin-view]');
const kinds = {
  document: '制度法规', system: '报送体系', report: '监管报表', metric: '指标与释疑',
  term: '术语与标准', constraint: '业务合规约束', framework: '能力评估框架',
  quality: '数据质量', annual: '年报披露', institution: '金融机构', topic: '专题研究',
};
const statuses = {
  draft: '草稿', reviewing: '待审核', published: '已发布', offline: '已下线',
  pending: '待处理', processing: '处理中', resolved: '已解决', rejected: '已驳回',
};
const auditLabels = {
  create_draft: '新建草稿', save_draft: '保存草稿', submit: '提交审核', return: '退回草稿',
  publish: '发布', offline: '下线', 'correction:processing': '受理纠错',
  'correction:resolved': '解决纠错', 'correction:rejected': '驳回纠错',
  import_succeeded: '导入成功', import_failed: '导入失败', download_grant: '签发原件下载授权',
};
const commonFields = {
  reporting_tags: '报送资料标签', reporting_directory: '报送体系目录', category: '主题分类', summary: '摘要', description: '说明', document_code: '文号',
  issuing_agency: '发文机构', document_type: '制度类型', validity: '效力',
  publish_date: '发布日期', effective_date: '生效日期', source_url: '原文链接', plain_text: '正文',
  code: '编码', frequency: '报送频度', applicable_scope: '适用范围', definition: '定义',
  formula: '计算公式', requirement_text: '监管要求', unit: '单位', english_name: '英文名称',
  abbreviation: '缩写', term_type: '术语类型', region: '地区', report_type: '类型',
};
const kindFields = {
  document: ['document_code', 'issuing_agency', 'document_type', 'category', 'validity', 'publish_date', 'effective_date', 'source_url', 'summary', 'plain_text'],
  report: ['code', 'report_type', 'frequency', 'applicable_scope', 'source_url', 'description'],
  system: ['code', 'description'],
  metric: ['code', 'category', 'unit', 'definition', 'formula', 'requirement_text', 'source_url'],
  term: ['english_name', 'abbreviation', 'term_type', 'category', 'definition', 'source_url'],
  annual: ['report_type', 'publish_date', 'region', 'source_url', 'description'],
};
const longFields = new Set(['summary', 'description', 'definition', 'requirement_text', 'plain_text']);
const safe = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const options = object => Object.entries(object).map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
const date = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '迁入历史快照';
let key = '';
let currentRequest = 0;
let selectedId = '';
let selectedKind = '';
let selectedStatus = '';
let correctionStatus = '';

async function api(path, method = 'GET', body) {
  const response = await fetch('/api/regwiki' + path, {
    method,
    headers: { ...(key && { Authorization: `Bearer ${key}` }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || '请求失败。');
  return payload;
}

function feedback(message = '') {
  notice.textContent = message;
}

function login(state) {
  if (!state.database || !state.adminConfigured) {
    workspace.innerHTML = '<section class="panel knowledge-panel"><h2>后台待配置</h2><p>在服务端配置共享数据库 DATABASE_URL 和 REGWIKI_ADMIN_KEY 后，重启服务即可登录。</p></section>';
    return;
  }
  workspace.innerHTML = `<form class="panel knowledge-panel" id="adminLogin">
    <label class="knowledge-field">后台管理密钥<input type="password" name="key" required autocomplete="current-password"></label>
    <button type="submit">进入后台</button></form>`;
  document.querySelector('#adminLogin').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    key = new FormData(form).get('key');
    try {
      await api('/admin/content');
      render();
    } catch (error) {
      key = '';
      feedback(error.message);
      button.disabled = false;
    }
  });
}

function listCards(items) {
  return items.length ? `<div class="knowledge-items">${items.map(item => `<article class="panel knowledge-panel">
    <h3><button class="admin-link" type="button" data-node="${safe(item.id)}">${safe(item.title)}</button></h3>
    <p>${kinds[item.kind]} · ${statuses[item.status]}${item.live_status === 'published' && item.status !== 'published' ? ' · 上一版本在线' : ''}</p>
  </article>`).join('')}</div>` : '<p>暂无符合条件的资料。</p>';
}

function directoryOptions(current) {
  return '<option value="">未归类</option>' + reportingDirectoryList.map(({ id, title }) =>
    `<option value="${safe(id)}"${id === current ? ' selected' : ''}>${'　'.repeat(id.split('/').length - 1)}${safe(title)}</option>`
  ).join('');
}

function tagFields(selected = []) {
  return `<fieldset class="reporting-tag-fields"><legend>报送资料标签 <span>可多选</span></legend>
    <div>${reportingFileTags.map(([id, label]) =>
      `<label><input type="checkbox" name="reporting_tag" value="${id}"${selected.includes(id) ? ' checked' : ''}><span>${label}</span></label>`
    ).join('')}</div></fieldset>`;
}

function editorFields(item) {
  const fields = kindFields[item.kind] || ['category', 'description', 'source_url'];
  const directory = ['document', 'report'].includes(item.kind)
    ? `<label class="knowledge-field">报送体系目录<select data-field="reporting_directory">${directoryOptions(item.data.reporting_directory)}</select></label>${tagFields(item.data.reporting_tags || [])}`
    : '';
  return directory + fields.map(field => {
    const value = safe(item.data[field]);
    return `<div class="knowledge-field"><label for="admin-field-${field}">${commonFields[field]}</label>${longFields.has(field)
      ? `<textarea id="admin-field-${field}" data-field="${field}">${value}</textarea>`
      : `<input id="admin-field-${field}" data-field="${field}" value="${value}">`}</div>`;
  }).join('');
}

function versionPanels(versions, item) {
  if (!versions.length) return '<p>尚无保存的发布版本。</p>';
  return `<h3>发布历史</h3>${versions.map(v => {
    const keys = new Set([...Object.keys(v.data), ...Object.keys(item.data)]);
    const changes = [...keys].filter(k => JSON.stringify(v.data[k]) !== JSON.stringify(item.data[k]));
    if (item.title !== v.title) changes.unshift('标题');
    return `<details><summary>第 ${v.version} 版 · ${date(v.published_at)}</summary>
      <p>与当前稿件差异字段：${safe(changes.map(k => commonFields[k] || k).join('、') || '无')}</p>
      <pre class="admin-version">${safe(JSON.stringify({ title: v.title, ...v.data }, null, 2))}</pre></details>`;
  }).join('')}`;
}

function openEditor({ item, previous, versions, originalAvailable }) {
  const editable = item.status !== 'reviewing';
  const live = previous?.status === 'published' ? previous : item.status === 'published' ? item : null;
  const liveDirectory = live?.data.reporting_directory;
  const taggedWithoutDirectory = Boolean(item.data.reporting_tags?.length && !item.data.reporting_directory);
  const actions = item.status === 'draft' ? [['submit', '提交审核']]
    : item.status === 'reviewing' ? [['return', '退回草稿'], ['publish', '发布']] : [];
  if ((previous || item).status === 'published') actions.push(['offline', '下线已发布版本']);
  const advanced = ['versions', 'explanations', 'domains', 'levels', 'forms', 'fields', 'rules'];
  workspace.innerHTML = `<section class="panel knowledge-panel">
    <h2>${safe(item.title)}</h2><p>${kinds[item.kind]} · ${statuses[item.status]}</p>
    ${taggedWithoutDirectory ? '<p class="knowledge-notice">已选择报送资料标签。请选择并保存报送体系目录，发布后才能从对应目录查到该资料。</p>' : ''}
    ${live ? `<p><a href="/regwiki?view=${encodeURIComponent(live.kind)}&amp;id=${encodeURIComponent(live.id)}" target="_blank" rel="noopener noreferrer">查看前台资料</a>
      ${liveDirectory ? ` · <a href="/regwiki?view=reporting&amp;directory=${encodeURIComponent(liveDirectory)}" target="_blank" rel="noopener noreferrer">查看前台归档目录</a>` : ''}</p>` : ''}
    <form id="editorForm">
      <fieldset ${editable ? '' : 'disabled'}>
        <label class="knowledge-field">名称<input name="title" value="${safe(item.title)}" required maxlength="250"></label>
        ${editorFields(item)}
        <details><summary>结构化资料</summary><p>可维护版本、指标释疑和报表字段，保留 JSON 对象结构。</p>
          <label class="knowledge-field">结构化资料 JSON<textarea name="extra" rows="7">${safe(JSON.stringify(
            Object.fromEntries(advanced.filter(key => key in item.data).map(key => [key, item.data[key]])), null, 2
          ))}</textarea></label></details>
        <button type="submit">保存草稿</button>
      </fieldset>
    </form>
    <div class="knowledge-search">${actions.map(([action, label]) => `<button type="button" data-transition="${action}">${label}</button>`).join('')}
      ${originalAvailable ? `<button type="button" data-grant="${safe(item.id)}">签发下载授权</button>` : ''}
      <button type="button" data-back>返回列表</button></div>
    <div id="downloadGrantResult" aria-live="polite"></div>
    ${versionPanels(versions, item)}</section>`;
  const editor = document.querySelector('#editorForm');
  editor.addEventListener('input', () => {
    const submitReview = workspace.querySelector('[data-transition="submit"]');
    if (submitReview) submitReview.disabled = true;
  });
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const extra = JSON.parse(form.elements.extra.value);
      if (!extra || Array.isArray(extra) || typeof extra !== 'object') throw new Error('结构化资料须为 JSON 对象。');
      const data = { ...item.data };
      for (const key of advanced) delete data[key];
      Object.assign(data, Object.fromEntries(advanced.filter(key => key in extra).map(key => [key, extra[key]])));
      for (const field of form.querySelectorAll('[data-field]')) {
        if (field.value.trim()) data[field.dataset.field] = field.value.trim();
        else delete data[field.dataset.field];
      }
      if (form.querySelector('.reporting-tag-fields')) {
        const tags = new FormData(form).getAll('reporting_tag');
        if (tags.length) data.reporting_tags = tags;
        else delete data.reporting_tags;
      }
      await api(`/admin/content/${encodeURIComponent(item.id)}`, 'PATCH', { title: form.elements.title.value, data, revision: item.revision });
      await render('草稿已保存。');
    } catch (error) {
      feedback(error.message);
    } finally {
      button.disabled = false;
    }
  });
  for (const button of workspace.querySelectorAll('[data-transition]')) {
    button.addEventListener('click', async () => {
      const { transition } = button.dataset;
      if (transition === 'offline' && !window.confirm('下线后，该资料会从三个产品的共享知识库中隐藏。确认下线？')) return;
      if (transition === 'publish' && !window.confirm('确认将审核稿发布到共享知识库？')) return;
      button.disabled = true;
      try {
        const result = await api(`/admin/content/${encodeURIComponent(item.id)}/transition`, 'POST', { action: transition, revision: item.revision });
        await render(result.version ? `已发布第 ${result.version} 版。` : '状态已更新。');
      } catch (error) {
        feedback(error.message);
      } finally {
        button.disabled = false;
      }
    });
  }
}

function contentList(items, reviewOnly) {
  const filterStatuses = { draft: '草稿', reviewing: '待审核', published: '已发布', offline: '已下线' };
  workspace.innerHTML = `<section class="panel knowledge-panel"><h2>${reviewOnly ? '待审核列表' : '内容管理'}</h2>
    <div class="knowledge-search">
      <input aria-label="搜索资料" id="adminSearch" placeholder="搜索资料名称">
      <select id="adminKind" aria-label="资料类型"><option value="">所有类型</option>${options(kinds)}</select>
      ${reviewOnly ? '' : `<select id="adminState" aria-label="发布状态"><option value="">所有状态</option>${options(filterStatuses)}</select>`}
    </div>${reviewOnly ? '' : `<details><summary>新增资料</summary><form id="createDraft" class="knowledge-search">
      <select name="kind" aria-label="新资料类型">${options(kinds)}</select>
      <input name="title" aria-label="新资料名称" placeholder="名称" required maxlength="250">
      <button type="submit">新建草稿</button></form></details>`}
    <div id="adminList"></div></section>`;
  const search = workspace.querySelector('#adminSearch');
  const kind = workspace.querySelector('#adminKind');
  const status = workspace.querySelector('#adminState');
  kind.value = selectedKind;
  if (status) status.value = selectedStatus;
  const filter = () => {
    selectedKind = kind.value;
    if (status) selectedStatus = status.value;
    const keyword = search.value.trim().toLowerCase();
    workspace.querySelector('#adminList').innerHTML = listCards(items.filter(item =>
      (!kind.value || item.kind === kind.value) && (!status?.value || item.status === status.value)
      && (!reviewOnly || item.status === 'reviewing') && item.title.toLowerCase().includes(keyword)));
  };
  search.addEventListener('input', filter);
  kind.addEventListener('change', filter);
  status?.addEventListener('change', filter);
  workspace.querySelector('#createDraft')?.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const result = await api('/admin/content', 'POST', Object.fromEntries(new FormData(form)));
      selectedId = result.id;
      await render('草稿已创建。');
    } catch (error) {
      feedback(error.message);
    } finally {
      button.disabled = false;
    }
  });
  filter();
}

function corrections(items) {
  workspace.innerHTML = `<section class="panel knowledge-panel"><h2>纠错处理</h2>
    <label class="knowledge-field">状态<select id="correctionFilter"><option value="">全部</option>${options(
      { pending: '待处理', processing: '处理中', resolved: '已解决', rejected: '已驳回' }
    )}</select></label>
    ${items.length ? items.map(item => `<article class="panel knowledge-panel knowledge-draft">
      <h3>${safe(item.resource_title)}</h3><p>${safe(item.category)} · ${statuses[item.status]} · ${date(item.created_at)}</p>
      <p>${safe(item.description)}</p>${item.source_url ? `<p><a href="${safe(item.source_url)}" target="_blank" rel="noreferrer">查看反馈来源</a></p>` : ''}
      ${item.admin_note ? `<p>处理意见：${safe(item.admin_note)}</p>` : ''}
      ${['pending', 'processing'].includes(item.status) ? `<form data-correction="${safe(item.id)}">
        <label class="knowledge-field">处理结果<select name="status">${options(item.status === 'pending'
          ? { processing: '处理中', resolved: '已解决', rejected: '已驳回' }
          : { resolved: '已解决', rejected: '已驳回' })}</select></label>
        <label class="knowledge-field">处理意见<textarea name="note" required maxlength="3000"></textarea></label>
        <button type="submit">保存处理结果</button></form>` : ''}
    </article>`).join('') : '<p>暂无纠错记录。</p>'}</section>`;
  const filter = workspace.querySelector('#correctionFilter');
  filter.value = correctionStatus;
  filter.addEventListener('change', () => {
    correctionStatus = filter.value;
    render();
  });
  for (const form of workspace.querySelectorAll('form[data-correction]')) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const button = form.querySelector('button');
      button.disabled = true;
      try {
        await api(`/admin/corrections/${form.dataset.correction}`, 'PATCH', Object.fromEntries(new FormData(form)));
        await render('纠错状态已更新。');
      } catch (error) {
        feedback(error.message);
      } finally {
        button.disabled = false;
      }
    });
  }
}

function imports(items) {
  const directory = new URLSearchParams(location.search).get('directory');
  const states = { processing: '解析中', succeeded: '已解析', failed: '解析失败' };
  workspace.innerHTML = `<div class="import-workspace">
    <section class="panel knowledge-panel import-panel">
      <header class="import-heading"><h2>上传与解析</h2><p>将报送资料导入为草稿，审核发布后在目录中可见。</p></header>
      <form id="importForm">
        <div class="import-layout">
          <div class="import-file">
            <h3>资料文件</h3>
            <label class="import-drop">
              <input type="file" name="file" aria-label="选择导入文件" aria-describedby="importFileInfo" accept=".docx,.pdf,.xlsx,.txt" required>
              <span class="import-file-icon" aria-hidden="true"></span>
              <strong id="importFileTitle">拖放文件到此处，或点击选择</strong>
              <span id="importFileInfo">DOCX、文本型 PDF、XLSX、UTF-8 TXT · 单个文件最多 8 MB</span>
            </label>
          </div>
          <div class="import-classification">
            <h3>目录与标签</h3>
            <label class="knowledge-field">报送体系目录<select name="directory">${directoryOptions(directory)}</select></label>
            ${tagFields()}
          </div>
        </div>
        <div class="import-footer">
          <p id="importFileError" role="status"></p>
          <button type="submit" disabled>上传并解析</button>
        </div>
      </form>
    </section>
    <section class="panel knowledge-panel import-panel import-history">
      <header class="import-heading"><h2>最近导入</h2></header>
      <div id="downloadGrantResult" aria-live="polite"></div>
      <details><summary>汇编原件下载授权</summary><div class="import-record-actions">
        <button type="button" data-grant="source-nfra">NFRA 汇编</button>
        <button type="button" data-grant="source-pboc">PBOC 汇编</button>
        <button type="button" data-grant="source-safe">SAFE 汇编</button>
      </div></details>
      ${items.length ? items.map(item => `<article class="import-record">
        <div class="import-record-main">
          <div><h3>${safe(item.filename)}</h3>
            <p><span class="import-status import-status-${safe(item.status)}">${safe(item.editorial_status ? statuses[item.editorial_status] : states[item.status])}</span> <time>${date(item.created_at)}</time></p>
          </div>
          <div class="import-record-actions"><button type="button" data-download="${safe(item.id)}" data-filename="${safe(item.filename)}">下载原文件</button>
            ${item.draft_id ? `<button type="button" data-node="${safe(item.draft_id)}">${item.editorial_status === 'draft' ? '打开草稿' : '查看资料'}</button>` : ''}
            ${item.editorial_status === 'published' ? `<button type="button" data-grant="${safe(item.draft_id)}">签发下载授权</button>` : ''}
          </div>
        </div>
        ${item.summary?.error ? `<p class="import-record-error">${safe(item.summary.error)}</p>` : ''}
        ${item.status === 'succeeded' ? `<details><summary>解析预览</summary><pre class="admin-version">${safe(JSON.stringify(item.summary, null, 2))}</pre></details>` : ''}
      </article>`).join('') : '<div class="import-empty"><p>暂无导入记录</p></div>'}
    </section></div>`;
  const form = workspace.querySelector('#importForm');
  const fileInput = form.elements.file;
  const drop = form.querySelector('.import-drop');
  const button = form.querySelector('[type="submit"]');
  const fileTitle = form.querySelector('#importFileTitle');
  const fileInfo = form.querySelector('#importFileInfo');
  const fileError = form.querySelector('#importFileError');
  const formats = /\.(docx|pdf|xlsx|txt)$/i;
  const maxSize = 8 * 1024 * 1024;
  const defaultFileInfo = fileInfo.textContent;
  let uploading = false;
  function showFile(message = '') {
    const file = fileInput.files[0];
    const error = message || (file && (!formats.test(file.name) ? '请选择 DOCX、PDF、XLSX 或 TXT 文件。'
      : !file.size || file.size > maxSize ? '请选择 8 MB 以内的非空文件。' : ''));
    if (error && !message) fileInput.value = '';
    const selected = fileInput.files[0];
    button.disabled = uploading || !selected;
    drop.classList.toggle('has-file', Boolean(selected));
    fileTitle.textContent = selected?.name || '拖放文件到此处，或点击选择';
    fileInfo.textContent = selected ? `${selected.size >= 1024 * 1024
      ? (selected.size / (1024 * 1024)).toFixed(1) + ' MB' : Math.max(1, Math.round(selected.size / 1024)) + ' KB'} · 点击更换文件` : defaultFileInfo;
    fileError.textContent = error || '';
  }
  fileInput.addEventListener('change', () => showFile());
  drop.addEventListener('dragover', event => {
    event.preventDefault();
    event.dataTransfer.dropEffect = uploading ? 'none' : 'copy';
    if (!uploading) drop.classList.add('is-dragging');
  });
  drop.addEventListener('dragleave', event => {
    if (!drop.contains(event.relatedTarget)) drop.classList.remove('is-dragging');
  });
  drop.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('is-dragging');
    if (uploading) return;
    if (event.dataTransfer.files.length !== 1) return showFile('每次请选择一个文件。');
    fileInput.files = event.dataTransfer.files;
    showFile();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (uploading || !fileInput.files.length) return;
    const fields = new FormData(form);
    const file = fields.get('file');
    const tags = fields.getAll('reporting_tag');
    if (tags.length && !fields.get('directory')) {
      fileError.textContent = '已选择报送资料标签，请先选择报送体系目录。';
      form.elements.directory.focus();
      return;
    }
    uploading = true;
    button.disabled = true;
    fileInput.disabled = true;
    button.textContent = '正在上传和解析…';
    feedback('正在上传和解析…');
    try {
      const query = new URLSearchParams({ filename: file.name, directory: fields.get('directory') });
      for (const tag of tags) query.append('tag', tag);
      const response = await fetch(`/api/regwiki/admin/imports?${query}`, {
        method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/octet-stream' }, body: file,
      });
      const data = await response.json();
      if (response.ok) {
        const url = new URL(location.href);
        if (fields.get('directory')) url.searchParams.set('directory', fields.get('directory'));
        else url.searchParams.delete('directory');
        history.replaceState(null, '', url);
      }
      if (response.ok) {
        selectedId = data.draftId;
        await render('解析完成，已打开草稿。提交审核并发布后，前台即可查询。');
      }
      else feedback(data.error || '上传失败，请重试。');
    } catch (error) {
      feedback(error.message);
    } finally {
      uploading = false;
      fileInput.disabled = false;
      button.textContent = '上传并解析';
      showFile();
    }
  });
}

async function downloadOriginal(button) {
  button.disabled = true;
  try {
    const response = await fetch(`/api/regwiki/admin/imports/${encodeURIComponent(button.dataset.download)}/file`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!response.ok) throw new Error('无法读取源文件。');
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = button.dataset.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    feedback(error.message);
  } finally {
    button.disabled = false;
  }
}

async function issueDownloadGrant(button) {
  const target = workspace.querySelector('#downloadGrantResult');
  if (!target) return;
  button.disabled = true;
  try {
    const { token, expiresAt } = await api('/admin/download-grants', 'POST', { scope: button.dataset.grant });
    const url = new URL('/regwiki/viewer', location.origin);
    url.searchParams.set('download', button.dataset.grant);
    url.hash = 'grant=' + token;
    target.innerHTML = `<div class="knowledge-field">
      <label for="downloadGrantLink">下载授权链接 · ${safe(new Date(expiresAt).toLocaleString('zh-CN'))} 到期</label>
      <input id="downloadGrantLink" type="text" readonly value="${safe(url.href)}">
      <button type="button">复制授权链接</button></div>`;
    const field = target.querySelector('input');
    target.querySelector('button').addEventListener('click', async () => {
      field.select();
      try {
        await navigator.clipboard.writeText(field.value);
        feedback('授权链接已复制，可发给申请人。');
      } catch {
        feedback('请选择并复制授权链接。');
      }
    });
    field.focus();
    field.select();
  } catch (error) {
    feedback(error.message);
  } finally {
    button.disabled = false;
  }
}

workspace.addEventListener('click', event => {
  const button = event.target.closest('[data-node], [data-back], [data-lock], [data-download], [data-grant]');
  if (!button) return;
  if (button.hasAttribute('data-grant')) return issueDownloadGrant(button);
  if (button.hasAttribute('data-download')) return downloadOriginal(button);
  selectedId = button.dataset.node || '';
  if (button.hasAttribute('data-lock')) key = '';
  render();
});

async function render(message) {
  const request = ++currentRequest;
  feedback(message);
  try {
    if (!key) return login(await api('/status'));
    const view = location.hash.slice(1) || 'overview';
    for (const menu of menus) {
      const active = menu.dataset.adminView === view;
      menu.classList.toggle('active', active);
      if (active) menu.setAttribute('aria-current', 'page');
      else menu.removeAttribute('aria-current');
    }
    if (selectedId) {
      const data = await api(`/admin/content/${encodeURIComponent(selectedId)}`);
      if (currentRequest === request) openEditor(data);
      return;
    }
    if (['corrections', 'imports', 'audit'].includes(view)) {
      const { items } = await api(view === 'corrections' ? `/admin/corrections?status=${correctionStatus}` : `/admin/${view}`);
      if (currentRequest !== request) return;
      if (view === 'corrections') corrections(items);
      else if (view === 'imports') imports(items);
      else workspace.innerHTML = `<section class="panel knowledge-panel"><h2>最近操作</h2>${items.length ? `<ul>${items.map(item =>
        `<li>${date(item.created_at)} · ${safe(auditLabels[item.action] || item.action)} · ${safe(item.resource_id)}</li>`
      ).join('')}</ul>` : '<p>暂无操作记录。</p>'}</section>`;
      return;
    }
    const { items } = await api('/admin/content');
    if (currentRequest !== request) return;
    if (view === 'content' || view === 'publish') return contentList(items, view === 'publish');
    workspace.innerHTML = `<div class="knowledge-items knowledge-counts">${['draft', 'reviewing', 'published', 'offline'].map(state =>
      `<article class="panel knowledge-panel"><strong>${items.filter(item => item.status === state).length}</strong>${statuses[state]}</article>`
    ).join('')}</div><button type="button" data-lock>退出后台</button>`;
  } catch (error) {
    if (currentRequest === request) feedback(error.message);
  }
}

window.addEventListener('hashchange', () => {
  selectedId = '';
  render();
});
render();
