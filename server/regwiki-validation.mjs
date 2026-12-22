import { qaAgency, qaCollection } from '../reporting-directories.mjs';
import { columnIndex } from './regwiki-tools.mjs';

const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s“”"'「」【】]/g, '');
const nonempty = /非空|不(?:得|能|可|为|允许)(?:为)?空|必填|允许为空|可以为空|能否为空|可否为空|是否可空|不能为空/;
const versionOf = text => norm(text).match(/(?<![\d.])\d{1,2}\.\d{1,2}(?![\d.])/g) || [];
const fail = notice => ({ status:'insufficient', ranking:'analysis', sources:[], claims:[], notice });

export function validationRequest(question) {
  const q = norm(question);
  const list = !nonempty.test(q) && /校验|检核|核验/.test(q)
    && !/分组|覆盖率|统计各|哪些字段|哪些数据项|按.+统计/.test(q)
    && /有哪些|什么|哪些|列出|列举|清单|几条|多少条|查询|查看|所有|全部|汇总|涉及|对应|相关|规则[?。]*$/.test(q);
  if (!list && (/非空时|不为空时/.test(q) || !nonempty.test(q) || !/检核|校验|字段|数据项|一表通|四性/.test(q))) return;
  const version = q.match(/(?:一表通v?|版本|v)(\d{1,2}\.\d{1,2})(?![\d.])|(\d{1,2}\.\d{1,2})版/);
  return { q, list, version: version?.[1] || version?.[2] };
}

export function ruleBooks(books, request) {
  const filtered = books.filter(n => !request.q.includes('一表通') ||
    n.data.reporting_directory === 'nfra/one-table' || /一表通/.test(n.title + n.filename));
  const rules = filtered.filter(n => n.data.reporting_tags?.includes('validation') || /校验|检核|四性/.test(n.title + n.filename));
  return rules.length ? rules : filtered;
}

function readRules(s, list) {
  const column = pattern => {
    const key = Object.keys(s.columns).find(k => pattern.test(norm(s.columns[k])));
    return key ? columnIndex(key) : -1;
  };
  const field = column(/^(数据项名称|字段名(?:称)?|数据项名|中文字段名|字段中文名)$/);
  const code = column(/^(?:数据项|字段)(?:编号|编码|代码)$/);
  const table = column(/^(?:校验|检核|数据|报)?表名(?:称)?$/);
  const id = column(/^(?:校验|检核)?规则(?:编号|编码|代码|id)$/);
  const label = column(/^(?:校验|检核|规则)(?:小类|类型|子类)$/);
  const formula = column(/^(?:公式说明(?:\(.*)?|(?:校验|检核)(?:公式|说明|规则|内容|逻辑)|规则(?:说明|描述|内容))$/);
  const kind = column(/^(?:检核|校验|规则)性质$/);
  const major = column(/^(?:校验|检核|规则)大类$/);
  const slots = field < 0 ? [] : [{field,code,table,set:''}];
  if (list) {
    for (const [key,header] of Object.entries(s.columns)) {
      const set = header.match(/^(.+?)\/(?:数据项名称|字段名(?:称)?)$/)?.[1];
      if (!set) continue;
      const sibling = pattern => {
        const k = Object.keys(s.columns).find(k => s.columns[k].startsWith(set+'/') && pattern.test(s.columns[k].slice(set.length+1)));
        return k ? columnIndex(k) : -1;
      };
      slots.push({set,field:columnIndex(key),code:sibling(/^(数据项|字段)(编码|编号|代码)$/),table:sibling(/^(校验|检核|数据)?表名(称)?$/)});
    }
  }
  if ((field < 0 && (!list || id < 0)) || (label < 0 && formula < 0 && (!list || id < 0))) return;
  const versions = new Set(versionOf([s.node.title, s.node.filename, s.node.data.version, s.name].join('|')));
  return { s, versions, rows:s.rows.map(([line,r]) => ({
    refs:list ? slots.map(slot => ({ set:slot.set,field:r[slot.field] || '',table:r[slot.table] || '',code:r[slot.code] || '' })) : undefined,
    major:r[major] || '', line, field:r[field] || '', code:r[code] || '', table:r[table] || '', id:r[id] || '',
    formula:r[formula] || '', label:r[label] || '', kind:r[kind] || '',
  })) };
}

function classify(row) {
  const text = norm(row.formula).replace(/[。.;；]+$/, '');
  const tag = norm(row.label);
  // A precondition for a format check does not imply a mandatory field.
  if (/非空时|非空则|非空的情况下|不为空时|不为空则|允许为空|可为空|无需必填|非必填|不做非空/.test(text)) return;
  const tagged = /^(?:不为空|非空|必填|不能为空|不得为空|不可为空)(?:校验|检核|检查)?$/.test(tag);
  const direct = /(?:非空|不为空|必须有值|不能为空|不得为空|不可为空|必填)$/.test(text);
  if (!tagged && !direct) return;
  if (/条件|如果|当.+时|若|则|除外|否则|仅在|至少一个|不能同时|有值时/.test(text+tag)) return '条件性，需核对';
  if (!tagged && ![row.field,row.code].some(value => value && text.startsWith(norm(value))) &&
      !text.includes('.'+norm(row.field)) && !/^(非空|不为空|不能为空|必填)$/.test(text)) return;
  return '非空';
}

// A rule can use the same field in several sets. Count the rule once and
// keep all matched table/code pairs, with formula-only references separate.
function listFieldRules(lists, { q, version }) {
  const refs = lists.flatMap(l => l.rows.flatMap(r => r.refs));
  const longest = values => values.filter(v => v && norm(v).length >= 2 && q.includes(norm(v)))
    .reduce((best, v) => norm(v).length > norm(best).length ? v : best, '');
  const code = longest(refs.map(r => r.code));
  const field = longest(refs.map(r => r.field));
  if (!code && /[a-z]\d{6}(?!\d)/.test(q)) return fail('未找到指定的数据项编码，请核对版本或编码。');
  if (!field && !code) return fail('未能确定字段，请使用完整字段名或数据项编码，并核对报送体系和版本。');
  const table = longest(refs.map(r => r.table).filter(t => !norm(field).includes(norm(t))));
  if (!table && /[\u4e00-\u9fff]表(?:中|的|里)/.test(q.replace(/一表通/g,''))) return fail('未匹配到指定表名，请核对完整表名后重试。');
  const matches = ref => (code ? norm(ref.code) === norm(code) : norm(ref.field) === norm(field))
    && (!table || norm(ref.table) === norm(table));
  const target = [table, code || field].filter(Boolean).join(' · ');
  const requestedSheet = ['四性','一致性'].find(name => q.includes(name));
  const sources = [], tables = [], summaries = [];
  const labels = ['直接校验','集合参与','仅公式引用'];
  const counts = [0,0,0];
  for (const {s, rows, versions} of lists) {
    if (requestedSheet && !s.name.includes(requestedSheet)) continue;
    const groups = labels.map(() => new Map());
    for (const row of rows) {
      const matched = row.refs.filter(matches);
      let group;
      if (matched.length) group = matched.some(r => !r.set) ? 0 : 1;
      else {
        // Require an exact bracketed field, not a substring such as 原借据ID.
        const formula = row.formula.normalize('NFKC').toLowerCase().replace(/\s+/g,'');
        const refsInFormula = [...formula.matchAll(/(?:【([^】]+)】(?:的|\.)?)?【([^】]+)】/g)];
        const quoted = !table && [...formula.matchAll(/[“"]([^”"]+)[”"]/g)]
          .some(([,text]) => text.split(/[、,]/).some(v => norm(v) === norm(field)));
        const refers = !code && (quoted || refsInFormula.some(([,t,f]) => norm(f) === norm(field) &&
          (!table || norm(t).replace(/^\d+(?:\.\d+)*/,'') === norm(table))));
        if (!refers) continue;
        group = 2;
      }
      const key = row.id || '#' + row.line;
      if (groups.some(g => g.has(key))) continue;
      const names = matched.map(r => [r.set,r.table,r.code].filter(Boolean).join(' · ')).join('、');
      groups[group].set(key,[row.line,row.id,names || '见公式',row.major,row.label,row.kind,
        row.formula.length > 600 ? row.formula.slice(0,600)+'…' : row.formula]);
    }
    if (!groups.some(g => g.size)) continue;
    const id = 'S'+(sources.length+1);
    const label = versions.size === 1 ? [...versions][0]+' 版' : '版本未确认';
    const wikiUrl = '/regwiki/viewer?id='+encodeURIComponent(s.node.id)+'&sheet='+s.index;
    const breakdown = [];
    for (const [i,group] of groups.entries()) {
      if (!group.size) continue;
      counts[i] += group.size;
      const items = [...group.values()];
      const stats = new Map();
      for (const item of items) {
        const type = item[4] || item[3] || '未分类';
        stats.set(type, (stats.get(type) || 0)+1);
      }
      breakdown.push(labels[i]+' '+group.size+' 条');
      if (i !== 2) summaries.push(`[${id}] ${s.name}（${labels[i]}）包括`+
        [...stats].map(([type,n]) => type+' '+n+' 条').join('、')+'。');
      tables.push({title:`[${id}] ${s.name} · ${labels[i]} · ${group.size} 条${items.length>150?'（显示前 150 条）':''}`,
        headers:['行号','规则编码','集合 / 表名 / 字段编码','校验大类','校验小类','性质','公式说明'],
        rows:items.slice(0,150),sheetUrl:wikiUrl,category:i});
    }
    const first = groups.find(g => g.size).values().next().value[0];
    sources.push({id,documentId:s.node.id,title:s.node.title,kind:s.node.kind,regulator:qaAgency(s.node),
      collection:qaCollection(s.node),origin:'analysis',attachment:s.name,
      excerpt:`《${s.name}》· ${label}。按工作表内规则编码去重，${breakdown.join('，')}。`,
      wikiUrl:wikiUrl+'&row='+first});
  }
  if (!sources.length) return fail('没有查到符合当前表名、字段及版本的规则。请核对查询范围。');
  const unverified = version && !lists.some(l => l.versions.has(version));
  const text = (unverified ? `无法确认 ${version} 版，以下来自未标版本的文件。` : '')
    + `“${target}”在字段列中命中 ${counts[0]+counts[1]} 条规则。` + summaries.join('')
    + (counts[2] ? `另有 ${counts[2]} 条仅在公式中引用该字段，单独列出。` : '');
  return {status:'answered',ranking:'analysis',insufficient:Boolean(unverified),sources,
    claims:[{text,citations:sources.map(s=>({id:s.id,quote:s.excerpt}))}],
    analysis:{planner:'local',tool:'field_rules',tables:tables.sort((a,b)=>a.category-b.category)}};
}

export function validationAnswer(sheets, {q,version,list}) {
  let lists = sheets.map(s => readRules(s, list)).filter(Boolean);
  if (!lists.length) return fail('当前范围没有可识别的字段校验表，请确认规则文件已发布并选择对应工作簿。');
  if (version) {
    const exact = lists.filter(l => l.versions.size === 1 && l.versions.has(version));
    lists = exact.length ? exact : lists.filter(l => !l.versions.size);
    if (!lists.length) return fail('未找到可核对的 '+version+' 版规则，其他版本未用于判断。');
  }
  if (list) return listFieldRules(lists, {q,version});
  const all = lists.flatMap(l => l.rows);
  const longest = values => [...new Set(values.filter(v => v && v.length >= 2 && q.includes(norm(v))))]
    .sort((a,b) => norm(b).length - norm(a).length)[0];
  const code = longest(all.map(r=>r.code));
  const field = longest(all.map(r=>r.field));
  if (!code && /[a-z]\d{6}(?!\d)/.test(q)) return fail('未找到指定的数据项编码，请核对版本或编码。');
  if (!field && !code) return fail('在校验规则的数据项名称和编码列中没有匹配到字段，请核对字段全名、编码及资料版本。');
  const table = longest(all.map(r=>r.table).filter(t => t && !norm(field).includes(norm(t))));
  if (!table && /[\u4e00-\u9fff]表(?:中|的|里)/.test(q.replace(/一表通/g,''))) return fail('未匹配到指定表名，请核对完整表名后重试。');
  const sources = [], tables = [];
  const found = new Set(), unmatched = new Set();
  let unconditional = 0, conditional = 0;
  for (const {s,versions,rows} of lists) {
    const matches = rows.filter(r => (code ? norm(r.code)===norm(code) : norm(r.field)===norm(field))
      && (!table || norm(r.table)===norm(table)));
    if (!matches.length) continue;
    const hits = [];
    for (const row of matches) {
      const result = classify(row);
      if (!result) { if (row.table) unmatched.add(row.table); continue; }
      if (row.table) found.add(row.table);
      if (result === '非空') unconditional++; else conditional++;
      hits.push([row.line,row.table,row.field,row.code,row.id,result,row.kind,row.formula.slice(0,400)]);
    }
    const id = 'S'+(sources.length+1);
    const label = versions.size === 1 ? [...versions][0]+' 版' : '版本未确认';
    const excerpt = `《${s.name}》· ${label}。扫描 ${rows.length} 行，匹配字段记录 ${matches.length} 条，非空相关规则 ${hits.length} 条。`;
    const wikiUrl = '/regwiki/viewer?id='+encodeURIComponent(s.node.id)+'&sheet='+s.index;
    sources.push({id,documentId:s.node.id,title:s.node.title,kind:s.node.kind,regulator:qaAgency(s.node),
      collection:qaCollection(s.node),origin:'analysis',attachment:s.name,excerpt,wikiUrl:wikiUrl+'&row='+(hits[0]?.[0] || matches[0].line)});
    if (hits.length) tables.push({title:`[${id}] ${s.name} · ${label} · ${hits.length} 条${hits.length>100?'（显示前 100 条）':''}`,
      headers:['行号','表名','字段','字段编码','规则编码','判断','性质','公式说明'],rows:hits.slice(0,100),sheetUrl:wikiUrl});
  }
  if (!sources.length) return fail('所选表中未找到对应数据项，请核对表名、字段名和版本。');
  const target = [table,code || field].filter(Boolean).join(' · ');
  const unverified = version && !lists.some(l => l.versions.has(version));
  const missing = !unconditional || table ? [] : [...unmatched].filter(t=>!found.has(t));
  const text = (unverified ? `无法确认 ${version} 版。以下仅为未标版本的文件结果。` : '')
    + (unconditional ? `“${target}”有非空校验，找到 ${unconditional} 条直接规则。` : `未检出“${target}”的直接非空规则，不能据此认定允许为空。`)
    + (conditional ? `另有 ${conditional} 条条件性规则，须核对适用条件。` : '')
    + (missing.length ? `同名字段在${missing.slice(0,8).join('、')}${missing.length>8?'等表':''}中未检出直接或条件性非空规则。` : '');
  return {status:'answered',ranking:'analysis',insufficient:Boolean(unverified),sources,
    claims:[{text,citations:sources.map(s=>({id:s.id,quote:s.excerpt}))}],
    analysis:{planner:'local',tool:'validation',tables}};
}
