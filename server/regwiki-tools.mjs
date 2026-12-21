import { qaAgency, qaCollection } from '../reporting-directories.mjs';

const col = { type: 'string', description: 'Excel 列字母，例如 C' };
const sheet = { type: 'string', description: '目录中的工作表 ID，例如 T1' };
const filters = { type: 'array', description: '最多 5 个条件，取交集。values 内多个值取并集。', items: {
  type: 'object', additionalProperties: false, required: ['column', 'op', 'values'],
  properties: { column: col, op: { type: 'string', enum: ['equals', 'contains', 'excludes', 'gt', 'gte', 'lt', 'lte'] },
    values: { type: 'array', items: { type: 'string' } } },
} };
const primary = { sheet, filters };
const aggregate = { sum: { ...col, description: '对纯十进制列精确求和，不能与 distinct 同时使用' }, distinct: { ...col, description: '按此列非空值去重计数。省略时统计数据行' },
  group: { ...col, description: '按此列分组' }, show: { type: 'array', items: col, description: '抽样展示的列，最多 5 列' } };
const relation = { key: col, other: sheet, otherKey: col, otherFilters: filters };
function tool(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', additionalProperties: false, properties, required } } };
}
const joinKeys = ['sheet', 'key', 'other', 'otherKey'];
export const tools = [
  tool('analyze_sheet', '全表筛选、统计、分组或列出命中行。', { ...primary, ...aggregate }, ['sheet']),
  tool('match_keys', '筛选主表中关联键存在于另一张表的记录，再按主表列统计。missing=true 则只统计未关联记录。', {
    ...primary, ...relation, ...aggregate, missing: { type: 'boolean' },
  }, joinKeys),
  tool('compare_keys', '比较两表非空键的交集和双向差集。', { ...primary, ...relation }, joinKeys),
  tool('search_evidence', '需要制度解读、缺少必要列或问题无法用上述工具准确回答时转原文检索。', {}, []),
];

function check(condition) {
  if (!condition) throw new Error('invalid_analysis_plan');
}
function validate(value, schema) {
  if (schema.type === 'object') {
    check(value && typeof value === 'object' && !Array.isArray(value));
    check(schema.required.every(key => Object.hasOwn(value, key)));
    for (const [key, child] of Object.entries(value)) {
      check(Object.hasOwn(schema.properties, key));
      validate(child, schema.properties[key]);
    }
  } else if (schema.type === 'array') {
    check(Array.isArray(value) && value.length <= 5);
    for (const child of value) validate(child, schema.items);
  } else {
    check(typeof value === schema.type && (!schema.enum || schema.enum.includes(value)));
    if (schema.type === 'string') check(value.trim() && value.length <= 100);
  }
}

const norm = value => value.normalize('NFKC').trim().toLowerCase();
const short = value => value.length > 100 ? value.slice(0, 99) + '…' : value;
// Fixed point for amounts, with no rounding or implicit conversions of text to zero.
function decimal(value) {
  check(/^[+-]?\d{1,40}(?:\.\d{1,16})?$/.test(value));
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(16, '0'));
}
function display(amount) {
  const digits = (amount < 0n ? -amount : amount).toString().padStart(17, '0');
  return (amount < 0n ? '-' : '') + digits.slice(0, -16) + ('.' + digits.slice(-16)).replace(/0+$/, '').replace(/\.$/, '');
}
export function columnIndex(key) {
  return [...key].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
}
function scan(sheets, id, conditions = []) {
  const s = sheets.find(item => item.id === id);
  check(s);
  const used = new Set();
  function column(key) {
    check(Object.hasOwn(s.columns, key) && /^[A-Z]{1,2}$/.test(key));
    used.add(key);
    const i = columnIndex(key);
    return ([, values]) => values[i] || '';
  }
  const label = key => key + '·' + short(s.columns[key]);
  const notes = [];
  const tests = conditions.map(({ column: key, op, values }) => {
    const get = column(key);
    check(values.length);
    if (['gt', 'gte', 'lt', 'lte'].includes(op)) {
      check(values.length === 1);
      const limit = decimal(values[0]);
      notes.push(label(key) + ({ gt: ' > ', gte: ' ≥ ', lt: ' < ', lte: ' ≤ ' })[op] + values[0]);
      return row => {
        if (!get(row)) return false;
        const number = decimal(get(row));
        return { gt: number > limit, gte: number >= limit, lt: number < limit, lte: number <= limit }[op];
      };
    }
    const terms = values.map(norm);
    notes.push(label(key) + ({ equals: '等于', contains: '包含', excludes: '不包含' })[op] + '「' + values.join('、') + '」');
    return row => {
      const value = norm(get(row));
      const found = terms.some(term => op === 'equals' ? value === term : value.includes(term));
      return op === 'excludes' ? !found : found;
    };
  });
  const rows = s.rows.filter(row => tests.every(test => test(row)));
  function source(index, matched = rows) {
    const { node } = s;
    const cached = s.cached.filter(key => used.has(key));
    const excerpt = [`《${s.name}》第 ${s.header} 行表头，全表扫描 ${s.rows.length} 行，筛选后 ${rows.length} 行`,
      ...notes, cached.length ? `${cached.join('、')} 列使用文件保存的公式缓存，未重新计算` : '',
      matched.length ? '命中行示例 ' + matched.slice(0, 6).map(row => row[0]).join('、') : ''].filter(Boolean).join('。');
    return { id: 'S' + (index + 1), documentId: node.id, title: node.title, kind: node.kind, origin: 'analysis',
      regulator: qaAgency(node), collection: qaCollection(node), excerpt, attachment: s.name,
      wikiUrl: '/regwiki/viewer?id=' + encodeURIComponent(node.id) + '&sheet=' + s.index };
  }
  return { rows, source, notes, label, column, name: s.name };
}

export function executePlan(sheets, name, args, planner = 'local') {
  const spec = tools.find(t => t.function.name === name)?.function;
  check(spec);
  validate(args, spec.parameters);
  if (name === 'search_evidence') return null;
  const a = scan(sheets, args.sheet, args.filters);
  const scans = [a];
  let rows = a.rows;
  const tables = [];
  let text;
  if (name !== 'analyze_sheet') {
    check(args.sheet !== args.other);
    const b = scan(sheets, args.other, args.otherFilters);
    scans.push(b);
    const left = a.column(args.key), right = b.column(args.otherKey);
    const keys = (data, read) => new Map(data.filter(row => read(row)).map(row => [norm(read(row)), read(row)]));
    const rhs = keys(b.rows, right);
    a.notes.push('关联键 ' + a.label(args.key) + '，忽略空键、首尾空格及英文大小写');
    b.notes.push('关联键 ' + b.label(args.otherKey) + '，非空去重后 ' + rhs.size + ' 项');
    if (name === 'compare_keys') {
      const lhs = keys(rows, left);
      const groups = [['两表共有', [...lhs.keys()].filter(k => rhs.has(k)).map(k => lhs.get(k))], ['仅 S1', [...lhs.keys()].filter(k => !rhs.has(k)).map(k => lhs.get(k))],
        ['仅 S2', [...rhs.keys()].filter(k => !lhs.has(k)).map(k => rhs.get(k))]];
      text = groups.map(([title, items]) => title + ' ' + items.length + ' 项').join('，') + '。';
      tables.push({ title: '按关联键去重比较', headers: ['范围', '数量', '键值示例（最多 10 项）'],
        rows: groups.map(([title, items]) => [title, items.length, items.slice(0, 10).map(short).join('、')]) });
    } else {
      rows = rows.filter(row => {
        const key = norm(left(row));
        return key && rhs.has(key) !== Boolean(args.missing);
      });
      a.notes.push((args.missing ? '未匹配' : '匹配') + ' S2 的主表记录 ' + rows.length + ' 行，右表重复键不重复计数');
    }
  }
  if (!text) {
    check(!(args.distinct && args.sum));
    const get = args.distinct && a.column(args.distinct);
    const sum = args.sum && a.column(args.sum);
    const measure = data => sum ? data.reduce((total, row) => total + decimal(sum(row)), 0n)
      : get ? new Set(data.map(get).filter(Boolean)).size : data.length;
    const unit = get ? '项' : '行';
    const metric = sum ? a.label(args.sum) + ' 合计' : get ? a.label(args.distinct) + ' 非空去重' : '记录数';
    a.notes.push(metric);
    text = `《${a.name}》${name === 'match_keys' ? (args.missing ? '未关联' : '已关联') : '符合条件'}的记录共 ${rows.length} 行。`
      + (get ? `按“${a.label(args.distinct)}”去重后共 ${measure(rows)} 项，排除 ${rows.filter(r => !get(r)).length} 行空值。` : '');
    if (sum && rows.length) text += metric + '为 ' + display(measure(rows)) + '。';
    if (args.group) {
      const read = a.column(args.group);
      const groups = new Map();
      for (const row of rows) {
        const key = read(row);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
      }
      const counts = [...groups].map(([key, data]) => [short(key) || '（空值）', measure(data)]).sort((x,y) => Number(y[1]-x[1]));
      tables.push({ title: '分组统计 · 共 ' + counts.length + ' 组' + (counts.length > 150 ? '，显示前 150 组' : ''),
        headers: [a.label(args.group), sum ? metric : metric + '（' + unit + '）'], rows: counts.slice(0, 150).map(([key, n]) => [key, sum ? display(n) : n]) });
      a.notes.push('分组列 ' + a.label(args.group));
    }
    const show = args.show || [];
    if (show.length && rows.length) {
      const readers = show.map(a.column);
      tables.push({ title: '命中记录 · 显示前 ' + Math.min(30, rows.length) + ' 行', headers: ['行号', ...show.map(a.label)],
        rows: rows.slice(0, 30).map(row => [row[0], ...readers.map(read => short(read(row)))]) });
    }
  }
  const sources = scans.map((scan, i) => scan.source(i, i === 0 ? rows : undefined));
  return { ranking: 'analysis', status: 'answered', analysis: { planner, tool: name, tables },
    sources, claims: [{ text, citations: sources.map(s => ({ id: s.id, quote: s.excerpt })) }] };
}
