import assert from 'node:assert/strict';
import {test} from 'node:test';
import {once} from 'node:events';
import {createApp} from '../server/app.mjs';
test('SAFE API serves independent seed and database table',async()=>{
 for(const pool of [null,{query:async sql=>{assert.match(sql,/FROM safe_penalties/);return {rows:[]}}}]){
  const server=createApp(pool).listen(0,'127.0.0.1');await once(server,'listening');
  try{const response=await fetch(`http://127.0.0.1:${server.address().port}/api/penalties?regulator=safe`);assert.equal(response.status,200);const data=await response.json();if(!pool){assert(data.count>0);assert(data.rows.every(r=>!r['处罚书url'] || new URL(r['处罚书url']).hostname==='www.safe.gov.cn'));assert.equal(data.rows.find(r=>r['文号']==='万汇罚〔2026〕1号')['处罚金额'],'429300.00')}}finally{await new Promise(resolve=>server.close(resolve))}
 }
});

test('SAFE coverage distinguishes verified entries from full historical completeness',async()=>{
 const server=createApp(null).listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const response=await fetch(`http://127.0.0.1:${server.address().port}/api/safe/coverage`);assert.equal(response.status,200);const data=await response.json();
  assert.equal(data.expectedBranches,36);assert.equal(data.historicalCompleteness,'unverified');assert(data.verifiedBranches<=36);assert(data.pending>=0);assert.equal(data.start,'2024-01-01');
 }finally{await new Promise(resolve=>server.close(resolve))}
});
