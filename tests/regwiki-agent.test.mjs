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

test('automatic rule lookup scans beyond the text preview, respects version and distinguishes format checks', async () => {
  const pool = { query:async () => ({rows:[{source:Buffer.from('test')}]}) };
  const sheet = {name:'四性', index:0, header:3, columns:{A:'校验规则编码',B:'校验表名',C:'数据项编码',D:'数据项名称',E:'校验小类',F:'公式说明',G:'校验性质'},
    rows:[
      [2772,['JYH01-1','贷款借据','H010001','借据ID','不为空','【贷款借据】.【借据ID】非空','强制性校验']],
      [2773,['JYH01-2','贷款借据','H010001','借据ID','格式控制','借据ID非空时长度不超过60位','强制性校验']],
      [3100,['JYF13-105','票据协议','F130052','借据ID','格式控制','借据ID非空时长度不超过64位','强制性校验']],
      [3101,['JYF14-1','其他表','F140001','原借据ID','非空','原借据ID必填','强制性校验']],
      [3102,['JYF15-1','其他表','F150001','客户ID','不为空','当发生贷款时客户ID不得为空','提示性校验']],
    ]};
  const agent=createSheetAgent(pool,()=>assert.fail('unexpected model request'),async()=>({sheets:[sheet]}));
  const book = version => ({...node,id:'n'+version,import_id:'i'+version,title:'一表通'+version+'检核规则'});
  const ask=(question,books=[book('2.0'),book('2.1')],opts={})=>agent(books,{question,documentIds:[],analysisMode:'auto',...opts});
  const answer=await ask('查询下一表通2.0借据id字段是否有非空校验？');
  assert.equal(answer.sources.length,1);
  assert.equal(answer.sources[0].documentId,'n2.0');
  assert.match(answer.sources[0].wikiUrl,/sheet=0&row=2772/);
  assert.equal(answer.analysis.tables[0].rows.length,1);
  assert.equal(answer.analysis.tables[0].rows[0][4],'JYH01-1');
  assert.match((await ask('一表通2.0票据协议借据ID是否必填')).claims[0].text,/未检出/);
  assert.match((await ask('一表通2.0客户ID是否必填')).claims[0].text,/条件性/);
  assert.equal((await ask('一表通2.0借据ID是否非空',[book('2.1')])).status,'insufficient');
  assert.equal((await ask('一表通2.0借据ID是否非空',[book('')])).insufficient,true);
  assert.equal((await ask('一表通H010001是否非空',[book('')])).analysis.tables[0].rows.length,1);
  assert.equal(await ask('一表通借据ID是否必填',undefined,{retrievalOnly:true}),undefined);
  assert.equal(await ask('一表通借据ID是否必填',undefined,{analysisMode:'text'}),undefined);
});

test('field rule enumeration returns direct, multi-set and formula-only evidence without model generation', async () => {
  const pool = { query:async () => ({rows:[{source:Buffer.from('test')}]}) };
  const sheets = [
    {name:'四性',index:0,columns:{A:'校验规则编码',B:'校验表名',C:'数据项编码',D:'数据项名称',E:'校验小类',F:'公式说明'},rows:[
      [2772,['J1','贷款借据','H010001','借据ID','不为空','借据ID非空']],
      [2773,['J2','贷款借据','H010001','借据ID','格式控制','借据ID非空时长度不超过60位']],
      [2774,['J3','贷款借据','H010002','原借据ID','唯一性','【贷款借据】.【原借据ID】唯一']]]},
    {name:'一致性',index:1,columns:{A:'校验规则编码',B:'A集合/校验表名',C:'A集合/数据项编码',D:'A集合/数据项名称',
      E:'B集合/校验表名',F:'B集合/数据项编码',G:'B集合/数据项名称',H:'校验小类',I:'公式说明'},rows:[
      [153,['R1','共同债务人','C060007','借据ID','贷款借据','H010001','借据ID','相同数据一致性','【共同债务人】.【借据ID】应存在于【贷款借据】.【借据ID】']],
      [154,['R2','共同债务人','C060006','借款人ID','贷款借据','H010001','借据ID','关联数据一致性','校验公式']]]},
    {name:'记录',index:2,columns:{A:'校验规则编码',B:'校验小类',C:'公式说明（示例）'},rows:[
      [11,['X1','跨系统','按照【8.1贷款借据】.【借据ID】关联']],
      [12,['X2','跨系统','按照【8.1贷款借据】.【原借据ID】关联']],
      [13,['X3','跨期','同一“协议ID、机构ID、借据ID”下']]]},
  ];
  const agent=createSheetAgent(pool,()=>assert.fail('unexpected external model'),async()=>({sheets}));
  const ask=question=>agent([{...node,title:'一表通2.0检核规则'}],{question,analysisMode:'auto',documentIds:[],apiKey:'fake-key'});
  const result=await ask('针对借据id字段有哪些校验规则');
  assert.equal(result.status,'answered');
  assert.match(result.claims[0].text,/命中 4 条规则/);
  assert.deepEqual(result.analysis.tables.map(t=>t.rows.map(row=>row[1])),[['J1','J2'],['R1','R2'],['X1','X3']]);
  assert.match(result.analysis.tables[1].rows[0][2],/C060007.*H010001/);
  assert.match(result.sources[2].wikiUrl,/sheet=2&row=11/);
  assert.deepEqual((await ask('贷款借据表借据ID有哪些检核规则')).analysis.tables.map(t=>t.rows.length),[2,2,1]);
  assert.deepEqual((await ask('C060007有哪些校验规则')).analysis.tables[0].rows.map(r=>r[1]),['R1']);
  assert.equal((await ask('一表通2.1借据ID有哪些校验规则')).status,'insufficient');
  assert.equal((await ask('借据ID是否有非空校验')).analysis.tables[0].rows.length,1);
});
