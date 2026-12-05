'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {omniBiuPerformance}=require('../src/omnibiu_performance');
test('OmniBiu reports actual 24-hour terminal accepted jobs and successful latency',async()=>{
 const id='newmodel_sd25_relay';
 const db={query:async(sql,args)=>{
  assert.match(sql,/submitted_at>=UTC_TIMESTAMP\(\)-INTERVAL 1 DAY/);
  assert.match(sql,/provider_job_id IS NOT NULL/);
  assert.match(sql,/status IN \('completed','failed','submit_error'\)/);
  assert.match(sql,/CASE WHEN status='completed'/);
  assert.deepEqual(args,['omnibiu',[id]]);
  return [[{model:id,samples:'20',successes:'19',averageLatencyMs:'180000'},{model:'newmodel_magi2',samples:1,successes:1,averageLatencyMs:1}]];
 }};
 const output=await omniBiuPerformance(db,{visibleIds:[id,'unexpected']});
 assert.deepEqual(output.models,{[id]:{successRate:95,averageLatencyMs:180000,samples:20,source:'local'}});
});
test('OmniBiu no history is not zero percent; all failures have no successful latency',async()=>{
 const id='newmodel_sd25_stable';
 const empty=await omniBiuPerformance({query:async()=>[[]]});
 assert.deepEqual(empty.models,{});
 const result=await omniBiuPerformance({query:async()=>[[{model:id,samples:4,successes:0,averageLatencyMs:null}]]});
 assert.deepEqual(result.models[id],{successRate:0,averageLatencyMs:null,samples:4,source:'local'});
});
test('OmniBiu visibility is fail-closed, and empty allowlist does not query history',async()=>{
 const result=await omniBiuPerformance({query:async()=>assert.fail('No hidden model lookup')},{visibleIds:[]});
 assert.deepEqual(result.models,{});
});
