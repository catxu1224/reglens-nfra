import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPenalty, analyzePenalties } from '../server/reglens-agent.mjs';
const plan = (question,opts={})=>planPenalty({question,regulator:'nfra',...opts},null,undefined,'2026-01-03');
test('penalty agent handles closed periods and common ranking questions without a provider',async()=>{
  for(const [q,start,end] of [
    ['2025年上半年','2025-01-01','2025-06-30'],['2025年1-3月','2025-01-01','2025-03-31'],
    ['2024年2月','2024-02-01','2024-02-29'],['上个月','2025-12-01','2025-12-31'],
    ['近30天','2025-12-05','2026-01-03'],['2025年第四季度','2025-10-01','2025-12-31'],
    ['2024-12-15至2025-01-15','2024-12-15','2025-01-15']]){
    const p=await plan(q+'有多少条处罚，按处罚原由排序最高的是哪个？');
    assert.deepEqual([p.start,p.end,p.group],[start,end,'cause']);
  }
  assert.equal((await plan('2025年有多少条处罚？处罚原由排名前五')).limit,5);
  assert.equal((await plan('2025年第一季度哪些地区处罚最多？')).group,'region');
  assert.equal((await plan('上海市2025年处罚数量')).region,'上海');
  assert.equal((await plan('按风险点统计处罚数量')).group,'risk');
  for(const q of ['2025年2月29日处罚','2025年4月至1月处罚','哪家银行处罚金额最高','人民银行处罚排名','2024年和2025年各有多少条处罚']) await assert.rejects(plan(q));
});
test('ranking counts distinct labels per record, ties and missing causes; merged ticket counts use existing grouping',async()=>{
  const data = ['甲、乙、甲','甲；乙','其他',null,'丙','无日期'].map((cause,i)=>({
    source_key:String(i),'发布时间':['2025-02-01','2025-02-01','2025-02-28','2025-02-28','2025-03-01',null][i],
    '处罚案由':cause,'处罚金额':i<2?'2万元':'','被处罚单位（公司）':'示例银行',
  }));
  const p=await plan('2025年2月处罚数量');
  const r=analyzePenalties(data,p);
  assert.deepEqual([r.count,r.unclassified,r.topTies],[4,2,2]);
  assert.deepEqual(r.ranking.map(x=>[x.rank,x.count]),[[1,2],[1,2]]);
  const tickets=analyzePenalties(data,{...p,unit:'ticket'});
  assert.deepEqual([tickets.count,tickets.ranking[0].count],[3,1]);
  assert.equal(analyzePenalties([] ,p).ranking.length,0);
});
test('provider proposes only bounded operations, cannot change regulator, dates or run SQL',async()=>{
  const ask=args=>planPenalty({regulator:'safe',question:'2025年示例公司处罚条数'},
    {provider:'deepseek',model:'fake',apiKey:'testing'},async(url,options)=>{
      const body=JSON.parse(options.body);
      assert.equal(body.tools[0].function.name,'rank_penalties');
      assert.ok(!options.body.includes('testing'));
      return Response.json({choices:[{message:{tool_calls:[{function:{name:'rank_penalties',arguments:JSON.stringify(args)}}]}}]});
    });
  const p=await ask({group:'cause',company:'示例公司',start:'2024-01-01'});
  assert.deepEqual([p.start,p.company,p.planner],['2025-01-01','示例公司','model']);
  for(const extra of [{sql:'SELECT 1'},{regulator:'pboc'},{limit:100},{group:'invalid'}]) await assert.rejects(ask({group:'cause',...extra}));
});
