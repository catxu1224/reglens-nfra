const form = document.querySelector('#lensAsk');
const question = document.querySelector('#lensQuestion');
const results = document.querySelector('#lensResults');
const status = document.querySelector('#lensStatus');
const unit = document.querySelector('#countDimension');
const button = form.querySelector('[type=submit]');
const esc = text => String(text??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const format = n=>n.toLocaleString('zh-CN');
const labels = {sector:'行业',region:'地区',company:'被罚单位',institution:'机构类型',audience:'处罚对象',cause:'案由',risk:'风险点',type:'处罚类型'};

function render({source,plan:p,count,rows,dimension,unclassified,ranking,groups,topTies}) {
  const measure = p.unit==='ticket'?'张归并罚单':'条处罚明细';
  const scope = [p.regulator.toUpperCase(),p.start+' 至 '+p.end,
    ...Object.entries(labels).filter(([k])=>p[k]).map(([k,label])=>label+' · '+p[k])];
  const top=ranking[0];
  const names=ranking.filter(r=>r.rank===1).map(r=>r.name).slice(0,3);
  const answer=top ? `按${dimension}统计，${names.join('、')}${topTies>3?'等 '+topTies+' 项':''}${topTies>1?'并列':''}第一，涉及 ${format(top.count)} ${measure}（${(100*top.count/count).toFixed(1)}%）。`
    : count ? '没有可用于排名的具体分类。' : '所选范围暂无已收录记录。';
  return `<article class="panel lens-output"><p class="eyebrow">${scope.map(esc).join('　/　')}</p>
    <h2>共 ${format(count)} ${measure}${p.unit==='ticket'?'（原始明细 '+format(rows)+' 条）':''}</h2>
    <p>${esc(answer)}</p>
    ${top?`<h3>${dimension}排名 <small>显示 ${ranking.length} / ${groups} 项 · 展开查看明细示例</small></h3>`:''}
    ${ranking.map(item=>`<details><summary><b>${item.rank}</b><span>${esc(item.name)}</span>
      <span class="lens-track"><i style="width:${100*item.count/top.count}%"></i></span><strong>${format(item.count)}</strong>
      <small>${(100*item.count/count).toFixed(1)}%</small></summary>
      ${item.examples.map(r=>`<a href="/reglens?regulator=${p.regulator}&amp;case=${encodeURIComponent(r.id)}" target="_blank" rel="noopener">${esc([r.date,r.company,r.code].filter(Boolean).join(' · '))} ↗</a>`).join('')}</details>`).join('')}
    <p class="lens-note">${source} · ${p.planner==='model'?'模型规划':'本地识别'} · 按${p.regulator==='safe'?'发文或决定日期':'发布日期'}统计，排除无日期记录。仅反映已收录数据。<br>
    按库内原始分类统计，同一${p.unit==='ticket'?'罚单':'条目'}的相同标签只计一次，不同标签分别计数。占比分母为全部命中记录。
    仅含“其他”、未识别或无具体分类的 ${format(unclassified)} ${measure}计入总数，不参与排名。</p></article>`;
}

form.querySelectorAll('.lens-prompts button').forEach(b=>b.onclick=()=>{question.value=b.textContent;question.focus();});
let version=0;
unit.addEventListener('change',()=>{version++;results.replaceChildren();status.textContent='统计口径已变更，请重新提问。';});
form.onsubmit=async event=>{
  event.preventDefault();
  const current=++version;
  button.disabled=true;
  results.replaceChildren();
  status.textContent='正在核对统计条件并读取处罚明细…';
  try {
    const response=await fetch('/api/penalties/ask',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({regulator:REGULATOR,unit:unit.value,question:question.value,start:form.elements.start.value,end:form.elements.end.value})});
    const result=await response.json();
    if (current!==version) return;
    if (!response.ok) {status.textContent=result.error;return;}
    results.innerHTML=render(result);
    status.textContent='';
  } catch { status.textContent='连接失败，请稍后重试。'; }
  finally { button.disabled=false; }
};

function syncView() {
  const active=document.querySelector('#askView').classList.contains('active-view');
  const url=new URL(location.href);
  if (active) {url.searchParams.set('view','ask');url.searchParams.delete('case');}
  else if (url.searchParams.get('view')==='ask') url.searchParams.delete('view');
  history.replaceState(null,'',url);
}
document.querySelectorAll('.nav-item').forEach(b=>b.addEventListener('click',syncView));
if (new URLSearchParams(location.search).get('view')==='ask') window.showView('ask');
