'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {modelRows,eveQuote,evePayload,freshEveModel}=require('../src/eveapis_models');
const {EveApisClient}=require('../src/provider/eveapis');
const {EveApisQueue}=require('../src/eveapis_queue');
const {serializeProviderModel}=require('../src/provider_models');

const {setActivitySink}=require('../src/activity_log');

const KEY='eve-test-key';
const pricingRow=(id,billing_expr)=>({
  model_name:id,billing_mode:'tiered_expr',billing_expr,enable_groups:['default'],
  supported_endpoint_types:['openai_video'],
});
const pricing={success:true,group_ratio:{default:1},data:[
  pricingRow('seedance-2-5-request-line-b','u("resolution") == "480p" ? tier("480p", u("videos") * 0.47945205479452055) : (u("resolution") == "720p" ? tier("720p", u("videos") * 0.6164383561643836) : tier("1080p", u("videos") * 1.5068493150684932))'),
  pricingRow('seedance-2-5-second-line-v','u("resolution") == "480p" ? tier("480p", u("seconds") * 0.036986301369863014) : (u("resolution") == "720p" ? tier("720p", u("seconds") * 0.045205479452054795) : (u("resolution") == "1080p" ? (u("has_reference_video") == true ? tier("1080p-ref", u("seconds") * 0.176712328767123288) : tier("1080p", u("seconds") * 0.108219178082191781)) : (u("has_reference_video") == true ? tier("4k-ref", u("seconds") * 0.479452054794520548) : tier("4k", u("seconds") * 0.29726027397260274))))'),
  pricingRow('wan3-second','u("resolution") == "480P" ? tier("480P", u("seconds") * 0.02054794520547945) : u("resolution") == "720P" ? tier("720P", u("seconds") * 0.027397260273972602) : tier("1080P", u("seconds") * 0.047945205479452055)'),
]};
const account={data:pricing.data.map(m=>({id:m.model_name}))};
const models=modelRows(account,pricing,KEY).map(row=>serializeProviderModel({
  provider:'eveapis',provider_model_id:row.providerModelId,public_model_id:row.publicModelId,
  media_type:row.mediaType,label:row.label,enabled:1,available:1,options_json:JSON.stringify(row.options),
}));
const find=id=>models.find(model=>model.providerModelId===id);
const image={data:Buffer.from('image'),mimeType:'image/png'};
const videoSeconds=seconds=>{
  const data=Buffer.alloc(28);
  data.write('mvhd',4);
  data.writeUInt32BE(1000,20);
  data.writeUInt32BE(seconds*1000,24);
  return {data,mimeType:'video/mp4'};
};

test('EveAPIs only imports routes returned by the saved account with supported public rates',()=>{
  const mini=account.data[0];
  assert.deepEqual(modelRows({data:[mini]},pricing,KEY).map(row=>row.publicModelId),['final_seedance_2_5_b']);
  const unknown=pricingRow(mini.id,'tier("video", u("videos") * 0.0684931506849315 + u("tokens"))');
  assert.deepEqual(modelRows({data:[mini]},{...pricing,data:[unknown]},KEY),[]);
  assert.deepEqual(modelRows(account,{...pricing,group_ratio:{default:2}},KEY),[]);
  assert.equal(freshEveModel(find(mini.id),KEY),true);
  assert.equal(freshEveModel(find(mini.id),'another-key'),false);
  assert.equal(freshEveModel(find(mini.id),KEY,Date.now()+21*60000),false);
});

test('EveAPIs quotes match clips, output seconds and billed reference seconds',()=>{
  const mini=find('seedance-2-5-request-line-b');
  const flash=find('seedance-2-5-second-line-v');
  const wan=find('wan3-second');
  assert.equal(eveQuote(mini,{duration:15,resolution:'720p'}).sourceCny,4.5);
  assert.equal(eveQuote(flash,{duration:5,resolution:'480p'}).sourceCny,1.35);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',videos:[videoSeconds(3.1)]}).sourceCny,3.15);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]},{forQuote:true}).sourceCny,3.15);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]}).sourceCny,1.75);
  assert.throws(()=>eveQuote(wan,{duration:25,videos:[videoSeconds(6)]}),/combined/);
  assert.equal(eveQuote(mini,{duration:15,videos:[videoSeconds(3)]}).sourceCny,4.5);
  assert.throws(()=>eveQuote(find('wan3-second'),{duration:3,images:[image],referenceOrder:[{role:'end_image'}]}),/start frame/);
});

test('EveAPIs uses exact provider-specific payload fields',()=>{
  const v=find('seedance-2-5-second-line-v'),b=find('seedance-2-5-request-line-b'),wan=find('wan3-second');
  const url='https://cmmtools.example/provider-media/abc/0?sig=fixture';
  const ref={mimeType:'image/png',url};
  const options={duration:5,resolution:'720p',aspectRatio:'9:16',prompt:'A sunrise'};
  assert.deepEqual(evePayload(v,options,[ref]),{model:v.providerModelId,prompt:'A sunrise',duration:5,resolution:'720p',ratio:'9:16',generate_audio:true,reference_assets:[{media_type:'image',url,role:'reference'}]});
  for(const model of [b]){
    assert.equal(evePayload(model,options,[{...ref,role:'start_image'}]).first_frame_image,url);
    assert.deepEqual(evePayload(model,options,[ref]).reference_images,[url]);
  }
  assert.deepEqual(evePayload(wan,options,[ref]),{model:'wan3-second',prompt:'A sunrise',duration:5,resolution:'720P',ratio:'9:16',media:[{type:'reference_image',url}]});
  assert.deepEqual(evePayload(wan,options,[{...ref,role:'start_image'}]).media,[{type:'first_frame',url}]);
  assert.throws(()=>evePayload(wan,options,[{...ref,url:'http://example.com/a.png'}]),/HTTPS/);
});

test('the EveAPIs client limits bearer auth to its own gateway',async()=>{
  const calls=[];
  const fetchImpl=async(url,opts)=>{
    calls.push([url,opts]);
    if(url.endsWith('/api/pricing'))return Response.json(pricing);
    if(url.endsWith('/v1/models'))return Response.json(account);
    if(url.endsWith('/api/usage/token/'))return Response.json({code:true,data:{unit:'points',total_available:2.5,total_used:14.7,user_quota:{total_available:17.2}}});
    if(url.endsWith('/content'))return Response.redirect('https://storage.example/video.mp4',302);
    return Response.json({id:'task_123',status:'queued'});
  };
  const client=new EveApisClient({apiKey:KEY,fetchImpl,openVideo:async(url,opts)=>{
    assert.equal(url,'https://storage.example/video.mp4');
    assert.equal(opts.Authorization,undefined);
    return {body:'stream'};
  }});
  assert.equal((await client.catalog()).length,3);
  assert.deepEqual(await client.tokenQuota(),{keyAvailable:2.5,keyUsed:14.7,unlimitedKey:false,accountAvailable:17.2});
  await client.submit({model:'wan3-second'},'job-fixture');
  await client.status('task_123');
  assert.deepEqual(await client.content('task_123',1024),{body:'stream'});
  assert.equal(calls.find(([url])=>url.endsWith('/api/pricing'))[1].headers.Authorization,undefined);
  assert.deepEqual(calls.filter(([,opts])=>opts.method==='POST').map(([url,opts])=>[url,opts.redirect]),[['https://api.eveapis.com/v1/videos','error']]);
  assert.equal(calls.find(([,opts])=>opts.method==='POST')[1].headers['Idempotency-Key'],'job-fixture');
  assert.throws(()=>client.status('../other'),/Invalid video task/);
});

test('EveAPIs gives the original submit more time than status reads',async t=>{
  const timeouts=[];
  const original=AbortSignal.timeout;
  t.mock.method(AbortSignal,'timeout',ms=>{timeouts.push(ms);return original.call(AbortSignal,ms);});
  const client=new EveApisClient({apiKey:KEY,fetchImpl:async()=>Response.json({id:'task_123',status:'queued'})});
  await client.submit({model:'wan3-second'},'fixture-job');
  await client.status('task_123');
  assert.deepEqual(timeouts,[240000,20000]);
});

test('the EveAPIs queue persists the original receipt, stages delivery and holds ambiguous starts',async()=>{
  const model=find('wan3-second');
  const options=eveQuote(model,{duration:4,resolution:'480p'});
  const job={id:'job',model:model.publicModelId,media_type:'video',prompt:'A sunrise',
    generation_options:JSON.stringify({...options,model}),provider_cost:options.sourceCny};
  const writes=[],refunded=[],events=[];
  const db={execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}};
  const queue=new EveApisQueue({
    getModel:async()=>model,getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY}),
    refund:async(...args)=>refunded.push(args),
    stage:async(body)=>{assert.equal(body,'video-stream');return {cleanup:async()=>events.push('cleanup')};},
  });
  queue.references=async()=>[];
  queue.complete=async()=>events.push('completed');
  const client={apiKey:KEY,submit:async (payload,idempotencyKey)=>{
    assert.equal(idempotencyKey,job.id);
    assert.equal(payload.model,'wan3-second');
    assert.match(writes[0].sql,/SET provider_operation/);
    return {data:{task_id:'task_123'}};
  },status:async id=>({id,status:'completed'}),content:async id=>{
    assert.equal(id,'task_123');
    return {body:'video-stream',contentLength:null};
  }};
  await queue.submit(db,job,client);
  assert.equal(writes[1].params[0],'task_123');
  const accepted={...job,provider_job_id:'task_123',provider_operation:writes[0].params[0]};
  await queue.pollJob(db,client,accepted);
  assert.deepEqual(events,['completed','cleanup']);
  await queue.pollJob(db,{...client,status:async id=>({id,status:'failed'})},accepted);
  assert.equal(refunded.length,1);
  let ambiguousPosts=0;
  await queue.submit(db,job,{...client,submit:async()=>{ambiguousPosts++;throw new Error('reset');}});
  assert.equal(ambiguousPosts,1);
  assert.equal(writes.at(-1).params[0],null);
  assert.match(writes.at(-1).params[1],/original video submission/i);
  assert.equal(writes.at(-1).params[2],'submission_review');
  assert.equal(refunded.length,1);
  await assert.rejects(queue.pollJob(db,{...client,status:async()=>({id:'another-task',status:'completed'})},accepted),/did not match/);
});

test('EveAPIs refunds an HTTP 402 rejection without leaving a submitted job',async()=>{
  const model=find('wan3-second'),options=eveQuote(model,{duration:4,resolution:'480p'});
  const job={id:'job',model:model.publicModelId,media_type:'video',prompt:'A sunrise',
    generation_options:JSON.stringify({...options,model}),provider_cost:options.sourceCny};
  const writes=[],refunds=[];
  const queue=new EveApisQueue({getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY}),
    getModel:async()=>model,refund:async(...args)=>{refunds.push(args);return true;}});
  queue.references=async()=>[];
  const client=new EveApisClient({apiKey:KEY,fetchImpl:async()=>Response.json({error:{code:'insufficient_quota'}},{status:402})});
  await queue.submit({execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}},job,client);
  assert.equal(writes.length,2);
  assert.equal(writes[1].params[2],'submission_review');
  assert.equal(JSON.parse(writes[1].params[3]).submissionRejection.httpStatus,402);
  assert.equal(refunds.length,1);
  assert.match(refunds[0][2],/Backend payment failure.*Credits were refunded/);
  assert.equal(refunds[0][3],0);
  assert.equal(refunds[0][4].when({status:'submitted',provider_job_id:'already-linked'}),false);
});

test('a stored payment rejection survives a worker restart after the credit write fails',async()=>{
  const model=find('wan3-second'),options=eveQuote(model,{duration:4,resolution:'480p'});
  const job={id:'job',model:model.publicModelId,media_type:'video',prompt:'A sunrise',status:'submitting',
    generation_options:JSON.stringify({...options,model}),provider_cost:options.sourceCny};
  let posts=0,refunds=0;
  const deps={getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY}),getModel:async()=>model};
  const original=new EveApisQueue({...deps,refund:async()=>{throw Error('temporary wallet failure');}});
  original.references=async()=>[];
  const client=new EveApisClient({apiKey:KEY,fetchImpl:async()=>{
    posts++;
    return Response.json({error:{code:'insufficient_quota'}},{status:402});
  }});
  await original.submit({execute:async(sql,params)=>{
    if(sql.includes('provider_job_id=?')){
      job.status=params[2];
      job.provider_operation=params[3];
    }
    return [{affectedRows:1}];
  }},job,client);
  assert.equal(job.status,'submission_review');
  const restarted=new EveApisQueue({...deps,refund:async(id,status,message,cost,{when})=>{
    assert.equal(id,job.id);assert.equal(status,'failed');
    assert.match(message,/Credits were refunded/);
    if(!when(job))return false;
    job.refunded_at='now';refunds++;
    return true;
  }});
  const db={execute:async()=>[[job]]};
  await restarted.recoverVideoRejections(db);
  restarted.nextRejectionRecovery=0;
  await restarted.recoverVideoRejections(db);
  assert.equal(posts,1);
  assert.equal(refunds,1);
});

test('EveAPIs preserves possible acceptance even when the HTTP status is 402',async()=>{
  const cases=[
    [{error:{data:{task_id:'original-task'}}},'original-task'],
    [{state:'dispatching'},null],
    [{task_id:'first',error:{data:{task_id:'second'}}},null],
  ];
  for(const [payload,task] of cases){
    const client=new EveApisClient({apiKey:KEY,fetchImpl:async()=>Response.json(payload,{status:402})});
    await assert.rejects(client.submit({},'local-id'),error=>
      error.providerStatus===402&&error.paymentRejected===false&&error.remoteTaskId===task);
  }
});

test('old EveAPIs holds with a logged 402 release credits without touching linked tasks',async()=>{
  const sql=[],refunded=[];
  const queue=new EveApisQueue({refund:async(id)=>{refunded.push(id);return true;}});
  const db={execute:async(statement)=>{
    sql.push(statement);
    if(statement.includes('activity_log'))return [[{id:'held'},{id:'linked'}]];
    return [[]];
  }};
  queue.exclusive=async(db,job,fn)=>fn({...job,provider_operation:'{}',provider_job_id:job.id==='linked'?'task':null});
  await queue.recoverInterrupted(db);
  assert.deepEqual(refunded,['held']);
  assert.match(sql.at(-1),/submission.unconfirmed/);
  assert.match(sql.at(-1),/='402'/);
  assert.match(sql.at(-1),/\$\.stage/);
});

test('EveAPIs admin recovery checks the original key and task before attaching a legacy receipt',async()=>{
  const {manageEveRecovery}=require('../src/eveapis_recovery');
  const {keyFingerprint}=require('../src/eveapis_models');
  const job={id:'job',provider:'eveapis',media_type:'video',status:'submitted',duration:30,resolution:'720p',credits_cost:5241.6,
    provider_operation:JSON.stringify({model:'seedance-2-5-request-line-a',credential:keyFingerprint(KEY)})};
  let conflicting=false,linked=false;
  const db={getConnection:async()=>({
    query:async()=>[[{acquired:1}]],
    execute:async sql=>{
      if(sql.startsWith('SELECT *'))return [[job]];
      if(sql.includes('id<>?'))return [conflicting?[{id:'another'}]:[]];
      linked=true;return [{affectedRows:1}];
    },
    release(){},
  })};
  const input={taskId:'task-original',confirmedOriginalTask:true};
  const client={apiKey:KEY,status:async id=>({id,model:'seedance-2-5-request-line-a',status:'completed',seconds:30,resolution:'720P'})};
  await assert.rejects(manageEveRecovery(db,job.id,'recover',input,{client:{...client,apiKey:'other'}}),/original EveAPIs key/);
  conflicting=true;
  await assert.rejects(manageEveRecovery(db,job.id,'recover',input,{client}),/already linked/);
  assert.equal(linked,false);
  conflicting=false;
  assert.equal((await manageEveRecovery(db,job.id,'recover',input,{client})).collectionQueued,true);
  let refunds=0;
  const refund=async(id,state,msg,cost,{when})=>{refunds++;assert.equal(when({...job,provider_job_id:'task-original'}),false);return true;};
  await assert.rejects(manageEveRecovery(db,job.id,'reconcile',{confirmedNoCharge:true},{refund}),/final settlement/);
  const reconciled=await manageEveRecovery(db,job.id,'reconcile',{confirmedNoAcceptedTask:true,confirmedNoCharge:true,confirmedFinalSettlement:true},{refund});
  assert.equal(reconciled.creditsRefunded,5241.6);
  assert.equal(refunds,1);
});

test('only the seven requested EveAPIs routes can import or dispatch',()=>{
  const {MODELS,groupEveCatalog,selectEveRoute,isEveModel,isListedEveModel,freshEveModel}=require('../src/eveapis_models');
  const {publicVideoModel}=require('../src/provider_models');
  const retired=[['seedance-2-5-request-line-y','final_seedance_2_5_y'],['seedance-2-0-second-line-s','final_seedance_2_0_s'],['seedance_2_0_fast','final_seedance_2_0_fast'],['seedance_2_0_mini','final_seedance_2_0_mini']];
  const live={...pricing,data:[...pricing.data,...retired.map(([id])=>pricingRow(id,'tier("video", u("videos") * 0.1)'))]};
  assert.deepEqual(modelRows({data:live.data.map(r=>({id:r.model_name}))},live,KEY).map(r=>r.providerModelId).sort(),pricing.data.map(r=>r.model_name).sort());
  assert.deepEqual(MODELS.map(m=>m.id).sort(),['seedance-2-5-second-line-v','seedance-2-5-flash-second-line-l','seedance-2-5-request-line-b','seedance-2-0-mini-second-line-l','happywan','happywan-request','wan3-second'].sort());
  const b=find('seedance-2-5-request-line-b');
  for(const [providerModelId,publicModelId] of retired){
    assert.equal(isListedEveModel(providerModelId),false);
    assert.equal(isEveModel(publicModelId),false);
    assert.equal(freshEveModel({...b,providerModelId,publicModelId},KEY),false);
  }
  const grouped=groupEveCatalog(models.map(publicVideoModel),{splitBilling:true});
  assert.equal(grouped.length,3);
  const fixed=grouped.find(g=>g.id==='final_family_seedance_2_5_fixed');
  const per=grouped.find(g=>g.id==='final_family_seedance_2_5_per_second');
  assert.equal(fixed.routeCount,1);
  assert.equal(fixed.capabilities.video.max,10);
  assert.equal(selectEveRoute(fixed.id,models,{duration:30,resolution:'720p'}).quote.sourceCny,4.5);
  assert.equal(selectEveRoute(per.id,models,{duration:30,resolution:'720p'}).quote.sourceCny,9.9);
  assert.throws(()=>selectEveRoute(per.id,models,{duration:5,resolution:'720p',aspectRatio:'adaptive',previewEveReferences:{imageRoles:['start_image'],audioCount:0}},{forQuote:true}),/No available route/);
});

test('Line V prices use video presence rather than input duration',()=>{
  const {eveSourcePrice}=require('../src/eveapis_models');
  const v=find('seedance-2-5-second-line-v');
  for(const [resolution,base,withVideo] of [['480p',1.35,1.35],['720p',1.65,1.65],['1080p',3.95,6.45],['4k',10.85,17.5]]){
    const input={duration:5,resolution};
    const q=eveQuote(v,{...input,videos:[videoSeconds(3)]});
    assert.equal(eveQuote(v,input).sourceCny,base);
    assert.equal(q.sourceCny,withVideo);
    assert.equal(eveQuote(v,{...input,previewVideoSeconds:[3]},{forQuote:true}).sourceCny,withVideo);
    assert.equal(eveSourcePrice(v,q,q.referenceSeconds),withVideo);
  }
  const row=pricing.data.find(r=>r.model_name===v.providerModelId);
  assert.equal(modelRows({data:[{id:v.providerModelId}]},{...pricing,data:[{...row,billing_expr:row.billing_expr+'+u("input_seconds")'}]},KEY).length,0);
});

test('retired queued jobs are refunded only before a possible dispatch',async()=>{
  const refunds=[];
  const queue=new EveApisQueue({refund:async(...args)=>refunds.push(args)});
  await queue.refundRetiredQueuedJobs({execute:async(sql,params)=>{
    const {MODELS}=require('../src/eveapis_models');
    assert.match(sql,/provider_operation IS NULL/);
    assert.match(sql,/NULLIF\(provider_job_id,''\) IS NULL/);
    assert.match(sql,/refunded_at IS NULL/);
    assert.deepEqual(params,MODELS.map(model=>model.publicId));
    assert.equal(new Set(params).size,params.length);
    assert.ok(!params.includes('final_seedance_2_5_y'));
    assert.ok(params.includes('final_seedance_2_5_b'));
    assert.ok(params.includes('final_happywan_per_second'));
    assert.ok(params.includes('final_happywan_fixed'));
    assert.ok(sql.includes(`NOT IN (${params.map(()=>'?').join(',')})`));
    return [[{id:'old'}]];
  }});
  assert.equal(refunds.length,1);
  assert.equal(refunds[0][0],'old');
  const when=refunds[0][4].when;
  assert.equal(when({status:'queued'}),true);
  assert.equal(when({status:'queued',provider_operation:'{}'}),false);
  assert.equal(when({status:'queued',provider_job_id:'task_1'}),false);
  assert.equal(when({status:'queued',refunded_at:'2026-01-01'}),false);
  assert.equal(when({status:'submitted',provider_job_id:'task_1'}),false);
});

test('EveAPIs reference URLs retain signed authorization and identify actual media type',()=>{
  const {typedProviderMediaUrl,providerMediaExtension}=require('../src/provider/assets');
  const url='https://cmmtools.example/provider-media/0a46edf8-06ec-4808-b656-6b06c77c1b3b/2?sig=original';
  for(const [mime,ext] of [['image/jpeg','jpg'],['image/png','png'],['image/webp','webp'],['video/mp4','mp4'],['video/quicktime','mov'],['audio/mpeg','mp3'],['audio/wav','wav']]){
    const typed=typedProviderMediaUrl(url,mime);
    assert.equal(typed,url.replace('/2?','/2.'+ext+'?'));
    assert.equal(providerMediaExtension(mime),ext);
    assert.equal(typedProviderMediaUrl(typed,mime),typed);
    assert.equal(new URL(typed).searchParams.get('sig'),'original');
  }
  assert.equal(typedProviderMediaUrl(url,'application/octet-stream'),url);
  assert.equal(typedProviderMediaUrl('https://example.com/image.png','image/png'),'https://example.com/image.png');
});
test('EveAPIs Line B preserves actionable rejection diagnostics without storing private response text',async()=>{
  const model=find('seedance-2-5-request-line-b');
  const options=eveQuote(model,{duration:15,resolution:'720p'});
  const job={id:'job-mini',model:'final_family_seedance_2_5_fixed',media_type:'video',prompt:'A sunrise',
    generation_options:JSON.stringify({...options,model}),provider_cost:options.sourceCny};
  const writes=[],refunds=[],events=[];
  const queue=new EveApisQueue({getModel:async(provider,id)=>{assert.equal(id,model.publicModelId);return model;},
    getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY}),
    refund:async(...args)=>{refunds.push(args);return true;}});
  queue.references=async()=>[];
  const client=new EveApisClient({apiKey:KEY,fetchImpl:async()=>Response.json({error:{
    code:'invalid_media',message:'The file extension does not identify a supported upload media type https://example.com/private?sig=secret'
  }},{status:400,headers:{'x-oneapi-request-id':'request123'}})});
  setActivitySink(row=>events.push(row));
  try {
    await queue.submit({execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}},job,client);
  } finally {
    setActivitySink(null);
  }
  assert.equal(refunds.length,1);
  const rejection=JSON.parse(writes[1].params[3]).submissionRejection;
  assert.equal(rejection.kind,'request');
  assert.equal(rejection.httpStatus,400);
  assert.equal(rejection.details.providerCode,'invalid_media');
  assert.equal(rejection.details.requestId,'request123');
  assert.equal(rejection.details.reason,'reference_media_type');
  assert.equal(rejection.details.model,'seedance-2-5-request-line-b');
  assert.equal(rejection.details.duration,15);
  assert.equal(rejection.details.resolution,'720p');
  const rejectedEvents=events.filter(row=>row.event==='submission.request_rejected');
  assert.equal(rejectedEvents.length,1);
  assert.equal(rejectedEvents[0].generationId,job.id);
  assert.equal(rejectedEvents[0].provider,'eveapis');
  assert.equal(rejectedEvents[0].level,'warn');
  assert.deepEqual(JSON.parse(rejectedEvents[0].details),rejection.details);
  const privateFields=/example\.com|sig=secret|A sunrise|The file extension does not identify/;
  assert.doesNotMatch(JSON.stringify(events),privateFields);
  assert.doesNotMatch(JSON.stringify(rejection),privateFields);
  assert.equal(refunds[0][4].when({status:'submitted',provider_job_id:'existing-task'}),false);
});

test('HappyWan is a separate per-second route with 45-second output and separately billed references',()=>{
  const {groupEveCatalog,selectEveRoute}=require('../src/eveapis_models');
  const {publicVideoModel}=require('../src/provider_models');
  const rate=(res,price)=>'tier("'+res+'", u("seconds") * '+price+' + u("input_seconds") * '+price+')';
  const expr='u("resolution") == "480p" ? '+rate('480p',.14/7.3)+' : (u("resolution") == "720p" ? '+rate('720p',.25/7.3)+' : '+rate('1080p',.44/7.3)+')';
  const row=pricingRow('happywan',expr);
  const account={data:[{id:'happywan'}]};
  const catalog={...pricing,data:[row]};
  const [discovered]=modelRows(account,catalog,KEY);
  assert.equal(discovered.publicModelId,'final_happywan_per_second');
  assert.deepEqual(discovered.options.eveapis.rates,{'480p':.14,'720p':.25,'1080p':.44});
  const model=serializeProviderModel({provider:'eveapis',provider_model_id:discovered.providerModelId,public_model_id:discovered.publicModelId,media_type:'video',label:discovered.label,enabled:1,available:1,options_json:JSON.stringify(discovered.options)});
  assert.deepEqual(model.resolutions,['480p','720p','1080p']);
  assert.equal(model.durations.at(-1),45);
  const [family]=groupEveCatalog([publicVideoModel(model)],{splitBilling:true});
  assert.equal(family.id,'final_family_happywan_per_second');
  assert.equal(selectEveRoute(family.id,[model],{duration:45,resolution:'720p'}).quote.sourceCny,11.25);
  const input={duration:45,resolution:'720p',aspectRatio:'9:16',videos:[videoSeconds(30)]};
  assert.equal(eveQuote(model,input).sourceCny,18.75);
  assert.throws(()=>eveQuote(model,{...input,videos:[videoSeconds(31)]}),/30/);
  assert.throws(()=>eveQuote(model,{duration:46,resolution:'720p'}),/duration/i);
  const url='https://example.com/frame.png';
  assert.deepEqual(evePayload(model,{...input,prompt:'Scene'},[{role:'start_image',mimeType:'image/png',url}]),{model:'happywan',prompt:'Scene',seconds:45,resolution:'720p',aspect_ratio:'9:16',first_frame:url});
  assert.deepEqual(evePayload(model,{...input,prompt:'Scene'},[{mimeType:'video/mp4',url:'https://example.com/ref.mp4'}]).reference_videos,['https://example.com/ref.mp4']);
  assert.equal(modelRows(account,{...catalog,data:[{...row,billing_expr:expr.replace('u("input_seconds")','u("unknown_seconds")')}]},KEY).length,0);
  assert.equal(modelRows(account,{...catalog,data:[{...row,billing_expr:expr+'+u("tokens")'}]},KEY).length,0);
  assert.equal(modelRows({data:[{id:'happywan-prime'}]},catalog,KEY).length,0);
});


test('EveAPIs Mini Line L imports only the exact entitled route, bills output seconds, and uses structured references',async()=>{
  const {groupEveCatalog,selectEveRoute}=require('../src/eveapis_models');
  const {publicVideoModel}=require('../src/provider_models');
  const id='seedance-2-0-mini-second-line-l';
  const expr='u("resolution") == "480p" ? tier("480p", u("seconds") * 0.00821917808219178) : tier("720p", u("seconds") * 0.01643835616438356)';
  const row=pricingRow(id,expr),catalog={...pricing,data:[row]},entitlement={data:[{id}]};
  assert.equal(modelRows({data:[]},catalog,KEY).length,0);
  assert.equal(modelRows(entitlement,{...catalog,data:[{...row,billing_expr:expr+'+u("input_seconds")'}]},KEY).length,0);
  const [found]=modelRows(entitlement,catalog,KEY);
  assert.equal(found.publicModelId,'final_seedance_2_0_mini_l');
  assert.deepEqual(found.options.eveapis.rates,{'480p':.06,'720p':.12});
  const model=serializeProviderModel({provider:'eveapis',provider_model_id:id,public_model_id:found.publicModelId,media_type:'video',label:found.label,enabled:1,available:1,options_json:JSON.stringify(found.options)});
  assert.equal(freshEveModel(model,KEY),true);
  assert.deepEqual(model.durations,Array.from({length:11},(_,i)=>5+i));
  assert.deepEqual(model.aspectRatios,['16:9','9:16','1:1','4:3','3:4']);
  assert.deepEqual(['image','video','audio'].map(k=>model.referenceCapabilities[k].max),[9,3,3]);
  assert.equal(model.referenceCapabilities.totalMax,12);
  assert.deepEqual(model.referenceCapabilities.image.roles,['image_references']);
  const family=groupEveCatalog([publicVideoModel(model)],{splitBilling:true});
  assert.equal(family.length,1);
  const per=family.find(m=>m.billingTab==='per_second');
  assert.equal(per.id,'final_family_seedance_2_0_mini_per_second');
  const input={duration:15,resolution:'720p',aspectRatio:'9:16',videos:[videoSeconds(3)]};
  assert.equal(selectEveRoute(per.id,[model],input).quote.sourceCny,1.8);
  assert.equal(eveQuote(model,{duration:5,resolution:'480p'}).sourceCny,.3);
  assert.equal(eveQuote(model,{...input,previewVideoSeconds:[3]},{forQuote:true}).sourceCny,1.8);
  for(const bad of [{duration:4},{duration:16},{resolution:'1080p'},{aspectRatio:'21:9'}])assert.throws(()=>eveQuote(model,bad),/Unsupported/);
  assert.throws(()=>eveQuote(model,{duration:5,prompt:'汉'.repeat(23000)}),/64 KiB/);
  const png=(w,h)=>{const data=Buffer.alloc(24);data.write('IHDR',12);data.writeUInt32BE(w,16);data.writeUInt32BE(h,20);return {data,mimeType:'image/png'};};
  assert.equal(eveQuote(model,{duration:5,resolution:'480p',images:[png(600,300)]}).sourceCny,.3);
  for(const shape of [[299,600],[6001,3000],[900,300]])assert.throws(()=>eveQuote(model,{duration:5,images:[png(...shape)]}),/pixels|ratio/);
  const refs=[{mimeType:'image/png',url:'https://example.com/ref.png'},{mimeType:'video/mp4',url:'https://example.com/ref.mp4'},{mimeType:'audio/mpeg',url:'https://example.com/ref.mp3'}];
  const options={...eveQuote(model,input),prompt:'Scene'};
  const expected={model:id,prompt:'Scene',seconds:15,resolution:'720p',aspect_ratio:'9:16',reference_assets:refs.map(ref=>({media_type:ref.mimeType.split('/')[0],url:ref.url,role:'reference'}))};
  assert.deepEqual(evePayload(model,options,refs),expected);
  assert.throws(()=>evePayload(model,options,[{...refs[0],role:'start_image'}]),/start\/end frames/);
  const job={id:'line-l-fixture',model:per.id,media_type:'video',prompt:'Scene',generation_options:JSON.stringify({...options,model}),provider_cost:1.8};
  const writes=[];
  const queue=new EveApisQueue({getModel:async(provider,route)=>{assert.equal(route,model.publicModelId);return model;},getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY})});
  queue.references=async()=>refs;
  await queue.submit({execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}},job,{apiKey:KEY,submit:async(payload,key)=>{assert.equal(key,job.id);assert.deepEqual(payload,expected);return {id:'line-l-task'};}});
  assert.equal(writes[1].params[0],'line-l-task');
});


test('EveAPIs Flash Line L replaces the retired Flash V route without touching non-Flash V',async()=>{
  const {isListedEveModel,isEveModel,groupEveCatalog,selectEveRoute}=require('../src/eveapis_models');
  const {publicVideoModel}=require('../src/provider_models');
  const id='seedance-2-5-flash-second-line-l',old='seedance-2-5-flash-second-line-v';
  const expr='u("resolution") == "480p" ? tier("480p", u("seconds") * 0.019863013698630137) : tier("720p", u("seconds") * 0.03561643835616438)';
  const row=pricingRow(id,expr),vrow=pricingRow(old,'u("resolution") == "480p" ? tier("480p", u("seconds") * 0.03835616438356164) : tier("720p", u("seconds") * 0.050684931506849315)');
  const catalog={...pricing,data:[row,vrow]},entitlement={data:[{id},{id:old}]};
  assert.equal(isListedEveModel(old),false);
  assert.equal(isEveModel('final_seedance_2_5_flash_v'),false);
  assert.equal(isListedEveModel('seedance-2-5-second-line-v'),true);
  assert.equal(modelRows({data:[{id:old}]},catalog,KEY).length,0);
  assert.equal(modelRows(entitlement,{...catalog,data:[{...row,billing_expr:expr+'+u("input_seconds")'},vrow]},KEY).length,0);
  const imported=modelRows(entitlement,catalog,KEY);
  assert.equal(imported.length,1);
  const [found]=imported;
  assert.equal(found.publicModelId,'final_seedance_2_5_flash_l');
  assert.deepEqual(found.options.eveapis.rates,{'480p':.145,'720p':.26});
  const model=serializeProviderModel({provider:'eveapis',provider_model_id:id,public_model_id:found.publicModelId,media_type:'video',label:found.label,enabled:1,available:1,options_json:JSON.stringify(found.options)});
  assert.equal(freshEveModel(model,KEY),true);
  assert.equal(freshEveModel({...model,providerModelId:old,publicModelId:'final_seedance_2_5_flash_v'},KEY),false);
  assert.deepEqual(model.durations,Array.from({length:27},(_,i)=>4+i));
  assert.deepEqual(model.resolutions,['480p','720p']);
  assert.deepEqual(model.aspectRatios,['16:9','9:16','1:1','4:3','3:4']);
  assert.deepEqual(['image','video','audio'].map(k=>model.referenceCapabilities[k].max),[10,5,5]);
  assert.equal(model.referenceCapabilities.totalMax,20);
  assert.deepEqual(model.referenceCapabilities.image.roles,['image_references']);
  const stale={...model,publicModelId:'final_seedance_2_5_flash_v',providerModelId:old};
  const groups=groupEveCatalog([model,stale,find('seedance-2-5-second-line-v')].map(publicVideoModel),{splitBilling:true});
  const flash=groups.find(m=>m.id==='final_family_seedance_2_5_flash_per_second');
  assert.equal(flash.routeCount,1);
  assert.ok(groups.some(m=>m.id==='final_family_seedance_2_5_per_second'));
  const input={duration:30,resolution:'720p',aspectRatio:'9:16',videos:[videoSeconds(5)]};
  assert.equal(selectEveRoute(flash.id,[model,stale],input).quote.sourceCny,7.8);
  assert.equal(eveQuote(model,{duration:30,resolution:'480p'}).sourceCny,4.35);
  assert.equal(eveQuote(model,{duration:5,resolution:'480p'}).sourceCny,.725);
  assert.equal(eveQuote(model,{...input,previewVideoSeconds:[5]},{forQuote:true}).sourceCny,7.8);
  for(const bad of [{duration:3},{duration:31},{resolution:'1080p'},{aspectRatio:'adaptive'}])assert.throws(()=>eveQuote(model,bad),/Unsupported/);
  assert.throws(()=>eveQuote(model,{duration:5,prompt:'x'.repeat(15001)}),/text limit/);
  const png=(w,h)=>{const data=Buffer.alloc(24);data.write('IHDR',12);data.writeUInt32BE(w,16);data.writeUInt32BE(h,20);return {data,mimeType:'image/png'};};
  assert.equal(eveQuote(model,{duration:4,images:[png(600,300)]}).sourceCny,1.04);
  assert.throws(()=>eveQuote(model,{duration:4,images:[png(600,300)],referenceOrder:[{role:'start_image'}]}),/first\/last frames/);
  assert.throws(()=>eveQuote(model,{duration:4,images:[png(900,300)]}),/ratio/);
  assert.throws(()=>eveQuote(model,{duration:4,images:Array(11).fill(png(600,300))}),/too many files/);
  const refs=[{mimeType:'image/png',url:'https://example.com/ref.png'},{mimeType:'video/mp4',url:'https://example.com/ref.mp4'},{mimeType:'audio/mpeg',url:'https://example.com/ref.mp3'}];
  const options={...eveQuote(model,input),prompt:'Scene'};
  const expected={model:id,prompt:'Scene',seconds:30,resolution:'720p',aspect_ratio:'9:16',reference_assets:refs.map(ref=>({media_type:ref.mimeType.split('/')[0],url:ref.url,role:'reference'}))};
  assert.deepEqual(evePayload(model,options,refs),expected);
  assert.throws(()=>evePayload(model,options,[{...refs[0],role:'start_image'}]),/start\/end frames/);
  const job={id:'flash-l-fixture',model:flash.id,media_type:'video',prompt:'Scene',generation_options:JSON.stringify({...options,model}),provider_cost:7.8};
  const writes=[];
  const queue=new EveApisQueue({getModel:async(provider,route)=>{assert.equal(route,model.publicModelId);return model;},getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY})});
  queue.references=async()=>refs;
  await queue.submit({execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}},job,{apiKey:KEY,submit:async(payload,key)=>{assert.equal(key,job.id);assert.deepEqual(payload,expected);return {id:'flash-l-task'};}});
  assert.equal(writes[1].params[0],'flash-l-task');
});


test('EveAPIs fixed-price regular Seedance 2.5 Line B uses exact entitlement, verified live rates and standard references',async()=>{
  const {groupEveCatalog,selectEveRoute}=require('../src/eveapis_models');
  const {publicVideoModel}=require('../src/provider_models');
  const id='seedance-2-5-request-line-b';
  const expr='u("resolution") == "480p" ? tier("480p", u("videos") * 0.47945205479452055) : (u("resolution") == "720p" ? tier("720p", u("videos") * 0.6164383561643836) : tier("1080p", u("videos") * 1.5068493150684932))';
  const row=pricingRow(id,expr),catalog={...pricing,data:[row]},entitlement={data:[{id}]};
  assert.equal(modelRows({data:[]},catalog,KEY).length,0);
  assert.equal(modelRows(entitlement,{...catalog,data:[{...row,billing_expr:expr+'+u("input_seconds")'}]},KEY).length,0);
  assert.equal(modelRows(entitlement,{...catalog,group_ratio:{default:2}},KEY).length,0);
  const [found]=modelRows(entitlement,catalog,KEY);
  assert.equal(found.publicModelId,'final_seedance_2_5_b');
  assert.deepEqual(found.options.eveapis.rates,{'480p':3.5,'720p':4.5,'1080p':11});
  const model=serializeProviderModel({provider:'eveapis',provider_model_id:id,public_model_id:found.publicModelId,media_type:'video',label:found.label,enabled:1,available:1,options_json:JSON.stringify(found.options)});
  assert.equal(freshEveModel(model,KEY),true);
  assert.deepEqual(model.durations,Array.from({length:27},(_,i)=>4+i));
  assert.deepEqual(model.resolutions,['480p','720p','1080p']);
  assert.deepEqual(model.aspectRatios,['16:9','9:16','1:1','21:9']);
  assert.deepEqual(['image','video','audio'].map(k=>model.referenceCapabilities[k].max),[30,10,10]);
  assert.equal(model.referenceCapabilities.totalMax,50);
  assert.deepEqual(model.referenceCapabilities.image.roles,['image_references','start_image','end_image']);
  assert.equal(freshEveModel({...model,resolutions:['720p','1080p','4k']},KEY),false);
  const oldExpr='u("resolution") == "720p" ? tier("720p", u("videos") * 0.547945205479452) : (u("resolution") == "1080p" ? tier("1080p", u("videos") * 1.0273972602739726) : tier("4k", u("videos") * 1.5068493150684932))';
  assert.equal(modelRows(entitlement,{...catalog,data:[{...row,billing_expr:oldExpr}]},KEY).length,0);
  const routes=[model,find('seedance-2-5-second-line-v')];
  const groups=groupEveCatalog(routes.map(publicVideoModel),{splitBilling:true});
  const fixed=groups.find(m=>m.id==='final_family_seedance_2_5_fixed');
  assert.equal(fixed.routeCount,1);
  assert.ok(groups.some(m=>m.id==='final_family_seedance_2_5_per_second'));
  assert.equal(selectEveRoute(fixed.id,routes,{duration:30,resolution:'720p'}).model.providerModelId,id);
  assert.equal(selectEveRoute(fixed.id,routes,{duration:5,resolution:'480p'}).model.providerModelId,id);
  for(const [resolution,price] of [['480p',3.5],['720p',4.5],['1080p',11]])for(const duration of [4,30]){
    assert.equal(eveQuote(model,{duration,resolution}).sourceCny,price);
    assert.equal(eveQuote(model,{duration,resolution,videos:[videoSeconds(5)]}).sourceCny,price);
  }
  for(const bad of [{duration:3},{duration:31},{resolution:'4k'},{aspectRatio:'adaptive'}])assert.throws(()=>eveQuote(model,bad),/Unsupported/);
  assert.throws(()=>eveQuote(model,{duration:5,prompt:'x'.repeat(45001)}),/text limit/);
  assert.equal(eveQuote(model,{duration:4,images:[image],referenceOrder:[{role:'start_image'}]}).sourceCny,4.5);
  assert.throws(()=>eveQuote(model,{duration:5,images:Array(31).fill(image)}),/too many files/);
  const refs=[{mimeType:'image/png',url:'https://example.com/ref.png'},{mimeType:'video/mp4',url:'https://example.com/ref.mp4'},{mimeType:'audio/mpeg',url:'https://example.com/ref.mp3'}];
  const options={...eveQuote(model,{duration:30,resolution:'1080p',aspectRatio:'9:16',videos:[videoSeconds(5)]}),prompt:'Scene'};
  const expected={model:id,prompt:'Scene',seconds:30,resolution:'1080p',aspect_ratio:'9:16',reference_images:[refs[0].url],reference_videos:[refs[1].url],reference_audios:[refs[2].url]};
  assert.deepEqual(evePayload(model,options,refs),expected);
  assert.equal(evePayload(model,options,[{...refs[0],role:'start_image'}]).first_frame_image,refs[0].url);
  assert.equal(evePayload(model,options,[{...refs[0],role:'start_image'},{...refs[0],role:'end_image'}]).last_frame_image,refs[0].url);
  const job={id:'line-b-fixture',model:fixed.id,media_type:'video',prompt:'Scene',generation_options:JSON.stringify({...options,model}),provider_cost:11};
  const writes=[];
  const queue=new EveApisQueue({getModel:async(provider,route)=>{assert.equal(route,model.publicModelId);return model;},getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY})});
  queue.references=async()=>refs;
  await queue.submit({execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}},job,{apiKey:KEY,submit:async(payload,key)=>{assert.equal(key,job.id);assert.deepEqual(payload,expected);return {id:'line-b-task'};}});
  assert.equal(writes[1].params[0],'line-b-task');
});


test('EveAPIs catalog diagnostics distinguish entitlement, price, endpoint and multiplier without weakening checks',async()=>{
  const id='seedance-2-5-request-line-b';
  const row=pricing.data.find(r=>r.model_name===id);
  const ent={data:[{id}]};
  const cases=[
    [{data:[]},pricing,'key_model_missing'],
    [ent,{...pricing,data:[]},'public_price_missing'],
    [ent,{...pricing,data:[{...row,enable_groups:['other']}]},'default_group_missing'],
    [ent,{...pricing,data:[{...row,supported_endpoint_types:[]}]},'video_endpoint_missing'],
    [ent,{...pricing,data:[{...row,billing_expr:'tier("video", u("tokens") * 1)'}]},'unsupported_price_formula'],
    [ent,{...pricing,group_ratio:{default:2}},'group_multiplier_mismatch'],
    [ent,pricing,'verified']
  ];
  for(const [acct,prices,reason] of cases){
    const seen=[];
    const client=new EveApisClient({apiKey:KEY,fetchImpl:async url=>Response.json(url.endsWith('/v1/models')?acct:prices)});
    const rows=await client.catalog({onDiagnostic:d=>seen.push(d)});
    const result=seen.find(d=>d.id===id);
    assert.equal(result.reason,reason);
    assert.equal(rows.length,reason==='verified'?1:0);
    assert.ok(!JSON.stringify(seen).includes(KEY));
    if(reason==='unsupported_price_formula')assert.equal(result.formula,'tier("video", u("tokens") * 1)');
    if(reason==='group_multiplier_mismatch')assert.equal(result.defaultMultiplier,2);
  }
  const diagnostics=[];
  modelRows(ent,{...pricing,data:[{...row,billing_expr:'https://example.com/private?api_key=secret'}]},KEY,Date.now(),d=>diagnostics.push(d));
  assert.equal(diagnostics.find(d=>d.id===id).formula,null);
});


test('HappyWan fixed has separate billing family, constant output price and measured reference surcharge',()=>{
 const {groupEveCatalog,selectEveRoute,eveSourcePrice}=require('../src/eveapis_models');
 const {publicVideoModel}=require('../src/provider_models');
 const id='happywan-request';
 const expr='u("resolution") == "480p" ? tier("480p", u("videos") * 0.547945205479452 + u("input_seconds") * 0.019178082191780823) : (u("resolution") == "720p" ? tier("720p", u("videos") * 1.095890410958904 + u("input_seconds") * 0.03424657534246575) : tier("1080p", u("videos") * 2.0547945205479454 + u("input_seconds") * 0.06027397260273973))';
 const row=pricingRow(id,expr),catalog={...pricing,data:[row]},entitlement={data:[{id}]};
 const [found]=modelRows(entitlement,catalog,KEY);
 assert.equal(found.publicModelId,'final_happywan_fixed');
 assert.deepEqual(found.options.eveapis.rates,{'480p':4,'480p-input':.14,'720p':8,'720p-input':.25,'1080p':15,'1080p-input':.44});
 const model=serializeProviderModel({provider:'eveapis',provider_model_id:id,public_model_id:found.publicModelId,media_type:'video',label:found.label,enabled:1,available:1,options_json:JSON.stringify(found.options)});
 assert.equal(freshEveModel(model,KEY),true);
 assert.equal(model.defaultResolution,'1080p');
 assert.equal(model.durations.length,42);
 assert.ok(model.aspectRatios.includes('adaptive'));
 assert.equal(model.referenceCapabilities.totalMax,70);
 const [family]=groupEveCatalog([publicVideoModel(model)],{splitBilling:true});
 assert.equal(family.id,'final_family_happywan_fixed');
 assert.equal(family.billingMode,'per_request');
 assert.equal(selectEveRoute(family.id,[model],{duration:45,resolution:'720p'}).quote.sourceCny,8);
 assert.throws(()=>selectEveRoute('final_family_happywan_per_second',[model],{duration:45,resolution:'720p'}),/No available route/);
 for(const [resolution,base,input] of [['480p',4,.14],['720p',8,.25],['1080p',15,.44]]){
   for(const duration of [4,15,45]){
     assert.equal(eveQuote(model,{resolution,duration}).sourceCny,base);
     const q=eveQuote(model,{resolution,duration,videos:[videoSeconds(3.1)]});
     assert.equal(q.sourceCny,Number((base+4*input).toFixed(2)));
     assert.equal(eveSourcePrice(model,q,q.referenceSeconds),q.sourceCny);
     assert.equal(eveQuote(model,{resolution,duration,previewVideoSeconds:[3.1]},{forQuote:true}).sourceCny,q.sourceCny);
   }
 }
 assert.equal(eveQuote(model,{duration:45,resolution:'720p',videos:[videoSeconds(45.2)]}).sourceCny,19.5);
 assert.throws(()=>eveQuote(model,{duration:45,videos:[videoSeconds(45.3)]}),/45.2/);
 assert.throws(()=>eveQuote(model,{duration:45,videos:[videoSeconds(1.7)]}),/1.8/);
 assert.throws(()=>eveQuote(model,{duration:46}),/duration/i);
 assert.throws(()=>eveQuote(model,{duration:3}),/duration/i);
 const url='https://example.com/frame.png',opts={duration:45,resolution:'720p',aspectRatio:'adaptive',prompt:'Scene'};
 assert.deepEqual(evePayload(model,opts,[{role:'start_image',mimeType:'image/png',url}]),{model:id,prompt:'Scene',seconds:45,resolution:'720p',aspect_ratio:'adaptive',first_frame_image:url});
 const video='https://example.com/ref.mp4';
 assert.deepEqual(evePayload(model,opts,[{mimeType:'video/mp4',url:video}]).reference_videos,[video]);
 for(const bad of [expr.replace('u("videos")','u("seconds")'),expr.replace('u("input_seconds")','u("tokens")'),expr+'+1',expr.replace('0.019178082191780823','0')]){
   assert.equal(modelRows(entitlement,{...catalog,data:[{...row,billing_expr:bad}]},KEY).length,0);
 }
 assert.equal(modelRows({data:[]},catalog,KEY).length,0);
 assert.equal(modelRows(entitlement,{...catalog,group_ratio:{default:2}},KEY).length,0);
 const rates={...model.eveapis.rates};delete rates['720p-input'];
 const stale={...model,eveapis:{...model.eveapis,rates}};
 assert.equal(freshEveModel(stale,KEY),false);
 assert.throws(()=>eveQuote(stale,{duration:45,resolution:'720p'}),/reference video price/);
});
