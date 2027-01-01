'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {RETIRED_PROVIDERS,ACTIVE_PROVIDERS,retiredAdminRoute,retiredPublicRoute,safelyUnsent,refundRetiredQueued,activeProviderPatch,activeAdminSettings}=require('../src/retired_providers');
const {visibleProviderAccess,validateVisibilityPatch}=require('../src/provider_visibility');
test('all retired providers are excluded even by explicit grants and remain separate from retained providers',()=>{
  assert.equal(RETIRED_PROVIDERS.length,11);assert.equal(ACTIVE_PROVIDERS.length,10);assert.ok(ACTIVE_PROVIDERS.includes('lumenon'));assert.ok(ACTIVE_PROVIDERS.includes('oairegbox'));assert.ok(ACTIVE_PROVIDERS.includes('novai'));
  for(const key of RETIRED_PROVIDERS){
    assert.equal(visibleProviderAccess({[key]:2},{[key]:true})[key],false);
    assert.throws(()=>validateVisibilityPatch({[key]:true}),{statusCode:400});
    assert.equal(retiredAdminRoute('/admin/'+key+'/check'),true);
  }
  for(const key of ACTIVE_PROVIDERS)assert.equal(visibleProviderAccess({[key]:2},{[key]:false})[key],true);
  assert.deepEqual(activeProviderPatch({vercelEnabled:true,clearArgoLinkApiKey:true,huiquAddCredential:{},novaiEnabled:true,novaiApiKey:'legacy',eveapisEnabled:true,allowProviderCharges:true}),{novaiEnabled:true,novaiApiKey:'legacy',eveapisEnabled:true,allowProviderCharges:true});
  assert.deepEqual(activeAdminSettings({aivid:{},novai:{},eveapis:{}}),{novai:{},eveapis:{}});
  for(const route of ['/aivid-interactive-studio','/api/aivid-native/input','/api/aivid-tab-share/frame','/rdp-studio','/api/windows-studio/action'])assert.equal(retiredPublicRoute(route),true);
  assert.equal(retiredAdminRoute('/admin/aivid/generations/12345678-1234-1234-1234-123456789abc/reconcile'),false);
});
test('only definitely unsent retired queued jobs are eligible for refunds',async()=>{
  const row={provider:'aivid',status:'queued'};
  assert.equal(safelyUnsent(row),true);
  for(const patch of [{provider:'eveapis'},{status:'submitted'},{provider_job_id:'receipt'},{provider_operation:'{}'},{refunded_at:'2026-12-12'}])assert.equal(safelyUnsent({...row,...patch}),false);
  const calls=[];await refundRetiredQueued({execute:async(sql,args)=>{assert.match(sql,/status='queued'/);assert.match(sql,/provider_operation IS NULL/);assert.deepEqual(args,RETIRED_PROVIDERS);return [[{id:'old-job'}]];}},async(...args)=>calls.push(args));
  assert.equal(calls.length,1);assert.equal(calls[0][4].when(row),true);
});
test('actual production worker queues are collection-only and cannot fail over to retired sources',async()=>{
  const {GenerationWorker}=require('../src/worker_admin_settings');
  const worker=new GenerationWorker();
  for(const q of [worker.vercelQueue,worker.argoLinkQueue,worker.higgsfieldQueue,worker.sluiceQueue,worker.longAiQueue,worker.wxksaiQueue,worker.pureamQueue,worker.huiquQueue,worker.omnibiuQueue])assert.equal(q.sourceEnabled({novaiEnabled:true,novaiApiKey:'old',novaiUsdPerCredit:1}),false);
  assert.equal(worker.aividQueue.retired,true);
  assert.equal(await worker.imageFailover.move(),false);
  worker.smartAipiEnabled=true;worker.smartAipi={};
  await worker.submitSmartImages({getConnection(){throw Error('retired SmartAIPI cannot claim jobs');}},true);
});

test('NOV AI queued jobs refund only before an upstream operation or receipt',()=>{
  assert.equal(safelyUnsent({provider:'novai',model:'muse_video_2_auto',status:'queued'}),true);
  assert.equal(safelyUnsent({provider:'novai',model:'exclusive_video_sv47',status:'queued'}),false);
  for(const value of [{status:'submitted'},{status:'processing'},{provider_job_id:'receipt'},{provider_operation:'{}'},{refunded_at:'2026-12-31'}])assert.equal(safelyUnsent({provider:'novai',status:'queued',...value}),false);
});
