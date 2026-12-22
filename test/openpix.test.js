'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inventory,publicId,VIDEO_GROUP,SEEDANCE_GROUP,mediaModels,validateMode,mediaRole}=require('../src/openpix_catalog');
const {parsePerformance}=require('../src/openpix_performance');
const {OpenPixClient}=require('../src/provider/openpix');
const rows={success:true,group_ratio:{[VIDEO_GROUP]:1,[SEEDANCE_GROUP]:1},data:[
 {model_name:'kling-v4.0-flash',enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],quota_type:1,model_price:.08},
 {model_name:'magi-2-line-a',enable_groups:[SEEDANCE_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'tier("request", 1.80)'},
 {model_name:'seedance-2.5-line-c',enable_groups:[SEEDANCE_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'u("resolution") == "480p" ? tier("480p", u("seconds") * 0.23) : tier("720p", u("seconds") * 0.35)'},
 {model_name:'gemini-omni-flash',enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'tier("request", 0.66)'},
]};
const accounts={[VIDEO_GROUP]:{ids:new Set(['kling-v4.0-flash','gemini-omni-flash']),fingerprint:'v'},[SEEDANCE_GROUP]:{ids:new Set(['magi-2-line-a','seedance-2.5-line-c']),fingerprint:'s'}};
test('catalog reads exact video prices without assuming quota currency',()=>{
 const list=inventory(rows);assert.equal(list.length,4);assert.equal(list[0].price.credits,.08);assert.equal(list[1].price.credits,1.8);assert.equal(list[2].price.creditsByResolution['720p'],.35);
 assert.equal(mediaModels(rows,accounts,0).filter(m=>m.options.adapterSupported).length,0);
 const models=mediaModels(rows,accounts,.1);assert.equal(models.filter(m=>m.options.adapterSupported).length,3);
 assert.equal(models[0].options.pricing.video_duration_prices[0].cost,.008);
 assert.equal(mediaModels(rows,{},.1).filter(m=>m.options.adapterSupported).length,0);
});
test('Kling Flash is locked to eleven-second image-reference fusion with square support',()=>{
 const row=mediaModels(rows,accounts,.1)[0],model={...row.options,providerModelId:row.providerModelId,provider:'openpix',mediaType:'video'};
 const {selection,quoteGateway,validateReferences}=require('../src/vercel_models');
 const {buildMedia}=require('../src/openpix_catalog');
 assert.deepEqual(model.durations,[11]);
 assert.deepEqual(model.aspectRatios,['16:9','9:16','1:1']);
 assert.equal(model.defaultDuration,11);
 assert.equal(model.referenceCapabilities.textOnly,false);
 assert.equal(model.referenceCapabilities.image.min,1);
 assert.equal(model.referenceCapabilities.image.max,10);
 assert.deepEqual(model.supportedOperations,['reference-to-video']);
 assert.equal(selection(model,{aspectRatio:'1:1'}).duration,11);
 assert.equal(quoteGateway(model,{duration:11,aspectRatio:'1:1'}).sourceUsd,.008);
 for(const duration of [5,10,12]){
  assert.throws(()=>selection(model,{duration}),/Unsupported duration/);
  assert.throws(()=>validateMode(model,duration,1),/requires 11 seconds/);
 }
 assert.throws(()=>validateMode(model,11,0),/requires at least one/);
 assert.throws(()=>validateReferences(model,{}),/requires a reference image/);
 assert.equal(mediaRole(model,11,0,1),'reference_image');
 const ref={url:'https://example.com/img.jpg',mimeType:'image/jpeg'};
 assert.equal(buildMedia(model,11,Array(10).fill(ref)).length,10);
 assert.throws(()=>buildMedia(model,11,Array(11).fill(ref)),/Too many image/);
 assert.throws(()=>buildMedia(model,11,[]),/requires at least one/);
});
test('status metrics preserve missing samples, use exact model ID and 24h P95',()=>{
 const result=parsePerformance({schema_version:2,generated_at:1,groups:[{group:VIDEO_GROUP,models:[
  {model:'kling-v4.0-flash',windows:{'24h':{success_rate:98.5,p95_latency_s:1413}}},
  {model:'gemini-omni-flash',windows:{'24h':{success_rate:null,p95_latency_s:null}}}
 ]}]});
 assert.deepEqual(result.models[publicId('kling-v4.0-flash')],{successRate:98.5,p95LatencyMs:1413000,source:'provider'});
 assert.equal(result.models[publicId('gemini-omni-flash')],undefined);
});
test('paid submission uses durable receipt identifier and documented media role',async()=>{
 let call;const client=new OpenPixClient({openpixVideoKey:'test'},{fetchImpl:async(url,opts)=>{call={url,opts};return new Response(JSON.stringify({remote_id:'task'}));}});
 const row=mediaModels(rows,accounts,.1)[0];
 await client.submit('receipt',{...row.options,providerModelId:row.providerModelId},{prompt:'boat',duration:11,resolution:'720p',aspectRatio:'1:1'},[{url:'https://example.com/img.jpg'}],'test');
 assert.equal(call.url,'https://openpix.cc/v2/videos/requests/receipt');
 assert.deepEqual(JSON.parse(call.opts.body).media,[{role:'reference_image',url:'https://example.com/img.jpg'}]);
 assert.equal(JSON.parse(call.opts.body).duration,11);
 assert.equal(JSON.parse(call.opts.body).aspect_ratio,'1:1');
 assert.equal(call.opts.headers.authorization,'Bearer test');
});

test('every OpenPix catalog row permits 10000 characters, including existing synced rows',()=>{
 const {promptLimit}=require('../src/vercel_models');
 const all=mediaModels(rows,accounts,.1);
 assert.ok(all.every(m=>m.options.inputLimits.text.max_chars===10000));
 assert.equal(promptLimit({provider:'openpix',inputLimits:{text:{max_chars:2000}}}),10000);
});
test('OpenPix sends the entire 10000 character prompt unchanged',async()=>{
 let request;const client=new OpenPixClient({openpixVideoKey:'test'},{fetchImpl:async(url,opts)=>{request=JSON.parse(opts.body);return new Response(JSON.stringify({remote_id:'task'}));}});
 const row=mediaModels(rows,accounts,.1)[0],prompt='a'.repeat(10000);
 await client.submit('receipt',{...row.options,providerModelId:row.providerModelId},{prompt,duration:11,resolution:'720p',aspectRatio:'16:9'},[{url:'https://example.com/img.jpg'}],'test');
 assert.equal(request.prompt,prompt);
});
test('explicit prompt rejection is safe to display; ambiguous and unrelated errors are not',async()=>{
 const {promptLengthError,PROMPT_LENGTH_MESSAGE}=require('../src/provider/openpix');
 assert.equal(promptLengthError({error:{message:'Prompt length exceeds the limit of 2000 characters'}}),true);
 assert.equal(promptLengthError({error:{code:'prompt_too_long'}}),true);
 assert.equal(promptLengthError({data:{error:'提示词超过最大长度 2000'}}),true);
 assert.equal(promptLengthError({error:{message:'Insufficient credits'}}),false);
 assert.equal(promptLengthError({prompt:'prompt too long'}),false);
 for(const [status,payload,expected] of [[400,{error:{message:'Prompt too long'}},true],[422,{error:{code:'prompt_too_long'}},true],[409,{error:{message:'Prompt too long'}},false],[400,{error:{message:'Prompt too long',data:{task_id:'abc'}}},false],[400,{error:{message:'Invalid resolution'}},false]]){
  const client=new OpenPixClient({},{fetchImpl:async()=>new Response(JSON.stringify(payload),{status})});
  await assert.rejects(client.request('/v2/videos/requests/receipt','test',{}),error=>{
   assert.equal(error.promptLengthRejected,expected);
   if(expected)assert.equal(error.message,PROMPT_LENGTH_MESSAGE);
   return true;
  });
 }
});
test('confirmed receipt and task prompt-length failures refund with a specific message',async()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const {PROMPT_LENGTH_MESSAGE}=require('../src/provider/openpix');
 const calls=[],queue=new OpenPixQueue({refund:async(...args)=>calls.push(args)});
 const job={id:'job',provider_operation:JSON.stringify({requestId:'receipt'})};
 await queue.pollJob({}, {key:()=> 'test',receipt:async()=>({state:'rejected',error:{message:'Prompt too long'}})},job);
 await queue.pollJob({execute:async()=>[{affectedRows:1}]}, {key:()=> 'test',receipt:async()=>({remote_id:'task'}),status:async()=>({status:'failed',error:{message:'Prompt too long'}})},job);
 const writes=[];
 await queue.pollJob({execute:async(sql,args)=>{writes.push({sql,args});return [{affectedRows:1}];}},
   {key:()=> 'test',receipt:async()=>({state:'unknown',error:{message:'Prompt too long'}})},job);
 assert.match(writes[0].sql,/submission_review/);
 assert.equal(JSON.parse(writes[0].args[1]).receiptState,'unknown');
 assert.deepEqual(calls.map(args=>args.slice(0,3)),Array(2).fill(['job','failed',PROMPT_LENGTH_MESSAGE]));
 assert.equal(calls[0][4].when({status:'submission_review',provider_job_id:'already-linked'}),false);
});

test('MiniMax H3 defaults to the supported 30s at 672p with unchanged short tiers and pricing',async()=>{
 const {selection,quoteGateway}=require('../src/vercel_models');
 const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
 const modelId='MiniMax-H3';
 const pricing={success:true,group_ratio:{[VIDEO_GROUP]:1},data:[{model_name:modelId,enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],quota_type:1,model_price:1}]};
 const row=mediaModels(pricing,{[VIDEO_GROUP]:{ids:new Set([modelId]),fingerprint:'v'}},.1)[0];
 const model={...row.options,provider:'openpix',providerModelId:modelId,mediaType:'video'};
 assert.equal(model.defaultDuration,30);assert.equal(model.defaultResolution,'672p');
 assert.equal(selection(model,{}).duration,30);assert.equal(selection(model,{}).resolution,'672p');
 assert.equal(quoteGateway(model,{}).sourceUsd,.1);
 assert.equal(quoteGateway(model,{duration:15,resolution:'768p'}).sourceUsd,.1);
 assert.throws(()=>selection(model,{duration:30,resolution:'768p'}),/Unsupported duration/);
 const old={...row.options,defaultDuration:5,defaultResolution:'768p'};
 const saved=serializeProviderModel({id:1,provider:'openpix',provider_model_id:modelId,public_model_id:row.publicModelId,label:row.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(old)});
 const picker=publicVideoModel(saved);
 assert.equal(saved.ready,true);assert.equal(picker.billingMode,'per_request');
 assert.equal(picker.defaultDuration,30);assert.equal(picker.defaultResolution,'672p');
 assert.deepEqual(picker.resolutions.find(r=>r.id==='672p').durations.map(d=>d.seconds),[20,30]);
 assert.equal(Math.max(...picker.resolutions.find(r=>r.id==='768p').durations.map(d=>d.seconds)),15);
 let request;const client=new OpenPixClient({},{fetchImpl:async(url,opts)=>{request=JSON.parse(opts.body);return new Response(JSON.stringify({remote_id:'task'}));}});
 await client.submit('receipt',model,{...selection(model,{}),prompt:'test'},[],'test');
 assert.equal(request.duration,30);assert.equal(request.resolution,'672p');
});

test('OpenPix uses adaptive local capacity and preserves accepted task IDs across receipt failures',async()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const queue=new OpenPixQueue({maxConcurrency:100}),writes=[],statuses=[];
 assert.equal(queue.maxInflight(),10);
 const db={execute:async(sql,args)=>{writes.push({sql,args});return [{affectedRows:1}];}};
 const job={id:'job',status:'submission_review',provider_operation:JSON.stringify({requestId:'receipt'})};
 const client={key:()=> 'test',receipt:async id=>{assert.equal(id,'receipt');return {remote_id:'task'};},status:async id=>{statuses.push(id);return {status:'in_progress'};}};
 assert.match(queue.pollStatusesSql(),/submission_review.*INTERVAL 1 MINUTE/);
 await queue.pollJob(db,client,job);
 assert.ok(writes.some(w=>w.sql.includes("provider_job_id=?,status='submitted'")&&w.args[0]==='task'));
 await queue.pollJob(db,{...client,receipt:async()=>{throw Error('Receipt unavailable');}},{...job,provider_job_id:'task'});
 assert.deepEqual(statuses,['task','task']);
});

test('OpenPix capacity grows toward configured ceiling and honors upstream throttling',()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const queue=new OpenPixQueue({maxConcurrency:100});
 assert.equal(queue.maxInflight(),10);queue.accepted();assert.equal(queue.maxInflight(),11);
 queue.accepted();assert.equal(queue.maxInflight(),11);
 queue.throttled({providerStatus:429,retryAfterMs:90000});
 assert.equal(queue.maxInflight(),0);assert.equal(queue.pollBatchSize(),0);assert.equal(queue.concurrency,5);
 assert.ok(queue.cooldownUntil>=Date.now()+89000);
 queue.throttled({providerStatus:429});assert.equal(queue.concurrency,5);
 queue.cooldownUntil=0;queue.nextIncreaseAt=0;queue.accepted();assert.equal(queue.maxInflight(),6);
 const cap=new OpenPixQueue({maxConcurrency:10});cap.accepted();assert.equal(cap.maxInflight(),10);
 assert.equal(cap.pollBatchSize(),3);
 for(const id of ['submit1','submit2','submit3'])cap.tasks.add(id);
 assert.equal(cap.pollBatchSize(),3);cap.pollTasks.add('poll');assert.equal(cap.pollBatchSize(),2);
});
test('OpenPix distinguishes a payment rejection from a response with an original task',async()=>{
 const make=(body,status)=>new OpenPixClient({},{fetchImpl:async()=>Response.json(body,{status})});
 const request='/v2/videos/requests/receipt';
 await assert.rejects(make({error:{code:'insufficient_quota'}},402).request(request,'test',{}),e=>e.paymentRejected===true);
 await assert.rejects(make({state:'unconfirmed',remote_id:'task-original'},402).request(request,'test',{}),
   e=>e.paymentRejected===false&&e.remoteTaskId==='task-original');
 const queue=new (require('../src/openpix_queue').OpenPixQueue)({refund:async(id,status,message)=>assert.match(message,/Backend payment failure/)});
 await queue.pollJob({}, {key:()=> 'test',receipt:async()=>({state:'rejected',error:{code:'insufficient_quota'}})},
   {id:'job',provider_operation:JSON.stringify({requestId:'receipt'})});
});

test('OpenPix retains task ID from ambiguous 409 and Retry-After on 429',async()=>{
 const conflict=new OpenPixClient({},{fetchImpl:async()=>new Response(JSON.stringify({error:{data:{task_id:'original-task'}}}),{status:409})});
 await assert.rejects(conflict.request('/v2/videos/requests/receipt','test',{}),e=>e.remoteTaskId==='original-task'&&e.providerStatus===409);
 const limited=new OpenPixClient({},{fetchImpl:async()=>new Response('{}',{status:429,headers:{'Retry-After':'90'}})});
 await assert.rejects(limited.request('/v2/videos/requests/receipt','test'),e=>e.retryAfterMs===90000&&e.providerStatus===429);
});
test('OpenPix defers only unsent jobs and coalesces catalog reads',async()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const queue=new OpenPixQueue(),writes=[];let calls=0;
 const client={models:async()=>{calls++;return ['model'];}};
 const results=await Promise.all([queue.models(client),queue.models(client)]);
 assert.equal(calls,1);assert.deepEqual(results,[['model'],['model']]);
 await queue.deferUnsent({execute:async(sql,args)=>writes.push({sql,args})},{id:'queued-job'});
 assert.match(writes[0].sql,/provider_operation IS NULL/);assert.deepEqual(writes[0].args,['queued-job']);
});

test('OpenPix admin recovery checks the original receipt and never starts a new paid task',async()=>{
 const {openpixRecoveryEligible,manageOpenPixRecovery}=require('../src/openpix_queue');
 const job={id:'original-receipt',provider:'openpix',media_type:'video',status:'submission_review',provider_job_id:null,refunded_at:null,credits_cost:318.15,provider_operation:JSON.stringify({requestId:'original-receipt',group:'video',credential:'a'.repeat(64)})};
 let locked=false,acquired=1,refunds=0,reads=0,taskId='task-original',state='accepted';
 const db={getConnection:async()=>({
   query:async sql=>{if(sql.includes('GET_LOCK')){locked=acquired===1;return [[{acquired}]];}if(sql.includes('RELEASE_LOCK')){locked=false;return [[{}]];}return [[job]];},
   execute:async(sql,args)=>{assert.equal(locked,true);assert.match(sql,/provider_job_id/);assert.deepEqual(args,['task-original',job.id,'task-original']);job.provider_job_id=args[0];return [{affectedRows:1}];},release(){}
 })};
 const client={key:()=> 'key',receipt:async id=>{assert.equal(id,job.id);reads++;return {state,remote_id:taskId};},status:async id=>{assert.equal(id,'task-original');return {status:'completed'};},submit:async()=>{throw Error('must not submit');}};
 const refund=async(id,status,message,cost,{when})=>{assert.equal(locked,true);assert.equal(id,job.id);assert.equal(status,'submit_error');assert.equal(cost,0);assert.equal(when(job),true);assert.equal(when({...job,provider_job_id:'task-original'}),false);refunds++;job.refunded_at='now';return true;};
 const deps={client,refund},confirmed={confirmedNoAcceptedTask:true,confirmedNoCharge:true,confirmedFinalSettlement:true};
 assert.equal(openpixRecoveryEligible(job),true);assert.equal(openpixRecoveryEligible({...job,status:'submitting'}),false);assert.equal(openpixRecoveryEligible({...job,provider:'other'}),false);
 assert.equal((await manageOpenPixRecovery(db,job.id,'check',{},deps)).taskStatus,'completed');
 await assert.rejects(manageOpenPixRecovery(db,job.id,'reconcile',confirmed,deps),/accepted or unresolved/);
 assert.equal((await manageOpenPixRecovery(db,job.id,'recover',{},deps)).collectionQueued,true);
 const previousReads=reads;assert.equal((await manageOpenPixRecovery(db,job.id,'check',{},deps)).taskId,'task-original');assert.equal(reads,previousReads);
 job.provider_job_id=null;taskId=null;state='dispatching';
 await assert.rejects(manageOpenPixRecovery(db,job.id,'reconcile',confirmed,deps),/accepted or unresolved/);
 state='unknown';await assert.rejects(manageOpenPixRecovery(db,job.id,'recover',{},deps),/No verified original/);
 await assert.rejects(manageOpenPixRecovery(db,job.id,'reconcile',{confirmedNoCharge:true},deps),e=>e.statusCode===400);
 acquired=0;await assert.rejects(manageOpenPixRecovery(db,job.id,'reconcile',confirmed,deps),/busy/);acquired=1;
 assert.equal((await manageOpenPixRecovery(db,job.id,'reconcile',confirmed,deps)).creditsRefunded,318.15);
 await assert.rejects(manageOpenPixRecovery(db,job.id,'reconcile',confirmed,deps),/Only active/);
 assert.equal(refunds,1);assert.equal(locked,false);
});
test('OpenPix recovery distinguishes a missing receipt from transient upstream errors',async()=>{
 const {inspectOriginalOpenPix}=require('../src/openpix_queue');
 const job={provider_operation:JSON.stringify({requestId:'original-receipt'})};
 const client={key:()=> 'key',receipt:async()=>{throw Object.assign(Error('not found'),{providerStatus:404});}};
 assert.equal((await inspectOriginalOpenPix(job,client)).receiptState,'not_found');
 await assert.rejects(inspectOriginalOpenPix(job,{...client,receipt:async()=>{throw Error('reset');}}),e=>e.statusCode===503);
 await assert.rejects(inspectOriginalOpenPix(job,{...client,key:()=>null}),/credential/);
});

test('OpenPix mixed references use the correct v2 roles and preserve order',async()=>{
 const {contract,referenceCapabilities,buildMedia}=require('../src/openpix_catalog');
 const id='seedance-2.5-line-h',model={providerModelId:id,openpix:contract(id)};
 const caps=referenceCapabilities(id);
 assert.equal(caps.image.max,10);assert.equal(caps.video.max,5);assert.equal(caps.audio.max,5);assert.equal(caps.totalMax,20);
 const refs=[{url:'https://example.com/image.png',mimeType:'image/png',role:'image_references'},{url:'https://example.com/video.mp4',mimeType:'video/mp4',role:'video_references'},{url:'https://example.com/audio.wav',mimeType:'audio/wav',role:'audio_references'}];
 let body;const client=new OpenPixClient({},{fetchImpl:async(url,opts)=>{body=JSON.parse(opts.body);return new Response(JSON.stringify({remote_id:'task'}));}});
 await client.submit('receipt',model,{prompt:'Follow @Video1 and @Audio1',duration:30,resolution:'720p',aspectRatio:'9:16'},refs,'test');
 assert.deepEqual(body.media,refs.map((r,i)=>({url:r.url,role:['reference_image','reference_video','reference_audio'][i]})));
 assert.equal(body.generate_audio,undefined);
 assert.equal(buildMedia(model,5,[refs[2]])[0].role,'reference_audio');
 assert.throws(()=>buildMedia(model,5,Array(11).fill(refs[2])),/Too many audio/);
 const kling={providerModelId:'kling-v4.0-flash',openpix:contract('kling-v4.0-flash')};
 assert.throws(()=>buildMedia(kling,10,[refs[1]]),/Too many video/);
 const magi={providerModelId:'magi-2-line-a',openpix:contract('magi-2-line-a')};
 assert.throws(()=>buildMedia(magi,5,[refs[2]]),/needs an image or video/);
 assert.equal(buildMedia(magi,5,[refs[1],refs[2]]).length,2);
 const h3={providerModelId:'MiniMax-H3',openpix:contract('MiniMax-H3')};
 assert.equal(buildMedia(h3,30,refs).length,3);
 assert.throws(()=>buildMedia(h3,15,Array(8).fill(refs[0])),/Too many reference images/);
 assert.equal(referenceCapabilities('seedance-2.5-line-c').video.max,0);
});
test('old synced OpenPix rows expose updated multimodal capabilities without resync',()=>{
 const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
 const {contract}=require('../src/openpix_catalog');
 const id='seedance-2.5-line-h',spec=contract(id);
 const row=serializeProviderModel({id:1,provider:'openpix',provider_model_id:id,public_model_id:publicId(id),label:'Seedance 2.5 Line D',media_type:'video',enabled:1,available:1,options_json:JSON.stringify({adapterSupported:true,durations:spec.durations,resolutions:spec.resolutions,referenceCapabilities:{image:{max:30},video:{max:0},audio:{max:0}},openpix:spec})});
 const caps=publicVideoModel(row).capabilities;
 assert.equal(caps.video.supported,true);assert.equal(caps.audio.supported,true);
 assert.equal(caps.audio.max,5);
});

test('previously synced Kling rows expose only eleven seconds and required images without a catalog refresh',()=>{
 const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
 const {quoteGateway}=require('../src/vercel_models');
 const row=mediaModels(rows,accounts,.1)[0];
 const old={...row.options,durations:[5,10,11],defaultDuration:5,aspectRatios:['16:9','9:16'],supportedOperations:['text-to-video','reference-to-video'],referenceCapabilities:{image:{max:10,min:0},textOnly:true},openpix:{...row.options.openpix,required:false,durations:[5,10,11]}};
 const saved=serializeProviderModel({id:1,provider:'openpix',provider_model_id:row.providerModelId,public_model_id:row.publicModelId,label:row.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(old)});
 const picker=publicVideoModel(saved);
 assert.deepEqual(picker.durations.map(d=>d.seconds),[11]);
 assert.deepEqual(picker.resolutions[0].durations.map(d=>d.seconds),[11]);
 assert.equal(picker.defaultDuration,11);
 assert.ok(picker.aspectRatios.includes('1:1'));
 assert.equal(picker.capabilities.image.min,1);
 assert.equal(picker.capabilities.video.supported,false);
 assert.equal(picker.capabilities.audio.supported,false);
 assert.equal(quoteGateway(saved,{duration:11,aspectRatio:'1:1'}).sourceUsd,.008);
 assert.throws(()=>quoteGateway(saved,{duration:5}),/Unsupported duration/);
});


test('OpenPix preserves bounded rejection diagnostics without exposing credentials or reference URLs',async()=>{
 const {receiptDiagnostic}=require('../src/provider/openpix');
 const payload={state:'rejected',request_id:'original-request',
   error:{code:'INVALID_MEDIA',message:'Cannot fetch https://example.test/private?sig=secret Bearer secretValue'},
   prompt:'private prompt',media:[{url:'https://example.test/private'}]};
 const diagnostic=receiptDiagnostic(payload,200);
 assert.equal(diagnostic.receiptState,'rejected');
 assert.equal(diagnostic.errorCode,'INVALID_MEDIA');
 assert.doesNotMatch(JSON.stringify(diagnostic),/secretValue|https:|private prompt/);
 const client=new OpenPixClient({},{fetchImpl:async()=>new Response(JSON.stringify(payload),{status:422})});
 await assert.rejects(client.request('/v2/videos/requests/original-request','key',{}),error=>{
   assert.equal(error.code,'INVALID_MEDIA');
   assert.equal(error.providerStatus,422);
   assert.match(error.providerMessage,/Cannot fetch/);
   assert.doesNotMatch(error.providerMessage,/secretValue|https:/);
   return true;
 });
});

test('a rejected receipt releases active capacity and saves its reason without resubmitting or refunding',async()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const queue=new OpenPixQueue({refund:async()=>{throw Error('ambiguous receipts need settlement');}});
 const writes=[],logs=[];
 queue.log=(...args)=>logs.push(args);
 const db={execute:async(sql,args)=>{writes.push({sql,args});return [{affectedRows:1}];}};
 const job={id:'original-request',status:'submitted',provider_operation:JSON.stringify({requestId:'original-request',group:'video',credential:'fingerprint'})};
 const client={key:()=> 'key',receipt:async()=>({state:'rejected',error:{code:'INVALID_MEDIA',message:'Reference download failed'}})};
 await queue.pollJob(db,client,job);
 assert.match(writes[0].sql,/NULLIF\(provider_job_id/);
 assert.match(writes[0].sql,/refunded_at IS NULL/);
 assert.equal(JSON.parse(writes[0].args[1]).errorCode,'INVALID_MEDIA');
 assert.equal(logs[0][1],'submission.receipt_rejected');
});

test('receipt persistence retains diagnostics together with the original recovery identifiers',async()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const queue=new OpenPixQueue(),writes=[];
 queue.log=()=>{};
 const op={requestId:'original-request',group:'video',credential:'fingerprint'};
 await queue.saveVideoReceipt({execute:async(sql,args)=>{writes.push(args);return [{affectedRows:1}];}},
   {id:'original-request'},null,'Waiting',{operation:op,review:true,diagnostic:{receiptState:'rejected',errorCode:'INVALID_MEDIA'}});
 assert.equal(writes[0][2],'submission_review');
 const saved=JSON.parse(writes[0][3]);
 assert.equal(saved.requestId,op.requestId);
 assert.equal(saved.credential,op.credential);
 assert.equal(saved.submissionFailure.errorCode,'INVALID_MEDIA');
});


test('an HTTP 200 rejected submission is saved for immediate review with its original reason',async()=>{
 const {OpenPixQueue}=require('../src/openpix_queue');
 const row=mediaModels(rows,accounts,.1)[0];
 const queue=new OpenPixQueue({getModel:async()=>({ready:true,providerModelId:row.providerModelId,openpix:row.options.openpix})});
 queue.models=async()=>[row];
 queue.references=async()=>[{url:'https://example.test/image.jpg',mimeType:'image/jpeg'}];
 queue.log=()=>{};
 let submissions=0,saved;
 queue.saveVideoReceipt=async(...args)=>{saved=args;};
 const job={id:'original-request',model:row.publicModelId,provider_cost:1,prompt:'Boat',
   generation_options:JSON.stringify({model:{providerModelId:row.providerModelId,openpix:row.options.openpix},duration:11,resolution:'720p',aspectRatio:'16:9'})};
 await queue.submit({execute:async()=>[{affectedRows:1}]},job,
   {key:()=> 'key',submit:async()=>{submissions++;return {state:'rejected',error:{code:'INVALID_MEDIA',message:'Reference rejected'}};}});
 assert.equal(submissions,1);
 assert.equal(saved[2],null);
 assert.equal(saved[4].review,true);
 assert.equal(saved[4].diagnostic.errorCode,'INVALID_MEDIA');
 assert.equal(saved[4].operation.requestId,job.id);
});


test('OpenPix Flash D rejects sixteen images before submission and updates stale catalog limits',()=>{
 const {contract,buildMedia}=require('../src/openpix_catalog');
 const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
 const id='seedance-2.5-line-h',spec=contract(id);
 const saved=serializeProviderModel({id:1,provider:'openpix',provider_model_id:id,public_model_id:publicId(id),label:'Seedance',media_type:'video',enabled:1,available:1,options_json:JSON.stringify({adapterSupported:true,durations:spec.durations,resolutions:spec.resolutions,referenceCapabilities:{image:{max:30}},openpix:{...spec,images:30}})});
 assert.equal(publicVideoModel(saved).capabilities.image.max,10);
 const ref={url:'https://example.test/img.png',mimeType:'image/png'};
 assert.throws(()=>buildMedia(saved,30,Array(16).fill(ref)),/Too many image/);
 assert.equal(buildMedia(saved,30,Array(10).fill(ref)).length,10);
});


test('restored Flash D requires fixed pricing and correct key',()=>{
 const id='seedance-2.5-line-h';
 const {isRetiredModel}=require('../src/retired_models');
 const {contract,fixedFlashDPrice}=require('../src/openpix_catalog');
 assert.equal(isRetiredModel(publicId(id)),false);
 const entry={model_name:id,enable_groups:[SEEDANCE_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'tier("request", 2.50)'};
 const feed={success:true,group_ratio:{[SEEDANCE_GROUP]:1},data:[entry]};
 const keys={[SEEDANCE_GROUP]:{ids:new Set([id]),fingerprint:'fixture'}};
 const row=mediaModels(feed,keys,.1)[0];
 assert.equal(row.options.adapterSupported,true);
 assert.equal(fixedFlashDPrice(row.options),true);
 assert.equal(contract(id).defaultDuration,30);
 assert.equal(mediaModels(feed,{},.1)[0].options.adapterSupported,false);
 assert.equal(mediaModels({...feed,data:[{...entry,billing_expr:'unknown'}]},keys,.1)[0].options.adapterSupported,false);
});


test('OpenPix H3 restores only verified constant per-video prices and current group entitlement',async()=>{
 const {fixedH3Price}=require('../src/openpix_catalog');
 const {isRetiredModel}=require('../src/retired_models');
 const {serializeProviderModel}=require('../src/provider_models');
 const {quoteGateway}=require('../src/vercel_models');
 const id='MiniMax-H3',publicModelId=publicId(id);
 const entry={model_name:id,enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'tier("request", 0.30)'};
 const price={success:true,group_ratio:{[VIDEO_GROUP]:1},data:[entry]};
 const entitled={[VIDEO_GROUP]:{ids:new Set([id]),fingerprint:'fixture'}};
 const discovered=mediaModels(price,entitled,.1)[0];
 assert.equal(discovered.options.adapterSupported,true);
 assert.equal(isRetiredModel(publicModelId),false);
 const dbRow={id:1,provider:'openpix',provider_model_id:id,public_model_id:publicModelId,label:'MiniMax H3',media_type:'video',enabled:1,available:1,options_json:JSON.stringify(discovered.options)};
 const saved=serializeProviderModel(dbRow);
 assert.equal(saved.ready,true);
 assert.equal(fixedH3Price(saved),true);
 for(const [resolution,durations] of Object.entries(saved.openpix.resolutionDurations)){
   for(const duration of durations)assert.equal(quoteGateway(saved,{resolution,duration}).sourceUsd,.03);
 }
 assert.equal(mediaModels(price,{},.1)[0].options.adapterSupported,false);
 assert.equal(mediaModels(price,entitled,0)[0].options.adapterSupported,false);
 const metered={...price,data:[{...entry,billing_expr:'u("resolution") == "480p" ? tier("480p", u("seconds") * 0.23) : tier("720p", u("seconds") * 0.35)'}]};
 assert.equal(mediaModels(metered,entitled,.1)[0].options.adapterSupported,false);
 const bad={...discovered.options,pricing:{video_duration_prices:discovered.options.pricing.video_duration_prices.slice(1)}};
 assert.equal(serializeProviderModel({...dbRow,options_json:JSON.stringify(bad)}).ready,false);
 assert.equal(serializeProviderModel({...dbRow,price_override:JSON.stringify({perSecond:.1})}).ready,false);
});

test('Seedance 2.0 Fast D is a distinct 720p fixed-price route with image-only references',async()=>{
  const {FAST_LINE_D,contract,referenceCapabilities,buildMedia,fixedFastDPrice}=require('../src/openpix_catalog');
  const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
  const {selection,quoteGateway}=require('../src/vercel_models');
  const {isRetiredModel}=require('../src/retired_models');
  const id=FAST_LINE_D;
  assert.equal(id,'seedance-2.0-fast-line-h');
  assert.equal(isRetiredModel(publicId(id)),false);
  assert.equal(isRetiredModel(publicId('seedance-2.5-line-h')),false);
  const entry={model_name:id,enable_groups:[SEEDANCE_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'tier("request", 0.66)'};
  const feed={success:true,group_ratio:{[SEEDANCE_GROUP]:1},data:[entry]};
  const keys={[SEEDANCE_GROUP]:{ids:new Set([id]),fingerprint:'fixture'}};
  const row=mediaModels(feed,keys,.1)[0];
  assert.equal(row.options.adapterSupported,true);
  const db={id:1,provider:'openpix',provider_model_id:id,public_model_id:row.publicModelId,label:row.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(row.options)};
  const saved=serializeProviderModel(db),picker=publicVideoModel(saved);
  assert.equal(saved.ready,true);
  assert.equal(fixedFastDPrice(saved),true);
  assert.equal(picker.billingMode,'per_request');
  assert.deepEqual(saved.durations,Array.from({length:12},(_,i)=>i+4));
  assert.deepEqual(saved.resolutions,['720p']);
  assert.deepEqual(saved.aspectRatios,['16:9','9:16','1:1','4:3','3:4','21:9']);
  assert.equal(selection(saved,{}).duration,15);
  for(const duration of saved.durations)assert.equal(quoteGateway(saved,{duration,resolution:'720p'}).sourceUsd,.66*.1);
  assert.throws(()=>selection(saved,{duration:16}),/Unsupported duration/);
  assert.throws(()=>selection(saved,{resolution:'1080p'}),/Unsupported resolution/);
  const caps=referenceCapabilities(id);
  assert.equal(caps.textOnly,true);assert.equal(caps.image.max,9);assert.equal(caps.video.max,0);assert.equal(caps.audio.max,0);
  const ref={url:'https://example.test/image.png',mimeType:'image/png'};
  assert.equal(buildMedia(saved,15,Array(9).fill(ref)).length,9);
  assert.throws(()=>buildMedia(saved,15,Array(10).fill(ref)),/Too many image/);
  assert.throws(()=>buildMedia(saved,15,[{...ref,mimeType:'video/mp4'}]),/Too many video/);
  assert.throws(()=>buildMedia(saved,15,[{...ref,mimeType:'audio/wav'}]),/Too many audio/);
  assert.throws(()=>buildMedia(saved,15,[{...ref,role:'first_frame'}]),/Invalid reference media role/);
  let body;const client=new OpenPixClient({},{fetchImpl:async(url,opts)=>{body=JSON.parse(opts.body);return Response.json({remote_id:'task'});}});
  await client.submit('receipt',saved,{prompt:'test',duration:15,resolution:'720p',aspectRatio:'21:9'},[ref],'test');
  assert.deepEqual(body,{model:id,prompt:'test',duration:15,resolution:'720p',aspect_ratio:'21:9',media:[{role:'reference_image',url:ref.url}]});
  await client.submit('receipt-text',saved,{prompt:'test',duration:4,resolution:'720p',aspectRatio:'16:9'},[],'test');
  assert.equal('media' in body,false);assert.equal('generate_audio' in body,false);
  assert.equal(mediaModels(feed,{},.1)[0].options.adapterSupported,false);
  assert.equal(mediaModels(feed,keys,0)[0].options.adapterSupported,false);
  const metered={...feed,data:[{...entry,billing_expr:'u("resolution") == "480p" ? tier("480p", u("seconds") * 0.23) : tier("720p", u("seconds") * 0.35)'}]};
  assert.equal(mediaModels(metered,keys,.1)[0].options.adapterSupported,false);
  const bad={...row.options,pricing:{video_duration_prices:row.options.pricing.video_duration_prices.slice(1)}};
  assert.equal(serializeProviderModel({...db,options_json:JSON.stringify(bad)}).ready,false);
  assert.equal(serializeProviderModel({...db,price_override:JSON.stringify({perSecond:.1})}).ready,false);
});

test('OpenPix Mini E uses its separate discount group and constant pricing with a combined AV limit',async()=>{
 const {MINI_LINE_E,DISCOUNT_GROUP,referenceCapabilities,buildMedia,fixedMiniEPrice}=require('../src/openpix_catalog');
 const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
 const {quoteGateway,selection}=require('../src/vercel_models');
 const {fingerprint}=require('../src/provider/openpix');
 const id=MINI_LINE_E,entry={model_name:id,enable_groups:[DISCOUNT_GROUP],supported_endpoint_types:['openai-video'],billing_expr:'tier("request", 0.50)'};
 const feed={success:true,group_ratio:{[DISCOUNT_GROUP]:1},data:[entry]};
 const keys={[DISCOUNT_GROUP]:{ids:new Set([id]),fingerprint:fingerprint('discount-fixture')}};
 const row=mediaModels(feed,keys,.1)[0];
 assert.equal(row.options.adapterSupported,true);
 assert.equal(row.options.openpix.group,DISCOUNT_GROUP);
 assert.equal(mediaModels(feed,{[SEEDANCE_GROUP]:keys[DISCOUNT_GROUP]},.1)[0].options.adapterSupported,false);
 assert.equal(mediaModels({...feed,group_ratio:{[DISCOUNT_GROUP]:2}},keys,.1)[0].options.adapterSupported,false);
 const db={id:1,provider:'openpix',provider_model_id:id,public_model_id:row.publicModelId,label:row.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(row.options)};
 const saved=serializeProviderModel(db);
 assert.equal(saved.ready,true);assert.equal(fixedMiniEPrice(saved),true);
 assert.equal(publicVideoModel(saved).billingMode,'per_request');
 assert.equal(publicVideoModel(saved).capabilities.videoAudioMax,3);
 assert.equal(selection(saved,{}).duration,15);
 for(const duration of saved.durations)assert.equal(quoteGateway(saved,{duration,resolution:'720p'}).sourceUsd,.05);
 const caps=referenceCapabilities(id);assert.equal(caps.image.max,9);assert.equal(caps.video.max,3);assert.equal(caps.audio.max,3);assert.equal(caps.videoAudioMax,3);
 const refs=['image/png','video/mp4','audio/wav'].map((mimeType,i)=>({mimeType,url:'https://example.test/'+i}));
 assert.equal(buildMedia(saved,15,[...Array(9).fill(refs[0]),refs[1],refs[2],refs[2]]).length,12);
 assert.throws(()=>buildMedia(saved,15,[refs[1],refs[1],refs[2],refs[2]]),/combined video and audio/);
 const calls=[];const client=new OpenPixClient({openpixDiscountKey:'discount-fixture',openpixUsdPerCredit:.1},{fetchImpl:async(url,opts)=>{calls.push({url,opts});return Response.json(url.endsWith('/api/pricing')?feed:url.endsWith('/v1/models')?{data:[{id}]}:{remote_id:'task'});}});
 const discovered=(await client.models())[0];assert.equal(discovered.options.adapterSupported,true);
 assert.equal(client.key(discovered.options.openpix),'discount-fixture');
 await client.submit('receipt',saved,{duration:15,resolution:'720p',aspectRatio:'16:9',prompt:'test'},refs,client.key(saved.openpix));
 assert.deepEqual(JSON.parse(calls[2].opts.body).media,refs.map((r,i)=>({role:['reference_image','reference_video','reference_audio'][i],url:r.url})));
 assert.equal(calls[1].opts.headers.authorization,'Bearer discount-fixture');
 assert.equal(calls[2].opts.headers.authorization,'Bearer discount-fixture');
 const bad={...row.options,pricing:{video_duration_prices:row.options.pricing.video_duration_prices.slice(1)}};
 assert.equal(serializeProviderModel({...db,options_json:JSON.stringify(bad)}).ready,false);
});

test('December precharge receipt separates the payment reason from final billing confirmation',async()=>{
  const {receiptDiagnostic,paymentReceiptRejected}=require('../src/provider/openpix');
  const precharge={state:'rejected',receipt_status:'not_submitted',error_code:'submission_failed',
    reason_code:'precharge_failed',message:'预扣额度失败，请核对账户余额和密钥可用额度。',next_action:'new_request'};
  const diagnostic=receiptDiagnostic(precharge);
  assert.equal(diagnostic.reasonCode,'precharge_failed');
  assert.equal(diagnostic.errorCode,'submission_failed');
  assert.equal(diagnostic.billingStatus,null);
  assert.equal(paymentReceiptRejected(precharge),false,'reason alone does not prove billing');
  assert.equal(paymentReceiptRejected({state:'rejected',message:precharge.message}),false);
  assert.equal(paymentReceiptRejected({...precharge,billing_status:'not_charged'}),true);
  assert.equal(paymentReceiptRejected({...precharge,billing_status:'refunded'}),true);
  assert.equal(paymentReceiptRejected({...precharge,billing_status:'charged'}),false);
  assert.equal(paymentReceiptRejected({...precharge,billing_status:'not_charged',task_id:'original-task'}),false);
  assert.equal(paymentReceiptRejected({...precharge,billing_status:'not_charged',next_action:'check_receipt'}),false);
  const client=new OpenPixClient({},{fetchImpl:async()=>Response.json({...precharge,billing_status:'not_charged'},{status:400})});
  await assert.rejects(client.request('/v2/videos/requests/original-request','key',{}),error=>error.paymentRejected&&error.billingStatus==='not_charged');
});

test('existing reviewed OpenPix jobs refund only after the original receipt confirms no charge',async()=>{
  const {OpenPixQueue}=require('../src/openpix_queue');
  const {receiptDiagnostic}=require('../src/provider/openpix');
  const receipt={state:'rejected',receipt_status:'not_submitted',reason_code:'precharge_failed',
    message:'预扣额度失败，请核对账户余额和密钥可用额度。',next_action:'new_request'};
  let payload=receipt,refunds=[],logs=[],reads=0;
  const queue=new OpenPixQueue({refund:async(...args)=>{refunds.push(args);return true;}});
  queue.log=(...args)=>logs.push(args);
  const op={requestId:'original-request',group:'video',credential:'fingerprint',submissionFailure:receiptDiagnostic(receipt)};
  const job={id:'original-request',status:'submission_review',provider_operation:JSON.stringify(op)};
  const db={execute:async()=>[{affectedRows:1}]};
  const client={key:()=> 'key',receipt:async()=>{reads++;return payload;}};
  await queue.pollJob(db,client,job);
  assert.equal(refunds.length,0);
  assert.equal(logs.length,0,'unchanged rejected receipt does not flood the Activity log');
  payload={...receipt,billing_status:'not_charged'};
  await queue.pollJob(db,client,job);
  assert.equal(reads,2);
  assert.equal(refunds.length,1);
  assert.match(refunds[0][2],/Backend payment failure/);
  assert.equal(refunds[0][4].when({status:'submission_review',refunded_at:null,provider_job_id:'original-task'}),false);
});

test('Kling Flash refunds final invalid_spec receipts once on submit and review, including HTTP errors',async()=>{
  const {OpenPixQueue}=require('../src/openpix_queue');
  const row=mediaModels(rows,accounts,.1).find(m=>m.providerModelId==='kling-v4.0-flash');
  const receipt={request_id:'original-request',state:'rejected',receipt_status:'rejected',
    error_code:'submission_rejected',reason_code:'invalid_spec',billing_status:'refunded',next_action:'new_request'};
  for(const status of [200,422]){
    let payload=receipt;
    const client=new OpenPixClient({},{fetchImpl:async()=>Response.json(payload,{status})});
    client.key=()=> 'key';
    const job={id:receipt.request_id,status:'submission_review',model:row.publicModelId,provider_cost:1,prompt:'Boat',
      provider_operation:JSON.stringify({requestId:receipt.request_id}),
      generation_options:JSON.stringify({model:{providerModelId:row.providerModelId,openpix:row.options.openpix},duration:11,resolution:'720p',aspectRatio:'16:9'})};
    const db={execute:async()=>[{affectedRows:1}]};
    let count=0,locked={...job};
    const queue=new OpenPixQueue({getModel:async()=>({ready:true,providerModelId:row.providerModelId,openpix:row.options.openpix}),
      refund:async(id,state,message,cost,{when})=>{
        if(!when(locked))return false;
        assert.equal(id,job.id);
        assert.equal(state,'failed');
        assert.equal(cost,0);
        assert.match(message,/Credits were refunded/);
        assert.doesNotMatch(message,/openpix/i);
        locked.refunded_at=new Date();
        count++;
        return true;
      }});
    queue.models=async()=>[row];
    queue.references=async()=>[{url:'https://example.test/image.jpg',mimeType:'image/jpeg'}];
    queue.log=()=>{};
    await queue.submit(db,{...job,status:'submitting'},client);
    assert.equal(count,1);
    locked={...job};
    await queue.pollJob(db,client,job);
    await queue.pollJob(db,client,job);
    assert.equal(count,2);
    locked={...job,provider_job_id:'late-task'};
    await queue.pollJob(db,client,job);
    assert.equal(count,2);
    if(status===200){
      locked={...job};
      for(const change of [{billing_status:null},{billing_status:'charged'},{state:'unknown'},
        {receipt_status:'accepted'},{next_action:'check_receipt'},{request_id:'different'}]){
        payload={...receipt,...change};
        await queue.pollJob(db,client,job);
      }
      assert.equal(count,2);
      payload={data:{...receipt,billing_status:'not_charged',receipt_status:'not_submitted'}};
      await queue.pollJob(db,client,job);
      assert.equal(count,3);
    }
  }
});
