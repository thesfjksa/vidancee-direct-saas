'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {smoke}=require('../src/omnibiu_smoke');
test('admin paid smoke uses one exact capped original request, validates result, and never double charges',async()=>{
 let record='',submits=0,cleanups=0,unlocked=0;
 const db={getConnection:async()=>({query:async sql=>sql.includes('GET_LOCK')?[[{acquired:1}]]:[[]],release:()=>unlocked++})};
 const cap={model:'sd20-fast-900',available:true,billing_unit:'video',points_per_yuan:100,sale_points:147,resolutions:['720p'],min_duration:4,max_duration:15,aspect_ratios:['16:9'],modes:['text_to_video'],max_materials:9};
 const client={capabilities:async()=>cap,submit:async(id,payload,key)=>{submits++;assert.equal(payload.max_points,147);assert.equal(JSON.parse(record).key,key);return {id:'remote'};},task:async()=>({id:'remote',status:'succeeded'}),result:async()=>new Response('test')};
 const deps={read:async()=>record,write:async(k,v)=>{record=v;},settings:async()=>({omnibiuApiKey:'secret',allowProviderCharges:true}),client:()=>client,stage:async()=>({size:123,cleanup:async()=>cleanups++})};
 await assert.rejects(smoke(db,'start','sd20-fast-900',{},deps),/Confirm/);
 const first=await smoke(db,'start','sd20-fast-900',{confirmPaid:true},deps);assert.equal(first.taskId,'remote');assert.equal(first.status,'accepted');assert.ok(!JSON.stringify(first).includes('secret'));
 await smoke(db,'start','sd20-fast-900',{confirmPaid:true},deps);assert.equal(submits,1);
 const final=await smoke(db,'check','sd20-fast-900',{},deps);assert.equal(final.status,'completed');assert.equal(final.bytes,123);assert.equal(cleanups,1);assert.equal(unlocked,3);
});
