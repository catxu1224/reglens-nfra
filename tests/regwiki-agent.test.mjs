import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executePlan } from '../server/regwiki-tools.mjs';
import { createSheetAgent } from '../server/regwiki-agent.mjs';

const node = { id: 'n', title: '测试工作簿', kind: 'report', import_id: 'i', filename: '测试.xlsx', data: { reporting_directory: 'nfra/one-table' } };
const a = { node, name: '字段', index: 0, id: 'T1', header: 1, columns: { A: '编号', B: '类型', C: '金额' },
  rows: [[2,['A','机构','0.10']], [3,['B','客户','0.20']], [4,['A','机构','-0.15']], [5,['','未知','1']]], cached: ['C'] };
const b = { ...a, name: '规则', id: 'T2', index: 1, rows: [[2,['a']], [3,['A']], [4,['D']]] };
const run = (name, args) => executePlan([a,b], name, { sheet: 'T1', ...args });
const pair = { key: 'A', other: 'T2', otherKey: 'A' };

test('full scans group, deduplicate, filter and add exact signed decimal amounts', () => {
  const grouped = run('analyze_sheet', { distinct:'A', group:'B' });
  assert.match(grouped.claims[0].text, /共 2 项，排除 1 行/);
  assert.deepEqual(grouped.analysis.tables[0].rows, [['机构',1],['客户',1],['未知',0]]);
  const totals = run('analyze_sheet', { sum:'C', group:'B', filters:[{column:'C', op:'lt', values:['1']}] });
  assert.match(totals.claims[0].text, /0\.15。/);
  assert.match(totals.sources[0].excerpt, /公式缓存/);
  assert.deepEqual(totals.analysis.tables[0].rows, [['客户','0.2'],['机构','-0.05']]);
  assert.throws(() => run('analyze_sheet', { sum:'B' }));
});
test('key matching excludes blanks, preserves left cardinality and shows actual unmatched IDs', () => {
  const joined = run('match_keys', { ...pair, distinct:'A' });
  assert.match(joined.claims[0].text, /2 行.*1 项/);
  assert.match(joined.sources[1].wikiUrl, /sheet=1/);
  assert.match(run('match_keys', { ...pair, missing:true }).claims[0].text, /1 行/);
  assert.deepEqual(run('compare_keys', pair).analysis.tables[0].rows, [['两表共有',1,'A'],['仅 S1',1,'B'],['仅 S2',1,'D']]);
});
test('invalid plans never access arbitrary data or execute extra commands', () => {
  for (const args of [{ sheet:'T9' }, { distinct:'Z' }, { sum:'C', distinct:'A' }, { sql:'anything' },
    { filters:[{ column:'A', op:'regex', values:['.*'] }] }, { show:['constructor'] }]) {
    assert.throws(() => run('analyze_sheet', args));
  }
  assert.throws(() => run('execute_code', {}));
  assert.equal(executePlan([], 'search_evidence', {}), null);
});
test('tool calling receives schema only, validates and retries. Retrieval-only and offline material bypass tools', async () => {
  let calls = 0, reads = 0;
  const pool = { async query(sql) {
    assert.match(sql, /publication_status='published'/);
    return { rows: ++reads === 1 ? [{source:Buffer.from('test')}] : [] };
  }};
  const post = async (url, key, body) => {
    assert.match(url, /deepseek/);
    assert.ok(body.tools.some(t => t.function.name === 'analyze_sheet'));
    assert.ok(!JSON.stringify(body).includes('机构私有记录'));
    const args = { sheet: ++calls === 1 ? 'invalid' : 'T1', group:'B', distinct:'A' };
    return { choices:[{ message:{ tool_calls:[{ function:{name:'analyze_sheet', arguments:JSON.stringify(args)} }] } }] };
  };
  const analyze = createSheetAgent(pool, post, async () => ({ sheets:[{...a, rows:[[2,['x','机构私有记录','0.10']]]}] }));
  const input = { analysisMode:'sheet', question:'按类型统计编号', documentIds:['n'], apiKey:'test-only', provider:'deepseek' };
  assert.equal(await analyze([node], { ...input, retrievalOnly:true }), undefined);
  assert.equal((await analyze([], input)).status, 'insufficient');
  const answer = await analyze([node],input);
  assert.equal(answer.analysis.planner,'model');
  assert.equal(answer.analysis.tables[0].rows[0][0],'机构私有记录');
  assert.equal((await analyze([node], input)).status,'insufficient');
  assert.equal(calls,2);
});

test('model can look up a label then compute from the full sheet without receiving other cells', async () => {
  const pool = { query: async () => ({ rows:[{source:Buffer.from('test')}] }) };
  let calls = 0;
  const post = async (url, key, body) => {
    assert.ok(!JSON.stringify(body).includes('不应传输'));
    const first = ++calls === 1;
    if (!first) {
      assert.equal(body.messages.at(-1).role, 'tool');
      assert.equal(body.messages.at(-1).tool_call_id, 'lookup');
      assert.deepEqual(JSON.parse(body.messages.at(-1).content).examples, ['贷款合同信息']);
    }
    const args = first ? { sheet:'T1', column:'B', keyword:'贷款' }
      : { sheet:'T1', filters:[{ column:'B', op:'equals', values:['贷款合同信息'] }], distinct:'A' };
    return { choices:[{message:{tool_calls:[{id:'lookup',type:'function',function:{
      name:first ? 'lookup_labels' : 'analyze_sheet', arguments:JSON.stringify(args),
    }}]}}] };
  };
  const sheet = {...a,columns:{A:'编码',B:'表名'},rows:[[2,['1','贷款合同信息']],[3,['2','不应传输']]]};
  const analyze = createSheetAgent(pool,post,async () => ({sheets:[sheet]}));
  const answer = await analyze([node],{analysisMode:'auto',documentIds:['n'],provider:'qwen',region:'beijing',apiKey:'fake-key',question:'贷款合同的字段数量'});
  assert.equal(calls,2);
  assert.match(answer.claims[0].text,/共 1 项/);
});
