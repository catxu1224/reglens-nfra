import '../penalty-metrics.js';
import { modelEndpoints } from './report-ai.mjs';

const dimensions = { cause:'处罚案由', risk:'合规风险点', type:'处罚类型', region:'地区', institution:'机构类型',
  authority:'处罚机关', company:'被处罚单位（公司）', month:'月份', audience:'处罚对象' };
const multi = new Set(['cause','risk','type']);
const unknown = new Set(['','其他','其他未具体说明','其他/未识别','未识别','未分类','未知','待核实','违法事实未披露','—','-']);
const pad = n => String(n).padStart(2,'0');
const iso = (y,m,d) => y + '-' + pad(m) + '-' + pad(d);
const endDay = (y,m) => new Date(Date.UTC(y,m,0)).getUTCDate();
const valid = d => typeof d === 'string' && /^20\d\d-\d\d-\d\d$/.test(d) && new Date(d).toJSON()?.slice(0,10) === d;
const chinaToday = () => new Date(Date.now()+8*3600000).toISOString().slice(0,10);
const invalid = message => { throw Object.assign(new Error(message), { userMessage:message }); };

function period(text, today) {
  const year = Number(today.slice(0,4)), month = Number(today.slice(5,7));
  const recent = text.match(/(?:最近|近|过去)(\d{1,3})天/);
  if (recent && +recent[1] > 0) {
    const start = new Date(Date.parse(today) - (Number(recent[1])-1)*86400000).toISOString().slice(0,10);
    return { start, end:today, rest:text.replace(recent[0],'') };
  }
  const normalized = text.replace(/今年|本年/g,year+'年').replace(/去年|上年/g,(year-1)+'年')
    .replace(/本月|这个月/g,year+'年'+month+'月').replace(/上个月|上月/g,(month===1?year-1:year)+'年'+(month===1?12:month-1)+'月')
    .replace(/(20\d\d年)(\d{1,2})(?:至|到|~|—|-)(\d{1,2})月/g,'$1$2月至$3月')
    .replace(/(20\d\d)[-/.](\d{1,2})(?:[-/.](\d{1,2}))?/g,(_,y,m,d)=>y+'年'+m+'月'+(d?d+'日':''))
    .replace(/(20\d\d)年?(?:第?([一二三四1234])季(?:度)?|[Qq]([1-4])|([上下])半年)/g,(_,y,c,q,half)=>{
      const index = q || Number(c) || '一二三四'.indexOf(c)+1;
      const first = half ? (half==='上'?1:7) : index*3-2;
      return y+'年'+first+'月至'+(first+(half?5:2))+'月';
    });
  const range = /(?:从|自)?(20\d\d)年(?:(\d{1,2})月(?:(\d{1,2})[日号])?)?(?:(?:至|到|~|～|—|-)(?:(20\d\d)年)?(?:(\d{1,2})月)?(?:(\d{1,2})[日号])?)?/;
  const match = normalized.match(range);
  if (!match) return { rest:normalized };
  const [raw,y,m,d,y2,m2,d2] = match;
  const throughNow = /[至到]$/.test(raw) && normalized.slice(match.index+raw.length).startsWith('今');
  if (/[至到~～—-]$/.test(raw) && !throughNow) invalid('请补全结束日期。');
  const lastYear = Number(y2 || y), lastMonth = Number(m2 || (y2 ? 12 : m || 12));
  const start = iso(+y,Number(m||1),Number(d||1));
  const end = throughNow ? today : iso(lastYear,lastMonth,Number(d2 || (!y2&&!m2&&d) || endDay(lastYear,lastMonth)));
  if (!valid(start) || !valid(end) || start>end) invalid('日期无效或起止顺序有误，请检查后重试。');
  return { start,end,rest:normalized.replace(raw+(throughNow?'今':''),'') };
}

const properties = {
  start:{type:'string',description:'YYYY-MM-DD，含首日'}, end:{type:'string',description:'YYYY-MM-DD，含末日'},
  group:{type:'string',enum:Object.keys(dimensions)}, limit:{type:'integer',minimum:1,maximum:50},
  sector:{type:'string',enum:['银行','保险','其他']}, audience:{type:'string',enum:['个人','机构']},
  region:{type:'string',description:'省级地区简称'}, company:{type:'string',description:'机构名称关键词'},
  cause:{type:'string',description:'案由关键词'}, risk:{type:'string',description:'风险点关键词'},
  institution:{type:'string',description:'机构类型关键词'}, type:{type:'string',description:'处罚类型关键词'},
};
const tool = { type:'function',function:{name:'rank_penalties',description:'按指定条件统计处罚明细数量，按频次降序分组，默认按处罚案由。只支持单一连续时间段和条件交集。',
  parameters:{type:'object',additionalProperties:false,properties,required:['group']}} };

function validatePlan(plan) {
  if (!plan || typeof plan !== 'object' || !Object.hasOwn(plan,'group')) invalid('请明确要统计的时间和排名维度。');
  for (const [key,value] of Object.entries(plan)) {
    if (!Object.hasOwn(properties,key)) invalid('不支持该统计条件。');
    const spec = properties[key];
    if (spec.type==='integer' ? !Number.isInteger(value)||value<1||value>50 :
      typeof value!=='string'||!value.trim()||value.length>80||spec.enum&&!spec.enum.includes(value)) invalid('统计条件不明确，请调整问题。');
  }
  if (plan.start && !valid(plan.start) || plan.end && !valid(plan.end) || plan.start && plan.end && plan.start>plan.end)
    invalid('请检查起止日期。');
}

async function modelPlan(profile, fetchImpl, question, today, regulator) {
  if (!profile) invalid('暂时无法完整识别条件。请指定日期并简化问题，或在共享模型设置中配置模型。');
  const endpoint = profile.provider==='deepseek' ? modelEndpoints.deepseek : modelEndpoints.qwen[profile.region];
  const response = await fetchImpl(endpoint,{ method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+profile.apiKey},
    body:JSON.stringify({model:profile.model,tools:[tool],tool_choice:'auto',max_tokens:500,
      ...(profile.provider==='deepseek'?{thinking:{type:'disabled'}}:{enable_thinking:false}),
      messages:[{role:'system',content:'只根据用户问题提取处罚条数统计条件，原由、事由、原因均指 cause。没有指定排名维度时按 cause。未提到的条件不要传。时间采用北京时间。不能表示的条件、多时间段对比、其他监管机构、金额排序或非统计问题，不调用工具。不要猜测结果。'},
        {role:'user',content:JSON.stringify({question,today,regulator,dimensions})}]})});
  if (!response.ok) invalid('模型规划失败（HTTP '+response.status+'），请检查共享模型配置或使用示例问法。');
  const calls = (await response.json()).choices?.[0]?.message?.tool_calls;
  if (calls?.length!==1 || calls[0].function?.name!==tool.function.name) invalid('无法用当前统计工具回答，请明确时间、筛选条件和排名维度。');
  try { return JSON.parse(calls[0].function.arguments); } catch { invalid('模型返回的统计条件无法识别。'); }
}

export async function planPenalty(input, profile, fetchImpl=fetch, today=chinaToday()) {
  if (!input || typeof input.question!=='string' || input.question.trim().length<2 || input.question.length>400 ||
      !['nfra','pboc','safe'].includes(input.regulator) || !['row','ticket'].includes(input.unit || 'row')) invalid('请检查问题和监管机构。');
  const question = input.question.normalize('NFKC').replace(/\s+/g,'');
  const agencies = {nfra:/NFRA|(?:国家)?金融监(?:督管理|管)总局|金监总局/ig,pboc:/PBOC|(?:中国)?人民银行|央行|人行/ig,safe:/SAFE|(?:国家)?外汇管理局|外管局/ig};
  for (const [key,re] of Object.entries(agencies)) if (key!==input.regulator && re.test(question)) invalid('问题中的监管机构与当前页不一致，请切换顶部机构后提问。');
  const dates = period(question.replace(agencies[input.regulator],''),today);
  let rest = dates.rest;
  if (dates.start && /20\d\d年|\d+月|\d+天|季度|半年/.test(rest)) invalid('请一次查询一个连续时间段。');
  if (/金额|罚款总额|罚没总额|平均|同比|环比|最少|最低|倒序前|升序/.test(rest)) invalid('当前按处罚数量降序排名，暂不支持金额或增速等指标。');
  const base = {group:'cause'};
  const groups = {cause:/案由|原由|事由|原因|缘由/,risk:/合规风险点|风险点|风险类别/,region:/地区|省份|省市/,month:/月份|每月|按月|哪个月/,institution:/机构类型/,authority:/处罚机关|监管机关/,type:/处罚类型/,company:/被处罚单位|被罚单位|被罚公司/,audience:/处罚对象/};
  for (const [key,re] of Object.entries(groups)) if (re.test(rest)) { base.group=key;rest=rest.replace(re,'');break; }
  rest=rest.replace(/(?:前|top)(\d+|十|五|三)(?:名|位|项|个)?/i,(_,v)=>{base.limit=Number(v)||({十:10,五:5,三:3})[v];return '';});
  rest=rest.replace(/(北京|上海|天津|重庆|河北|河南|山东|山西|陕西|辽宁|吉林|黑龙江|内蒙古|江苏|浙江|安徽|福建|江西|湖北|湖南|广东|广西|海南|四川|贵州|云南|西藏|甘肃|青海|宁夏|新疆)(?:市|省|自治区)?(?!银行)/,(_,v)=>{base.region=v;return '';});
  rest=rest.replace(/银行业|保险业|银行|保险/,v=>{base.sector=v.slice(0,2);return '';});
  rest=rest.replace(/个人|机构/,v=>{base.audience=v;return '';});
  rest=rest.replace(/(?:请问|帮我|统计一下|统计|请帮我|查询|分析|请|期间|时间段|范围内|年度|一共|总共|合计|共有|共计|共|有|多少|几|条目|条数|条|张|笔|件|次|起|个|行政处罚|处罚|罚单|记录|明细|数目|数量|次数|总数|总量|排名|排行|排序|最高|最多|最常见|频次|最高频|高频|前列|第一|哪个|哪项|哪些|什么|按|列出|降序|从高到低|情况|分别|是|为|的|和|及|在|内|了|呢|吗|全部|所有|[,.?!、:;。])/g,'');
  const useModel = Boolean(rest) || !/罚|案由|风险点|原由|事由|记录/.test(question);
  const plan = useModel ? await modelPlan(profile,fetchImpl,input.question,today,input.regulator) : base;
  validatePlan(plan);
  if ((input.start && !valid(input.start)) || (input.end && !valid(input.end))) invalid('请输入有效日期。');
  plan.start = dates.start || plan.start || input.start || '2024-01-01';
  plan.end = dates.end || plan.end || input.end || today;
  plan.limit ??= 10;
  validatePlan(plan);
  return {...plan,regulator:input.regulator,unit:input.unit || 'row',planner:useModel?'model':'local'};
}

function labels(value) {
  return String(value||'').replaceAll('许可、备案','许可\uE000备案').split(/[、,，;；\n|]+/)
    .map(x=>x.replaceAll('\uE000','、').trim()).filter(Boolean);
}
function values(raw,group) {
  if (group==='month') return [raw['发布时间'].slice(0,7)];
  const v = raw[dimensions[group]] || '';
  return multi.has(group) ? labels(v) : [v.trim()];
}

export function analyzePenalties(data,plan) {
  const filters = ['region','company','institution','cause','risk','type'].filter(k=>plan[k]);
  const rows = data.filter(r=>r['发布时间']>=plan.start && r['发布时间']<=plan.end &&
    (!plan.sector||r['机构大类']===plan.sector) && (!plan.audience||r['处罚对象']===plan.audience) &&
    filters.every(k=>values(r,k).some(v=>v.includes(plan[k]))))
    .map(raw=>{
      const text=String(raw['处罚金额']??'').replaceAll(',','');
      const amount=Number(text.match(/[0-9]+(?:\.[0-9]+)?/)?.[0]) * (/亿/.test(text)?1e8:/万/.test(text)?1e4:1);
      return {raw,published:raw['发布时间'],amount,audience:raw['处罚对象']};
    });
  const units = plan.unit==='ticket'?globalThis.PenaltyMetrics.ticketRows(rows):rows;
  const groups = new Map();
  let unclassified=0;
  for (const row of units) {
    const members=row._ticketMembers||[row];
    const names = new Map();
    for (const {raw} of members) for (const value of values(raw,plan.group)) {
      if (!unknown.has(value) && !names.has(value)) names.set(value,raw);
    }
    if (!names.size) unclassified++;
    for (const [name,r] of names) {
      if (!groups.has(name)) groups.set(name,{name,count:0,examples:[]});
      const group=groups.get(name);
      group.count++;
      if (group.examples.length<3) group.examples.push({id:r.source_key,date:r['发布时间'],code:r['文号'],company:r['被处罚单位（公司）']||r['处罚对象']});
    }
  }
  const sorted=[...groups.values()].sort((a,b)=>b.count-a.count||a.name.localeCompare(b.name,'zh-CN'));
  const ranking=sorted.slice(0,plan.limit);
  ranking.forEach((g,i)=>{g.rank=i && g.count===ranking[i-1].count?ranking[i-1].rank:i+1;});
  return {plan,dimension:dimensions[plan.group],count:units.length,rows:rows.length,unclassified,ranking,
    groups:sorted.length,topTies:sorted.filter(r=>r.count===sorted[0].count).length};
}
