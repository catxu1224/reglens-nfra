export const modelProviderNames = { deepseek: 'DeepSeek', qwen: '千问' };
const defaultModels = { deepseek: 'deepseek-flash', qwen: 'qwen-plus' };

export function modelErrorMessage(reason, provider) {
  const upstream = /^(deepseek|qwen)_(401|402|403|429)$/.exec(reason);
  const service = modelProviderNames[provider || upstream?.[1]] || '模型服务';
  const code = upstream ? { 401: 'model_auth', 402: 'model_balance', 403: 'model_auth', 429: 'model_limit' }[upstream[2]] : reason;
  const messages = {
    model_auth: 'API Key 无效、地域不匹配或无权调用该模型。',
    model_balance: `${service} API 账户余额不足（402）。请为该账户充值，或在模型设置中切换服务商。`,
    model_limit: `${service}调用频率或额度已达上限，请稍后重试或查看服务商额度。`,
    invalid_citations: '模型回答的引用未通过原文校验。',
    model_request_failed: '模型服务调用失败，请稍后重试。',
  };
  return Object.hasOwn(messages, code) ? messages[code] : messages.model_request_failed;
}

export async function readModelProfile() {
  const response = await fetch('/api/model-profile', { cache: 'no-store' });
  if (!response.ok) throw new Error('model_profile_unavailable');
  return response.json();
}

function safeReturn() {
  const value = new URLSearchParams(location.search).get('return') || '';
  let target;
  try { target = new URL(value, location.origin); } catch { return null; }
  const products = { '/regwiki': '银行业监管知识百科', '/reglens': 'RegLens', '/reginsight': 'RegInsight' };
  if (target.origin === location.origin && Object.hasOwn(products, target.pathname)) {
    return { url: target.href, label: products[target.pathname] };
  }
  return null;
}

async function renderModelSettings(form) {
  const fields = form.elements;
  const region = document.querySelector('#modelRegion');
  const semantic = document.querySelector('#modelSemantic');
  const hint = document.querySelector('#modelKeyHint');
  const status = document.querySelector('#modelProfileStatus');
  const save = form.querySelector('[type="submit"]');
  const remove = document.querySelector('#removeModelProfile');
  const back = document.querySelector('#returnToProduct');
  const destination = safeReturn();
  if (destination) {
    back.href = destination.url;
    back.textContent = `返回 ${destination.label}`;
    back.hidden = false;
  }

  let profile = { configured: false };
  function refreshControls() {
    const qwen = fields.provider.value === 'qwen';
    const matchingKey = profile.configured && fields.provider.value === profile.provider
      && (!qwen || fields.region.value === profile.region);
    region.hidden = !qwen;
    semantic.hidden = !qwen || fields.region.value !== 'beijing';
    fields.apiKey.required = !matchingKey;
    hint.textContent = matchingKey ? '已保存 API Key，留空可继续使用。' : '请输入所选服务商及地域的 API Key。';
    remove.hidden = !profile.configured;
  }
  function show(saved) {
    profile = saved;
    fields.provider.value = saved.provider || 'deepseek';
    fields.model.value = saved.model || defaultModels.deepseek;
    fields.region.value = saved.region || 'beijing';
    fields.semantic.checked = saved.provider === 'qwen' ? saved.semantic : true;
    fields.apiKey.value = '';
    refreshControls();
  }
  function setBusy(busy) {
    save.disabled = busy;
    remove.disabled = busy;
    for (const name of ['provider', 'region', 'model', 'apiKey', 'semantic']) fields[name].disabled = busy;
  }
  async function update(method, payload) {
    setBusy(true);
    status.textContent = method === 'PUT' ? '正在保存…' : '正在清除…';
    try {
      const response = await fetch('/api/model-profile', {
        method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!response.ok) {
        status.textContent = response.status === 400 ? '请检查模型名称、API Key 和服务商地域。' : '暂时无法更新配置，请重试。';
        return;
      }
      show(await response.json());
      status.textContent = profile.configured ? '已保存，三个产品均可使用。' : '已清除当前浏览器的模型配置。';
    } catch {
      status.textContent = '连接中断，请重试。';
    } finally {
      setBusy(false);
    }
  }

  fields.provider.addEventListener('change', () => {
    fields.model.value = fields.provider.value === profile.provider ? profile.model : defaultModels[fields.provider.value];
    fields.apiKey.value = '';
    refreshControls();
  });
  fields.region.addEventListener('change', () => {
    fields.apiKey.value = '';
    refreshControls();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    update('PUT', {
      provider: fields.provider.value, region: fields.region.value, model: fields.model.value.trim(),
      apiKey: fields.apiKey.value.trim(), semantic: !semantic.hidden && fields.semantic.checked,
    });
  });
  remove.addEventListener('click', () => update('DELETE', {}));

  setBusy(true);
  try {
    show(await readModelProfile());
    status.textContent = profile.configured ? `当前使用 ${modelProviderNames[profile.provider]} · ${profile.model}` : '当前浏览器尚未保存模型配置。';
  } catch {
    status.textContent = '模型配置暂时无法读取，请刷新后重试。';
  } finally {
    setBusy(false);
  }
}

const settingsForm = document.querySelector('#modelProfileForm');
if (settingsForm) renderModelSettings(settingsForm);
