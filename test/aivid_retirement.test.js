'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {AividQueue}=require('../src/aivid_queue');
test('retired AIVID refunds only unsent jobs even without a saved connection',async()=>{
  const refunds=[];
  const q=new AividQueue({retired:true,getConfig:async()=>({mode:'rdp',enabled:true,rdpDevice:{}}),refund:async(...args)=>refunds.push(args),clientFactory:()=>assert.fail('no connection')});
  await q.runOnce({query:async sql=>{
    assert.match(sql,/status='queued'/);assert.match(sql,/provider_operation IS NULL/);assert.match(sql,/NULLIF\(provider_job_id,''\) IS NULL/);
    return [[{id:'unsent'}]];
  }});
  assert.equal(q.sourceReady,false);assert.equal(refunds.length,1);
  const when=refunds[0][4].when;
  assert.equal(when({provider:'aivid',status:'queued'}),true);
  for(const job of [{provider:'eveapis',status:'queued'},{provider:'aivid',status:'submitted'},{provider:'aivid',status:'queued',provider_operation:'{}'},{provider:'aivid',status:'queued',provider_job_id:'task'},{provider:'aivid',status:'queued',refunded_at:'2026-12-12'}])assert.equal(when(job),false);
});
