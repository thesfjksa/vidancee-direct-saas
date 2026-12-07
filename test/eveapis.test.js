'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {modelRows,eveQuote,evePayload,freshEveModel}=require('../src/eveapis_models');
const {EveApisClient}=require('../src/provider/eveapis');
const {EveApisQueue}=require('../src/eveapis_queue');
const {serializeProviderModel}=require('../src/provider_models');

const KEY='eve-test-key';
const pricingRow=(id,billing_expr)=>({
  model_name:id,billing_mode:'tiered_expr',billing_expr,enable_groups:['default'],
  supported_endpoint_types:['openai_video'],
});
const pricing={success:true,group_ratio:{default:1},data:[
  pricingRow('seedance_2_0_mini','tier("video", u("videos") * 0.0684931506849315)'),
  pricingRow('seedance-2-5-flash-second-line-l','u("resolution") == "480p" ? tier("480p", u("seconds") * 0.019863013698630137) : tier("720p", u("seconds") * 0.03561643835616438)'),
  pricingRow('wan-3.0','u("resolution") == "480p" ? tier("480p", u("videos") * 0.34246575342465753) : tier("720p", u("videos") * 0.41095890410958904)'),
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
  assert.deepEqual(modelRows({data:[mini]},pricing,KEY).map(row=>row.publicModelId),['final_seedance_2_0_mini']);
  const unknown=pricingRow(mini.id,'tier("video", u("videos") * 0.0684931506849315 + u("tokens"))');
  assert.deepEqual(modelRows({data:[mini]},{...pricing,data:[unknown]},KEY),[]);
  assert.deepEqual(modelRows(account,{...pricing,group_ratio:{default:2}},KEY),[]);
  assert.equal(freshEveModel(find(mini.id),KEY),true);
  assert.equal(freshEveModel(find(mini.id),'another-key'),false);
  assert.equal(freshEveModel(find(mini.id),KEY,Date.now()+21*60000),false);
});

test('EveAPIs quotes match clips, output seconds and billed reference seconds',()=>{
  const mini=find('seedance_2_0_mini');
  const flash=find('seedance-2-5-flash-second-line-l');
  const wan=find('wan3-second');
  assert.equal(eveQuote(mini,{duration:15,resolution:'720p'}).cost,480);
  assert.equal(eveQuote(flash,{duration:5,resolution:'480p'}).sourceCny,0.725);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',videos:[videoSeconds(3.1)]}).sourceCny,3.15);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]},{forQuote:true}).sourceCny,3.15);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]}).sourceCny,1.75);
  assert.throws(()=>eveQuote(wan,{duration:25,videos:[videoSeconds(6)]}),/combined/);
  assert.throws(()=>eveQuote(mini,{duration:15,videos:[videoSeconds(3)]}),/Unsupported video/);
  assert.throws(()=>eveQuote(find('wan-3.0'),{duration:3,images:[image],referenceOrder:[{role:'end_image'}]}),/start frame/);
});

test('EveAPIs keeps signed assets, field style and frame roles specific to the model',()=>{
  const flash=find('seedance-2-5-flash-second-line-l');
  const wan=find('wan-3.0');
  const url='https://cmmtools.example/provider-media/abc/0?sig=fixture';
  const options={duration:5,resolution:'720p',aspectRatio:'9:16',prompt:'A sunrise'};
  assert.deepEqual(evePayload(flash,options,[{mimeType:'image/png',url}]),{
    model:'seedance-2-5-flash-second-line-l',seconds:5,resolution:'720p',aspect_ratio:'9:16',prompt:'A sunrise',
    reference_assets:[{media_type:'image',url,role:'reference'}],
  });
  assert.equal(evePayload(wan,options,[{mimeType:'image/png',url,role:'start_image'}]).first_frame_image,url);
  assert.deepEqual(evePayload(wan,options,[{mimeType:'image/png',url}]).reference_images,[url]);
  assert.throws(()=>evePayload(wan,options,[{mimeType:'image/png',url:'http://cmmtools.example/a.png'}]),/HTTPS/);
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
  assert.equal((await client.catalog()).length,4);
  assert.deepEqual(await client.tokenQuota(),{keyAvailable:2.5,keyUsed:14.7,unlimitedKey:false,accountAvailable:17.2});
  await client.submit({model:'wan-3.0'},'job-fixture');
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
  await client.submit({model:'wan-3.0'},'fixture-job');
  await client.status('task_123');
  assert.deepEqual(timeouts,[240000,20000]);
});

test('the EveAPIs queue persists the original receipt, stages delivery and holds ambiguous starts',async()=>{
  const model=find('wan-3.0');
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
    assert.equal(payload.model,'wan-3.0');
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
  const model=find('wan-3.0'),options=eveQuote(model,{duration:4,resolution:'480p'});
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
  const model=find('wan-3.0'),options=eveQuote(model,{duration:4,resolution:'480p'});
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

test('recommended cheaper EveAPIs routes use account-verified prices and route-specific references',()=>{
  const tiered=(unit,rates)=>Object.entries(rates).map(([resolution,rate],i,entries)=>
    (i<entries.length-1?'u("resolution") == "'+resolution+'" ? ':'')+
    'tier("'+resolution+'", u("'+unit+'") * '+(rate/7.3)+')').join(' : ');
  const fixtures=[
    ['seedance-2-5-second-line-ms','seconds',{'480p':.22,'720p':.30,'1080p':.45,'4k':.60}],
    ['seedance-2-0-second-line-ms','seconds',{'480p':.17,'720p':.25,'1080p':.32,'4k':.52}],
    ['seedance-2-0-second-line-s','seconds',{'480p':.12,'720p':.22,'1080p':.60,'4k':1.40}],
    ['seedance-2-5-flash-second-line-ms','seconds',{'480p':.16,'720p':.24}],
    ['seedance-2-5-slow-request-line-a','videos',{'480p':3.70,'720p':4.40}],
    ['seedance-2-0-480p-720p-request-line-i','videos',{'480p':1.50,'720p':1.50}],
    ['seedance-2-0-mini-second-line-s','seconds',{'480p':.06,'720p':.10}],
    ['seedance-2-0-mini-second-line-l','seconds',{'480p':.06,'720p':.12}],
  ];
  const live={...pricing,data:fixtures.map(([id,unit,rates])=>pricingRow(id,tiered(unit,rates)))};
  const allowed={data:fixtures.map(([id])=>({id}))};
  const rows=modelRows(allowed,live,KEY);
  assert.equal(rows.length,8);
  assert.equal(new Set(rows.map(row=>row.publicModelId)).size,8);
  assert.equal(rows.every(row=>row.publicModelId.startsWith('final_')),true);
  assert.equal(modelRows({data:[]},live,KEY).length,0);
  const get=id=>{
    const row=rows.find(row=>row.providerModelId===id);
    return serializeProviderModel({provider:'eveapis',provider_model_id:row.providerModelId,
      public_model_id:row.publicModelId,media_type:row.mediaType,label:row.label,
      enabled:1,available:1,options_json:JSON.stringify(row.options)});
  };
  const ms=get('seedance-2-0-second-line-ms');
  const s=get('seedance-2-0-second-line-s');
  const mini=get('seedance-2-0-mini-second-line-s');
  assert.equal(eveQuote(ms,{duration:10,resolution:'4k',videos:[videoSeconds(3)]}).sourceCny,5.2);
  assert.equal(eveQuote(s,{duration:10,resolution:'480p',videos:[videoSeconds(3)]}).sourceCny,1.56);
  assert.throws(()=>eveQuote(ms,{duration:10,videos:[videoSeconds(1)]}),/at least 2/);
  assert.throws(()=>eveQuote(ms,{duration:10,videos:[videoSeconds(8),videoSeconds(8)]}),/up to 15/);
  assert.equal(eveQuote(mini,{duration:5,resolution:'480p'}).sourceCny,.3);
  assert.throws(()=>eveQuote(mini,{duration:5,videos:[videoSeconds(3)]}),/Unsupported video/);
  assert.throws(()=>eveQuote(mini,{duration:5,previewVideoSeconds:[3]},{forQuote:true}),/Unsupported video/);
  assert.equal(eveQuote(get('seedance-2-5-slow-request-line-a'),{duration:20,resolution:'480p'}).sourceCny,3.7);
  assert.equal(eveQuote(get('seedance-2-0-480p-720p-request-line-i'),{duration:10,resolution:'720p'}).sourceCny,1.5);
  const options={duration:5,resolution:'720p',aspectRatio:'16:9',prompt:'A sunrise'};
  const ref={mimeType:'image/png',url:'https://example.com/img.png'};
  assert.deepEqual(evePayload(ms,options,[ref]).reference_images,[ref.url]);
  assert.equal(evePayload(s,options,[{...ref,role:'start_image'}]).first_frame_image,ref.url);
  assert.throws(()=>evePayload(ms,options,[{...ref,role:'start_image'}]),/Choose either/);
});

test('Final groups routes into six public aliases and selects a single compatible quoted route',()=>{
  const {groupEveCatalog,selectEveRoute,isEveFamily,eveFamilyContains}=require('../src/eveapis_models');
  const mk=(model)=>({id:model.publicModelId,label:model.label,capabilities:model.referenceCapabilities,
    resolutions:model.resolutions.map(id=>({id,durations:model.durations.map(seconds=>({seconds}))})),
    aspectRatios:model.aspectRatios,promptMaxChars:20000});
  const grouped=groupEveCatalog(models.map(mk));
  assert.deepEqual(grouped.map(m=>m.id),['final_family_seedance_2_5_flash','final_family_seedance_2_0_mini','final_family_wan']);
  assert.equal(grouped.find(m=>m.id==='final_family_wan').routeCount,2);
  assert.equal(isEveFamily('final_family_wan'),true);
  assert.equal(eveFamilyContains('final_family_wan','final_seedance_2_0_mini'),false);
  const fixed=selectEveRoute('final_family_wan',models,{duration:30,resolution:'480p'});
  assert.equal(fixed.model.providerModelId,'wan-3.0');
  const second=selectEveRoute('final_family_wan',models,{duration:5,resolution:'1080p',videos:[videoSeconds(3.1)]});
  assert.equal(second.model.providerModelId,'wan3-second');
  assert.equal(second.quote.sourceCny,3.15);
  assert.equal(selectEveRoute('final_family_wan',models,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]},{forQuote:true}).quote.sourceCny,3.15);
  assert.throws(()=>selectEveRoute('final_family_seedance_2_0_mini',models,{duration:5,resolution:'720p',previewVideoSeconds:[3]},{forQuote:true}),/No available route/);
});

test('Final billing tabs publish only matching route capabilities and pin billing through routing',()=>{
  const {groupEveCatalog,selectEveRoute,eveFamilyContains}=require('../src/eveapis_models');
  const routes=models.map(model=>({id:model.publicModelId,label:model.label,capabilities:model.referenceCapabilities,
    resolutions:model.resolutions.map(id=>({id,durations:model.durations.map(seconds=>({seconds}))})),
    aspectRatios:model.aspectRatios,promptMaxChars:20000}));
  const groups=groupEveCatalog(routes,{splitBilling:true});
  const fixed=groups.find(g=>g.id==='final_family_wan_fixed');
  const seconds=groups.find(g=>g.id==='final_family_wan_per_second');
  assert.equal(fixed.billingMode,'per_request');
  assert.equal(seconds.billingMode,'per_second');
  assert.equal(fixed.billingTab,'fixed');
  assert.equal(seconds.billingTab,'per_second');
  assert.equal(fixed.resolutions.some(r=>r.id==='1080p'),false);
  assert.equal(seconds.resolutions.some(r=>r.id==='1080p'),true);
  assert.equal(groups.some(g=>g.id==='final_family_seedance_2_5_flash_fixed'),false);
  assert.equal(groups.some(g=>g.id==='final_family_seedance_2_0_mini_per_second'),false);
  assert.equal(eveFamilyContains(fixed.id,'final_wan_3_0_per_second'),false);
  assert.equal(eveFamilyContains(seconds.id,'final_wan_3_0'),false);
  assert.equal(selectEveRoute(fixed.id,models,{duration:5,resolution:'480p'}).quote.sourceCny,2.5);
  assert.equal(selectEveRoute(seconds.id,models,{duration:5,resolution:'480p'}).quote.sourceCny,.75);
  assert.equal(selectEveRoute(seconds.id,models,{duration:30,resolution:'480p'}).model.providerModelId,'wan3-second');
  assert.throws(()=>selectEveRoute(fixed.id,models,{duration:5,resolution:'1080p'}),/No available route/);
});

test('full Seedance 2.5 remains a per-second family without the MS route',()=>{
  const {groupEveCatalog,selectEveRoute,eveFamilyContains}=require('../src/eveapis_models');
  const {publicVideoModel}=require('../src/provider_models');
  const rates=[
    ['seedance-2-5-second-line-s',{'480p':.24,'720p':.46,'1080p':.95}],
    ['seedance-2-5-second-line-l',{'480p':.26,'720p':.46,'1080p':.95,'4k':2}],
    ['seedance-2-5-second-line-cc',{'480p':.24,'720p':.32,'1080p':.52,'4k':3.2}],
  ];
  const rows=rates.map(([id,values])=>pricingRow(id,Object.entries(values).map(([res,rate],i,a)=>
    (i<a.length-1?'u("resolution") == "'+res+'" ? ':'')+
    'tier("'+res+'", u("seconds") * '+(rate/7.3)+')').join(' : ')));
  const live={...pricing,data:[...pricing.data,...rows]};
  const catalog=modelRows({data:live.data.map(r=>({id:r.model_name}))},live,KEY)
    .map(r=>serializeProviderModel({provider:'eveapis',provider_model_id:r.providerModelId,
      public_model_id:r.publicModelId,media_type:r.mediaType,label:r.label,enabled:1,available:1,options_json:JSON.stringify(r.options)}));
  const grouped=groupEveCatalog(catalog.map(publicVideoModel),{splitBilling:true});
  const family=grouped.find(r=>r.id==='final_family_seedance_2_5_per_second');
  assert.equal(family.routeCount,3);
  assert.equal(family.capabilities.video.supported,true);
  assert.ok(family.resolutions.some(r=>r.id==='4k'));
  assert.ok(grouped.some(r=>r.id==='final_family_seedance_2_5_flash_per_second'));
  assert.equal(eveFamilyContains(family.id,'final_seedance_2_5_flash'),false);
  assert.equal(selectEveRoute(family.id,catalog,{duration:10,resolution:'720p'}).model.providerModelId,'seedance-2-5-second-line-cc');
  const withVideo=selectEveRoute(family.id,catalog,{duration:30,resolution:'480p',videos:[videoSeconds(20)]});
  assert.equal(withVideo.model.providerModelId,'seedance-2-5-second-line-cc');
  assert.equal(withVideo.quote.sourceCny,7.2);
  const cc=catalog.find(m=>m.providerModelId==='seedance-2-5-second-line-cc');
  const ccOnly=groupEveCatalog([publicVideoModel(cc)],{splitBilling:true})[0];
  assert.equal(ccOnly.capabilities.video.supported,true);
  assert.equal(ccOnly.capabilities.video.max,10);
  assert.equal(ccOnly.capabilities.audio.needsImage,true);
  assert.equal(selectEveRoute(ccOnly.id,[cc],{duration:5,resolution:'720p',previewVideoSeconds:[3]},{forQuote:true}).quote.sourceCny,1.6);
  assert.equal(selectEveRoute(ccOnly.id,[cc],{duration:5,resolution:'720p',videos:[videoSeconds(3)]}).quote.sourceCny,1.6);
  assert.throws(()=>selectEveRoute(ccOnly.id,[cc],{duration:5,resolution:'720p',previewEveReferences:{imageRoles:[],audioCount:1}},{forQuote:true}),/No available route/);
  assert.equal(selectEveRoute(family.id,catalog,{duration:5,resolution:'4k',videos:[videoSeconds(3)]}).model.providerModelId,'seedance-2-5-second-line-cc');
  const opts={duration:5,resolution:'720p',aspectRatio:'16:9',prompt:'motion'};
  assert.deepEqual(evePayload(cc,opts,[{mimeType:'video/mp4',url:'https://example.com/motion.mp4'}]).reference_videos,['https://example.com/motion.mp4']);
  const invalid={...live,data:live.data.map(row=>row.model_name===cc.providerModelId?{...row,billing_expr:row.billing_expr+'+u("input_seconds")'}:row)};
  assert.equal(modelRows({data:[{id:cc.providerModelId}]},invalid,KEY).length,0);
});

test('verified EveAPIs Mini survives the retired model filter and appears under Fixed Price',()=>{
  const {isRetiredModel}=require('../src/retired_models');
  const {publicVideoModel}=require('../src/provider_models');
  const {groupEveCatalog,selectEveRoute}=require('../src/eveapis_models');
  const mini=find('seedance_2_0_mini');
  assert.equal(isRetiredModel(mini),false);
  const grouped=groupEveCatalog(models.filter(m=>!isRetiredModel(m)).map(publicVideoModel),{splitBilling:true});
  const fixed=grouped.find(m=>m.id==='final_family_seedance_2_0_mini_fixed');
  assert.ok(fixed);
  assert.equal(fixed.billingMode,'per_request');
  for(const resolution of ['480p','720p'])
    for(const duration of [4,15])
      assert.equal(selectEveRoute(fixed.id,[mini],{duration,resolution}).quote.sourceCny,.5);
});

test('Seedance 2.5 Lines V and L import separately with reference-aware quotes',()=>{
  const {eveSourcePrice,eveFamilyContains,selectEveRoute}=require('../src/eveapis_models');
  const v='seedance-2-5-second-line-v',l='seedance-2-5-second-line-l';
  const vExpr='u("resolution") == "480p" ? tier("480p", u("seconds") * 0.036986301369863014) : (u("resolution") == "720p" ? tier("720p", u("seconds") * 0.045205479452054795) : (u("resolution") == "1080p" ? (u("has_reference_video") == true ? tier("1080p-ref", u("seconds") * 0.176712328767123288) : tier("1080p", u("seconds") * 0.108219178082191781)) : (u("has_reference_video") == true ? tier("4k-ref", u("seconds") * 0.479452054794520548) : tier("4k", u("seconds") * 0.29726027397260274))))';
  const lExpr='u("resolution") == "480p" ? tier("480p", u("seconds") * 0.03561643835616438) : u("resolution") == "720p" ? tier("720p", u("seconds") * 0.063013698630136986) : u("resolution") == "1080p" ? tier("1080p", u("seconds") * 0.13013698630136986) : tier("4k", u("seconds") * 0.27397260273972603)';
  const live={...pricing,data:[pricingRow(v,vExpr),pricingRow(l,lExpr)]};
  const ids={data:[{id:v},{id:l}]};
  const routes=modelRows(ids,live,KEY).map(r=>serializeProviderModel({provider:'eveapis',provider_model_id:r.providerModelId,public_model_id:r.publicModelId,media_type:r.mediaType,label:r.label,enabled:1,available:1,options_json:JSON.stringify(r.options)}));
  const lineV=routes.find(m=>m.providerModelId===v),lineL=routes.find(m=>m.providerModelId===l);
  assert.equal(routes.length,2);
  for(const m of routes){
    assert.equal(eveFamilyContains('final_family_seedance_2_5_per_second',m.publicModelId),true);
    assert.equal(eveFamilyContains('final_family_seedance_2_5_fixed',m.publicModelId),false);
    assert.equal(m.referenceCapabilities.video.max,10);
  }
  for(const [resolution,base,withVideo] of [['480p',1.35,1.35],['720p',1.65,1.65],['1080p',3.95,6.45],['4k',10.85,17.5]]){
    const input={duration:5,resolution};
    const quote=eveQuote(lineV,{...input,videos:[videoSeconds(3)]});
    assert.equal(eveQuote(lineV,input).sourceCny,base);
    assert.equal(quote.sourceCny,withVideo);
    assert.equal(eveQuote(lineV,{...input,previewVideoSeconds:[3]},{forQuote:true}).sourceCny,withVideo);
    assert.equal(eveSourcePrice(lineV,quote,quote.referenceSeconds),withVideo);
  }
  assert.equal(eveQuote(lineL,{duration:5,resolution:'720p',videos:[videoSeconds(3)]}).sourceCny,2.3);
  assert.throws(()=>eveQuote(lineL,{duration:5,resolution:'1080p',videos:[videoSeconds(3)]}),/480p or 720p/);
  assert.throws(()=>eveQuote(lineL,{duration:5,resolution:'4k',previewVideoSeconds:[3]},{forQuote:true}),/480p or 720p/);
  assert.equal(selectEveRoute('final_family_seedance_2_5_per_second',routes,{duration:5,resolution:'4k',previewVideoSeconds:[3]},{forQuote:true}).model.providerModelId,v);
  const url='https://example.com/ref.mp4';
  const options={duration:5,resolution:'1080p',aspectRatio:'16:9',prompt:'motion',referenceSeconds:3};
  assert.deepEqual(evePayload(lineV,options,[{mimeType:'video/mp4',url}]),{model:v,prompt:'motion',resolution:'1080p',duration:5,ratio:'16:9',generate_audio:true,reference_assets:[{media_type:'video',url,role:'reference'}]});
  assert.throws(()=>evePayload(lineV,{...options,referenceSeconds:0},[{mimeType:'video/mp4',url}]),/selection changed/);
  assert.equal(modelRows({data:[{id:v}]},{...live,data:[pricingRow(v,vExpr+'+u("input_seconds")')]},KEY).length,0);
  assert.equal(modelRows({data:[{id:l}]},live,KEY).length,1);
});
