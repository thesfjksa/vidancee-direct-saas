'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const nov=require('../src/novai');
const {NovaiQueue}=require('../src/novai_queue');
const s={novaiEnabled:true,novaiApiKey:'test-key',novaiUsdPerCredit:0.001};
const opts={model:nov.id,duration:30,resolution:'720p',aspectRatio:'16:9',prompt:'test'};
test('only documented payload fields, reference roles and 720p original output',()=>{
  const o={...opts,model:{providerModelId:nov.upstream}};
  assert.deepEqual(nov.payload(o),{model:nov.upstream,server:'sv28',prompt:'test',mode:'t2v',duration:'30',aspect_ratio:'16:9',audio:'sound',upscale4k:'goc'});
  assert.equal(nov.payload(o,[{role:'start_image',mimeType:'image/jpeg',url:'https://example.com/a.jpg'}]).mode,'i2v');
  assert.deepEqual(nov.payload(o,[{role:'video_references',mimeType:'video/mp4',url:'https://example.com/a.mp4'}]).ref_video_urls,['https://example.com/a.mp4']);
  assert.throws(()=>nov.payload(o,[{role:'end_image',mimeType:'image/jpeg',url:'https://example.com/a.jpg'}]));
});
test('estimate guard precedes durable dispatch and one submission; receipt is persisted',async t=>{
  const requests=[],events=[];
  let estimate=451;
  t.mock.method(global,'fetch',async(url,req)=>{
    requests.push([url,req]); const data=url.endsWith('/estimate')?{cost:estimate,currency:'VND',server_id:'sv28',canonical_model:nov.upstream}:{id:'receipt-123'};
    return new Response(JSON.stringify(data));
  });
  const queue=new NovaiQueue({getSettings:async()=>s});
  queue.references=async()=>[];
  queue.saveVideoReceipt=async(db,job,id)=>events.push(id);
  const db={execute:async()=>{events.push('dispatch');return [{affectedRows:1}];}};
  const job={id:'job-1',prompt:'test',generation_options:JSON.stringify({...opts,sourceUsd:.45,model:{providerModelId:nov.upstream}})};
  await assert.rejects(queue.submit(db,job,s.novaiApiKey),/price could not be verified/);
  assert.equal(requests.length,1);assert.deepEqual(events,[]);
  estimate=440;await queue.submit(db,job,s.novaiApiKey);
  assert.deepEqual(events,['dispatch','receipt-123']);assert.equal(requests.length,3);
  assert.equal(requests[2][1].headers['Idempotency-Key'],'job-1');assert.equal(requests[2][1].headers['X-API-Key'],'test-key');
});
test('failed provider job refunds without resubmission',async t=>{
  t.mock.method(global,'fetch',async(url,req)=>{assert.equal(req.method,'GET');return new Response(JSON.stringify({status:'failed',error:'failed'}));});
  let refund;const q=new NovaiQueue({refund:async(...args)=>{refund=args;}});
  await q.pollJob({},s.novaiApiKey,{id:'job',provider_job_id:'receipt'});
  assert.equal(refund[0],'job');assert.equal(refund[1],'failed');
});

test('completed NOV receipt follows storage redirect and delivers original video without a new charge',async t=>{
  const https=require('node:https'),dns=require('node:dns'),{Readable}=require('node:stream'),{EventEmitter}=require('node:events');
  const bytes=Buffer.from('0000000866747970000000086d6f6f76000000096d6461742a','hex');
  const apiCalls=[],downloads=[];
  t.mock.method(global,'fetch',async(url,req)=>{
    apiCalls.push([url,req.method]);
    return Response.json({status:'succeeded',output:{files:[{type:'video',url:'https://nov.ai.vn/uploads/video.mp4'}]}});
  });
  t.mock.method(dns,'lookup',(_host,_opts,cb)=>cb(null,[{address:'8.8.8.8',family:4}]));
  t.mock.method(https,'get',(url,opts,cb)=>{
    const request=new EventEmitter();
    downloads.push(url.href);
    assert.equal(opts.headers.Authorization,undefined);
    assert.equal(opts.headers['X-API-Key'],undefined);
    opts.lookup(url.hostname,{},(err,address)=>{
      if(err)return queueMicrotask(()=>request.emit('error',err));
      assert.equal(address,'8.8.8.8');
      const redirect=url.hostname==='nov.ai.vn';
      const response=Readable.from(redirect?[]:[bytes]);
      response.statusCode=redirect?302:200;
      response.headers=redirect?{location:'https://cdn.example.test/signed.mp4?signature=example'}:{'content-length':String(bytes.length)};
      queueMicrotask(()=>cb(response));
    });
    return request;
  });
  const q=new NovaiQueue({refund:async()=>assert.fail('unexpected refund')});
  let completed=0,output;
  q.complete=async(_db,job,file)=>{
    completed++;output=file;assert.equal(job.id,'original');
    assert.equal(file.mimeType,'video/mp4');assert.deepEqual(await file.readChunk(0,bytes.length),bytes);
  };
  await q.pollJob({},s.novaiApiKey,{id:'original',provider_job_id:'receipt'});
  assert.equal(completed,1);
  assert.deepEqual(apiCalls,[['https://nov.ai.vn/api/v1/generations/receipt','GET']]);
  assert.deepEqual(downloads,['https://nov.ai.vn/uploads/video.mp4','https://cdn.example.test/signed.mp4?signature=example']);
  await assert.rejects(output.readChunk(0,1));
});
test('NOV result redirect to a private address is rejected without completing or refunding',async t=>{
  const https=require('node:https'),dns=require('node:dns'),{Readable}=require('node:stream'),{EventEmitter}=require('node:events');
  t.mock.method(global,'fetch',async()=>Response.json({status:'succeeded',output:{files:[{type:'video',url:'https://nov.ai.vn/out.mp4'}]}}));
  t.mock.method(dns,'lookup',(host,_opts,cb)=>cb(null,[{address:host==='nov.ai.vn'?'8.8.8.8':'127.0.0.1',family:4}]));
  let opened=0;
  t.mock.method(https,'get',(url,opts,cb)=>{
    const request=new EventEmitter();
    opts.lookup(url.hostname,{},err=>queueMicrotask(()=>{
      if(err)return request.emit('error',err);
      opened++;
      const response=Readable.from([]);
      response.statusCode=302;response.headers={location:'https://private.example.test/out.mp4'};
      cb(response);
    }));
    return request;
  });
  const q=new NovaiQueue({refund:async()=>assert.fail('unexpected refund')});
  q.complete=async()=>assert.fail('unexpected completion');
  await assert.rejects(q.pollJob({},s.novaiApiKey,{id:'original',provider_job_id:'receipt'}),/private address/);
  assert.equal(opened,1);
});

test('known 409 submission rejection refunds rather than holds an ambiguous operation; unknown 409 remains reviewable',async t=>{
  let code='server_maintenance';
  t.mock.method(global,'fetch',async(url,req)=>url.endsWith('/estimate')
    ?Response.json({cost:440,currency:'VND',server_id:'sv28',canonical_model:nov.upstream})
    :Response.json({code,message:'private error'},{status:409}));
  const q=new NovaiQueue({getSettings:async()=>s});q.references=async()=>[];
  let receipt;
  q.saveVideoReceipt=async(_db,_job,id,_waiting,opts)=>{receipt={id,...opts};};
  const db={execute:async()=>[{affectedRows:1}]};
  const job={id:'conflict',model:nov.id,generation_options:JSON.stringify({...opts,sourceUsd:.45,model:{providerModelId:nov.upstream}})};
  await q.submit(db,job,s.novaiApiKey);
  assert.equal(receipt.id,null);assert.deepEqual(receipt.rejection,{kind:'request',httpStatus:409});
  assert.equal(receipt.diagnostic.code,'server_maintenance');
  code='unknown_conflict';
  await q.submit(db,job,s.novaiApiKey);
  assert.equal(receipt.rejection,null);assert.equal(receipt.review,true);
});
test('Channel 1 frames cannot be combined with audio references',()=>{
  const o={...opts,duration:10,model:{providerModelId:nov.channelUpstream}};
  assert.throws(()=>nov.payload(o,[{role:'start_image',mimeType:'image/jpeg',url:'https://example.com/start.jpg'},{role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/voice.mp3'}]),/optional end frame/);
});

const economy=require('../src/novai_economy');
const settings={...s,allowProviderCharges:true};
const autoOpts={...opts,model:economy.ID,duration:17};
function mockProvider(t,{maintenance=[],prices={},submit=()=>Response.json({id:'receipt'}),poll=null}={}){
  const calls=[];
  t.mock.method(global,'fetch',async(url,req)=>{
    const path=url.split('/api/v1/')[1];
    if(path.startsWith('models/')){
      const family=decodeURIComponent(path.split('/')[1]);
      return Response.json({servers:[...economy.ROUTES.filter(r=>r.model===family).map(r=>({model_id:r.packageId,server_id:r.server,enabled:true,status:maintenance.includes(r.id)?'maintenance':'active',server_status:maintenance.includes(r.id)?'maintenance':'healthy'})),{model_id:'expensive',server_id:'sv49',enabled:true,status:'active',server_status:'healthy'}]});
    }
    if(req.method==='GET')return Response.json(poll||{status:'processing'});
    const body=JSON.parse(req.body),route=economy.ROUTES.find(r=>r.model===body.model&&r.server===body.server);
    assert.ok(route,'never dispatch to a non-allowlisted package');
    calls.push({path,body,headers:req.headers});
    if(path==='generations/estimate')return Response.json({cost:prices[route.id]??({sv28:250,sv59:280,sv58:400,sv62:450,'sv62-pro':500})[route.id],currency:'CREDITS',server_id:route.server,canonical_model:route.model,model:route.packageId});
    return submit(route);
  });
  return calls;
}
test('single unified public entry: maintenance skipped, exact 17s quote covers fallback routes',async t=>{
  const calls=mockProvider(t,{maintenance:['sv28']});
  await assert.rejects(nov.catalog({...s,novaiApiKey:''}));
  const {video}=await nov.catalog(s);assert.equal(video.length,2);assert.equal(video[0].id,nov.exclusiveId);assert.equal(video[0].label,'Exclusive Video');assert.equal(video[0].novLivePricing,true);assert.equal(nov.isModel(economy.ID),false);
  assert.equal(nov.isModel(nov.id),false);assert.equal(nov.isModel(nov.channelId),false);
  const {quote}=await nov.quoteEconomy(s,{...autoOpts,previewNovReferences:{imageRoles:['image_references'],videoCount:0,audioCount:1}},true);
  assert.equal(quote.sourceUsd,.4);
  assert.deepEqual(calls.map(c=>c.body.server).sort(),['sv58','sv59']);
  assert.ok(calls.every(c=>c.body.image_urls.length===1&&c.body.audio_urls.length===1));
});
test('economy worker starts cheapest compatible route, requeues definitive maintenance rejection, then selects another with distinct idempotency key',async t=>{
  const calls=mockProvider(t,{submit:r=>r.id==='sv28'?Response.json({code:'server_maintenance'},{status:409}):Response.json({id:'receipt'})});
  const q=new NovaiQueue({getSettings:async()=>settings});q.references=async()=>[];
  const job={id:'auto-job',model:economy.ID,prompt:'test',generation_options:JSON.stringify({...autoOpts,sourceUsd:.4,model:{providerModelId:economy.UPSTREAM}})};
  let queued,receipt;
  const db={execute:async(sql,args)=>{if(sql.includes("status='queued'"))queued=args[0];return [{affectedRows:1}];}};
  q.saveVideoReceipt=async(_db,_job,id)=>{receipt=id;};
  await q.submit(db,job,s.novaiApiKey);
  assert.deepEqual(JSON.parse(queued).novTried,['sv28']);
  await q.submit(db,{...job,generation_options:queued},s.novaiApiKey);
  assert.equal(receipt,'receipt');
  assert.deepEqual(calls.filter(c=>c.path==='generations').map(c=>[c.body.server,c.headers['Idempotency-Key']]),[['sv28','auto-job-sv28'],['sv59','auto-job-sv59']]);
});
test('confirmed terminal provider refund retries; unconfirmed refund or moderation never retries',async t=>{
  const operation=JSON.stringify({model:'muse-video',server:'sv59',route:'sv59'});
  const job={id:'auto-job',model:economy.ID,prompt:'test',provider_job_id:'receipt',provider_operation:operation,generation_options:JSON.stringify({...autoOpts,sourceUsd:.4,model:{providerModelId:economy.UPSTREAM}})};
  let task={status:'failed',refunded:true,error:'internal server error'},queued=0,refunds=0;
  t.mock.method(global,'fetch',async()=>Response.json(task));
  const q=new NovaiQueue({getSettings:async()=>settings,refund:async()=>refunds++});
  const db={execute:async(sql,args)=>{queued++;assert.deepEqual(JSON.parse(args[0]).novTried,['sv59']);assert.equal(args.at(-1),'receipt');return [{affectedRows:1}];}};
  await q.pollJob(db,s.novaiApiKey,job);
  task={...task,refunded:false};await q.pollJob(db,s.novaiApiKey,job);
  task={...task,refunded:true,error:'content policy violation'};await q.pollJob(db,s.novaiApiKey,job);
  assert.equal(queued,1);assert.equal(refunds,2);
});
test('ambiguous dispatch is not retried, and a higher price never dispatches',async t=>{
  const calls=mockProvider(t,{submit:()=>Response.json({message:'unknown'},{status:503})});
  const job={id:'auto-job',model:economy.ID,prompt:'test',generation_options:JSON.stringify({...autoOpts,sourceUsd:.4,model:{providerModelId:economy.UPSTREAM}})};
  const q=new NovaiQueue({getSettings:async()=>settings});q.references=async()=>[];
  let receipt;
  q.saveVideoReceipt=async(_db,_job,id,_waiting,opts)=>{receipt={id,...opts};};
  const db={execute:async(sql)=>{assert.doesNotMatch(sql,/status='queued'/);return [{affectedRows:1}];}};
  await q.submit(db,job,s.novaiApiKey);assert.equal(receipt.review,true);assert.equal(receipt.rejection,null);
  const cheaper=JSON.parse(job.generation_options);cheaper.sourceUsd=.1;
  await assert.rejects(q.submit(db,{...job,generation_options:JSON.stringify(cheaper)},s.novaiApiKey),/No compatible low-price/);
  assert.equal(calls.filter(c=>c.path==='generations').length,1);
});
test('successful economy generation returns unused reserved credits atomically',async t=>{
  const module=require('../src/video_outputs');
  t.mock.method(module,'saveVideoOutput',async()=> 'db:video');
  const writes=[];let committed=0;
  const conn={beginTransaction:async()=>{},rollback:async()=>assert.fail('unexpected rollback'),release(){},commit:async()=>committed++,
    execute:async(sql,args)=>{
      if(sql.startsWith('SELECT'))return [[{status:'processing',user_id:42,credits_cost:2822.4,provider_cost:.25,provider_job_id:'receipt',generation_options:JSON.stringify({novPriceRate:1.05})}]];
      writes.push({sql,args});return [{affectedRows:1}];
    }};
  const q=new NovaiQueue();q.log=()=>{};
  await q.complete({getConnection:async()=>conn},{id:'test',model:economy.ID,provider_job_id:'receipt'},{});
  assert.equal(committed,1);
  assert.deepEqual(writes[0].args,[1058.4,42]);
  assert.match(writes[1].sql,/credit_transactions/);
  assert.deepEqual(writes[2].args,[1764,.25,'db:video','test']);
});

test('SV47 exclusive remains available, variable duration and 720p/1080p with live pricing',async t=>{
  let cost=510;const calls=[];
  t.mock.method(global,'fetch',async(url,req)=>{const body=JSON.parse(req.body);calls.push(body);return Response.json({cost,currency:'CREDIT',server_id:'sv47',model:'muse-video-v3'});});
  const input={model:nov.exclusiveId,duration:10,resolution:'720p',aspectRatio:'9:16',prompt:'test'};
  assert.equal(nov.isModel(nov.exclusiveId),true);
  assert.deepEqual(nov.payload(input),{model:'muse-video-v3',server:'sv47',mode:'t2v',prompt:'test',duration:10,aspect_ratio:'9:16',upscale4k:'goc'});
  const {quote}=await nov.quote(s,input,true);assert.equal(quote.sourceUsd,.510);
  cost=1530;assert.equal((await nov.quote(s,{...input,duration:24},true)).quote.sourceUsd,1.53);
  assert.equal(calls.at(-1).duration,24);
  await assert.rejects(nov.quote(s,{...input,duration:25},true),/duration/);
  cost=800;assert.equal((await nov.quote(s,{...input,resolution:'1080p'},true)).quote.sourceUsd,.8);assert.equal(calls.at(-1).upscale4k,'1080p');
  await assert.rejects(nov.quote(s,{...input,resolution:'4k'},true),/resolution/);
  const ref={role:'image_references',mimeType:'image/jpeg',url:'https://example.com/ref.jpg'};
  assert.equal(nov.payload(input,[ref]).mode,'ref');
  assert.equal(nov.payload(input,[{...ref,role:'start_image'}]).mode,'i2v');
  assert.equal(nov.payload(input,[{...ref,role:'start_image'},{...ref,role:'end_image'}]).mode,'start-end');
  assert.equal(nov.payload(input,[ref,{role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/a.mp3'}]).audio_url,'https://example.com/a.mp3');
  assert.throws(()=>nov.payload(input,Array(21).fill(ref)));
  assert.throws(()=>nov.payload(input,[{role:'video_references',mimeType:'video/mp4',url:'https://example.com/test.mp4'}]));
  cost=10001;await assert.rejects(nov.quote(s,input,true),/price could not be verified/);
});
test('SV47 worker rejects cost increase above reviewed reservation and dispatches once at verified price',async t=>{
  let cost=511;const calls=[];t.mock.method(global,'fetch',async(url,req)=>{const body=JSON.parse(req.body);calls.push({body,headers:req.headers});
    return Response.json(url.endsWith('/estimate')?{cost,currency:'CREDIT',server_id:'sv47',model:'muse-video-v3'}:{id:'sv47-receipt'});});
  const q=new NovaiQueue({getSettings:async()=>s});q.references=async()=>[];let receipt;
  q.saveVideoReceipt=async(db,job,id)=>receipt=id;
  const job={id:'sv47-job',model:nov.exclusiveId,prompt:'test',generation_options:JSON.stringify({duration:10,resolution:'720p',aspectRatio:'16:9',sourceUsd:.510,model:{providerModelId:nov.exclusiveUpstream}})};
  const db={execute:async()=>[{affectedRows:1}]};
  await assert.rejects(q.submit(db,job,s.novaiApiKey),/price could not be verified/);assert.equal(calls.length,1);
  cost=510;await q.submit(db,job,s.novaiApiKey);
  assert.equal(receipt,'sv47-receipt');assert.equal(calls.length,3);assert.deepEqual(calls[1].body,calls[2].body);assert.equal(calls[2].headers['Idempotency-Key'],'sv47-job');
});

test('SV47 enhanced dispatch verifies both the full quote and native fallback price',async t=>{
  const calls=[];t.mock.method(global,'fetch',async(url,req)=>{const body=JSON.parse(req.body);calls.push({url,body});return Response.json(url.endsWith('/estimate')?{cost:body.upscale4k==='1080p'?800:512,currency:'CREDIT',server_id:'sv47',model:'muse-video-v3'}:{id:'hd-receipt'});});
  const q=new NovaiQueue({getSettings:async()=>s});q.references=async()=>[];let operation;
  q.saveVideoReceipt=async(db,job,id,a,opts)=>{assert.equal(id,'hd-receipt');operation=opts.operation;};
  const job={id:'hd',model:nov.exclusiveId,prompt:'test',generation_options:JSON.stringify({duration:10,resolution:'1080p',aspectRatio:'16:9',sourceUsd:.8,model:{providerModelId:nov.exclusiveUpstream}})};
  await q.submit({execute:async()=>[{affectedRows:1}]},job,s.novaiApiKey);
  assert.deepEqual(calls.map(c=>c.body.upscale4k),['1080p','goc','1080p']);assert.equal(operation.targetResolution,'1080p');assert.equal(operation.baseUsd,.512);
});
test('SV47 fallback delivers original and refunds enhancement credits atomically',async t=>{
  t.mock.method(require('../src/video_outputs'),'saveVideoOutput',async()=> 'db:video');
  const writes=[];let committed=0;
  const conn={beginTransaction:async()=>{},rollback:async()=>assert.fail('unexpected rollback'),release(){},commit:async()=>committed++,execute:async(sql,args)=>{
    if(sql.startsWith('SELECT'))return [[{status:'processing',user_id:42,credits_cost:2822.4,provider_cost:.4,provider_job_id:'receipt',generation_options:JSON.stringify({novPriceRate:1.05})}]];
    writes.push({sql,args});return [{affectedRows:1}];
  }};
  const q=new NovaiQueue();q.log=()=>{};
  await q.complete({getConnection:async()=>conn},{id:'test',model:nov.exclusiveId,provider_job_id:'receipt',novEnhanced:false,novFinalUsd:.25},{});
  assert.equal(committed,1);assert.deepEqual(writes[0].args,[1058.4,42]);assert.match(writes[2].sql,/resolution='720p'/);assert.equal(writes[2].args[0],1764);
});

test('Cinema 4 exposes exactly eight live-priced SV4 choices and preserves reference order',async t=>{
  const cinema=(await nov.catalog(s)).video.find(m=>m.id===nov.cinemaId);
  assert.equal(cinema.label,'Cinema 4');
  assert.equal(cinema.promptMaxChars,50000);
  assert.deepEqual(cinema.resolutions.map(r=>r.id),['720p','1080p']);
  assert.equal(require('../src/retired_models').isRetiredModel({provider:'novai',id:cinema.id}),false);
  assert.equal(require('../src/retired_providers').safelyUnsent({provider:'novai',model:cinema.id,status:'queued'}),false);
  const input={...opts,model:cinema.id};
  let last,server='sv4';
  t.mock.method(global,'fetch',async(url,req)=>{
    assert.ok(url.endsWith('/estimate'));
    last=JSON.parse(req.body);
    const cost=(last.resolution==='720p'?[225,450]:[293,585])[Number(last.duration)>=20?1:0];
    return Response.json({cost,server_id:server,canonical_model:'cinema-video-5-20s',currency:'CREDIT'});
  });
  for(const r of cinema.resolutions){
    assert.deepEqual(r.durations.map(d=>d.seconds),[10,15,20,30]);
    for(const {seconds:duration} of r.durations){
      const resolution=r.id;
      const {quote}=await nov.quote(s,{...input,duration,resolution},true);
      assert.deepEqual(last,{model:'cinema-video-5-20s',server:'sv4',resolution,duration:String(duration),aspect_ratio:'16:9',prompt:'Price estimate'});
      assert.equal(quote.sourceUsd,(duration<=15?(resolution==='720p'?225:293):(resolution==='720p'?450:585))*s.novaiUsdPerCredit);
    }
  }
  const refs=['a','b','c','d'].map(url=>({mimeType:'image/png',role:'image_references',url}));
  assert.deepEqual(nov.payload(input,refs).image_urls,['a','b','c','d']);
  assert.throws(()=>nov.payload(input,[...refs,refs[0]]));
  assert.equal(nov.payload(input,[{...refs[0],role:'start_image'},{...refs[1],role:'end_image'}]).end_image_url,'b');
  await assert.rejects(nov.quote(s,{...input,duration:25},true),/duration/);
  await assert.rejects(nov.quote(s,{...input,resolution:'2k-upscale'},true),/resolution/);
  server='sv47';await assert.rejects(nov.quote(s,input,true),/price could not be verified/);
});
test('Cinema 4 worker dispatches the verified SV4 resolution directly',async t=>{
  const calls=[];
  t.mock.method(global,'fetch',async(url,req)=>{
    calls.push(JSON.parse(req.body));
    return Response.json(url.endsWith('/estimate')?{cost:585,currency:'CREDIT',server_id:'sv4',model:nov.cinemaUpstream}:{id:'sv4-receipt'});
  });
  const q=new NovaiQueue({getSettings:async()=>s});q.references=async()=>[];
  assert.match(q.queuedSql(),/cinema_video_sv4/);
  let receipt;q.saveVideoReceipt=async(db,job,id)=>receipt=id;
  const job={id:'sv4-job',model:nov.cinemaId,prompt:'test',generation_options:JSON.stringify({duration:30,resolution:'1080p',aspectRatio:'16:9',sourceUsd:.585,model:{providerModelId:nov.cinemaUpstream}})};
  await q.submit({execute:async()=>[{affectedRows:1}]},job,s.novaiApiKey);
  assert.equal(receipt,'sv4-receipt');assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[1].resolution,'1080p');assert.equal(calls[1].upscale4k,undefined);
});
