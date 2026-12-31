'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const nov=require('../src/novai');
const {NovaiQueue}=require('../src/novai_queue');
const s={novaiEnabled:true,novaiApiKey:'test-key',novaiUsdPerCredit:0.001};
const opts={model:nov.id,duration:30,resolution:'720p',aspectRatio:'16:9',prompt:'test'};
test('SV28 is independently gated and exposes all integer durations at 720p',async t=>{
  t.mock.method(global,'fetch',async(url)=>{assert.ok(url.endsWith('/estimate'));return Response.json({cost:440,currency:'VND',server_id:'sv28',canonical_model:nov.upstream});});
  await assert.rejects(nov.catalog({...s,novaiApiKey:''}));
  const {video:[m]}=await nov.catalog(s);
  assert.deepEqual(m.durations.map(d=>d.seconds),Array.from({length:28},(_,i)=>i+3));
  assert.equal(m.billingMode,'per_second');assert.deepEqual(m.resolutions.map(r=>r.id),['720p']);
  assert.doesNotMatch(JSON.stringify(m),/novai|test-key|per-second.*server/);
  const {quote}=await nov.quote(s,opts,true);assert.ok(Math.abs(quote.sourceUsd-.45)<1e-9);assert.equal(quote.cost,3024);
  await assert.rejects(nov.quote(s,{...opts,duration:31},true));
});
test('only documented payload fields, reference roles and 720p original output',()=>{
  const o={...opts,model:{providerModelId:nov.upstream}};
  assert.deepEqual(nov.payload(o),{model:nov.upstream,server:'sv28',prompt:'test',mode:'t2v',duration:'30',aspect_ratio:'16:9',audio:'sound',upscale4k:'goc'});
  assert.equal(nov.payload(o,[{role:'start_image',mimeType:'image/jpeg',url:'https://example.com/a.jpg'}]).mode,'i2v');
  assert.deepEqual(nov.payload(o,[{role:'video_references',mimeType:'video/mp4',url:'https://example.com/a.mp4'}]).ref_video_urls,['https://example.com/a.mp4']);
  assert.throws(()=>nov.payload(o,[{role:'end_image',mimeType:'image/jpeg',url:'https://example.com/a.jpg'}]));
});
test('reject combined references exceeding NOV limit',async()=>{
  const image={data:Buffer.from('x'),mimeType:'image/jpeg'}, audio={data:Buffer.from('x'),mimeType:'audio/wav'};
  await assert.rejects(nov.quote(s,{...opts,images:Array(10).fill(image),audios:[audio]},true),/Too many total/);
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

test('17s estimate above old flat ceiling is quoted before reservation and dispatched once',async t=>{
  const requests=[], events=[];
  let estimate=260;
  t.mock.method(global,'fetch',async(url,req)=>{
    requests.push([url,req]);
    return Response.json(url.endsWith('/estimate')?{cost:estimate,currency:'CREDITS',server_id:'sv28',canonical_model:nov.upstream}:{id:'receipt-17'});
  });
  const input={...opts,duration:17};
  const {quote}=await nov.quote(s,input,true);
  assert.ok(Math.abs(quote.sourceUsd-.260)<1e-9);
  assert.equal(quote.cost,1748);
  assert.equal(JSON.parse(requests[0][1].body).duration,'17');
  assert.equal(JSON.parse(requests[0][1].body).prompt,'Price estimate');
  const queue=new NovaiQueue({getSettings:async()=>s});
  queue.references=async()=>[{role:'image_references',mimeType:'image/webp',url:'https://example.com/ref.webp'},{role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/ref.mp3'}];
  queue.saveVideoReceipt=async(db,job,id)=>events.push(id);
  const db={execute:async(sql,args)=>{assert.equal(args[1],.260);events.push('dispatch');return [{affectedRows:1}];}};
  const job={id:'job-17',prompt:'test',generation_options:JSON.stringify({...quote,model:{providerModelId:nov.upstream}})};
  await queue.submit(db,job,s.novaiApiKey);
  assert.deepEqual(events,['dispatch','receipt-17']);
  assert.equal(requests.filter(([url])=>url.endsWith('/generations')).length,1);
  assert.equal(JSON.parse(requests[1][1].body).mode,'ref');
  assert.equal(requests[2][1].headers['Idempotency-Key'],'job-17');
  estimate=261;
  events.length=0;
  await assert.rejects(queue.submit(db,job,s.novaiApiKey),err=>err.code==='estimate_above_reservation');
  assert.deepEqual(events,[]);
  assert.equal(requests.filter(([url])=>url.endsWith('/generations')).length,1);
});
test('quote refuses anomalous, malformed, and wrong-route estimates',async t=>{
  let result={cost:451,currency:'VND',server_id:'sv28',canonical_model:nov.upstream};
  t.mock.method(global,'fetch',async url=>{assert.ok(url.endsWith('/estimate'));return Response.json(result);});
  await assert.rejects(nov.quote(s,{...opts,duration:17},true),err=>err.code==='estimate_above_reservation');
  result={...result,cost:250,server_id:'sv29'};
  await assert.rejects(nov.quote(s,{...opts,duration:17},true),err=>err.code==='estimate_identity_mismatch');
  result={...result,cost:true,server_id:'sv28'};
  await assert.rejects(nov.quote(s,{...opts,duration:17},true),err=>err.code==='invalid_estimate_cost');
  result={...result,cost:250};
  const {quote}=await nov.quote(s,{...opts,duration:17},true);
  assert.ok(Math.abs(quote.sourceUsd-.255)<1e-9);
});

test('Channel 1 has its own documented native 720p duration and reference contract',async()=>{
  const {video}=await nov.catalog(s);
  assert.deepEqual(video.map(m=>m.id),[nov.id,nov.channelId]);
  const m=video[1];
  assert.equal(m.label,'Muse 2 · Channel 1');
  assert.deepEqual(m.durations.map(d=>d.seconds),[5,8,10,15,20,25,30]);
  assert.deepEqual(m.resolutions.map(r=>r.id),['720p']);
  assert.equal(m.promptMaxChars,8000);assert.equal(m.novReferencePricing,true);
  assert.equal(m.capabilities.image.max,20);assert.equal(m.capabilities.video.minSeconds,4);
  assert.deepEqual(m.capabilities.audio.formats,['mp3']);
  const o={...opts,duration:10,model:{providerModelId:nov.channelUpstream}};
  const refs=[{role:'image_references',mimeType:'image/jpeg',url:'https://example.com/a.jpg'},{role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/a.mp3'},{role:'video_references',mimeType:'video/mp4',url:'https://example.com/a.mp4'}];
  assert.deepEqual(nov.payload(o,refs),{model:'muse-sv1',server:'sv62',prompt:'test',resolution:'720p',aspect_ratio:'16:9',duration:'10',image_urls:['https://example.com/a.jpg'],audio_urls:['https://example.com/a.mp3'],video_urls:['https://example.com/a.mp4']});
  assert.throws(()=>nov.payload({...o,duration:15},refs),/10 seconds or less/);
  const frames=[{role:'start_image',mimeType:'image/jpeg',url:'https://example.com/start.jpg'},{role:'end_image',mimeType:'image/jpeg',url:'https://example.com/end.jpg'}];
  const body=nov.payload(o,frames);
  assert.equal(body.image_url,frames[0].url);assert.equal(body.last_frame_url,frames[1].url);
  assert.throws(()=>nov.payload(o,[frames[1]]),/optional end frame/);
});
test('Channel 1 prices reference counts before reservation, pins server and guards the actual request',async t=>{
  let cost=450,server='sv62',requests=[],events=[];
  t.mock.method(global,'fetch',async(url,req)=>{
    requests.push([url,JSON.parse(req.body),req.headers]);
    return Response.json(url.endsWith('/estimate')?{cost,currency:'VND',server_id:server,canonical_model:nov.channelUpstream}:{id:'channel-receipt'});
  });
  const input={...opts,model:nov.channelId,duration:10,previewNovReferences:{imageRoles:['image_references'],videoCount:0,audioCount:1}};
  await assert.rejects(nov.quote(s,{...input,duration:15},true),/10 seconds or less/);
  assert.equal(requests.length,0);
  const {quote}=await nov.quote(s,input,true);
  assert.ok(Math.abs(quote.sourceUsd-.45)<1e-9);
  assert.equal(requests[0][1].image_urls.length,1);assert.equal(requests[0][1].audio_urls.length,1);
  assert.equal(requests[0][1].server,'sv62');assert.equal(requests[0][1].mode,undefined);
  const q=new NovaiQueue({getSettings:async()=>s});
  q.references=async()=>[{role:'image_references',mimeType:'image/jpeg',url:'https://example.com/actual.jpg'},{role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/actual.mp3'}];
  q.saveVideoReceipt=async(db,job,id)=>events.push(id);
  const db={execute:async(sql,args)=>{events.push(JSON.parse(args[0]));return [{affectedRows:1}];}};
  const job={id:'channel-job',model:nov.channelId,prompt:'test',generation_options:JSON.stringify({...quote,model:{providerModelId:nov.channelUpstream}})};
  await q.submit(db,job,s.novaiApiKey);
  assert.deepEqual(events,[{model:'muse-sv1',server:'sv62'},'channel-receipt']);
  assert.equal(requests[1][1].audio_urls[0],'https://example.com/actual.mp3');
  assert.equal(requests[2][2]['Idempotency-Key'],'channel-job');
  cost=451;events=[];
  await assert.rejects(q.submit(db,job,s.novaiApiKey),err=>err.code==='estimate_above_reservation');
  assert.deepEqual(events,[]);
  server='sv28';cost=450;
  await assert.rejects(q.submit(db,job,s.novaiApiKey),err=>err.code==='estimate_identity_mismatch');
  assert.equal(requests.filter(r=>r[0].endsWith('/generations')).length,1);
});
test('Channel 1 authoritative quote ignores client hints and counts actual attached references',async t=>{
  let body;
  t.mock.method(global,'fetch',async(url,req)=>{body=JSON.parse(req.body);return Response.json({cost:360,currency:'CREDIT',server_id:'sv62',canonical_model:nov.channelUpstream});});
  const {quote}=await nov.quote(s,{...opts,model:nov.channelId,duration:30,previewNovReferences:{imageRoles:[],videoCount:0,audioCount:1},images:[{data:Buffer.from('test-image'),mimeType:'image/jpeg'}]},false);
  assert.ok(Math.abs(quote.sourceUsd-.36)<1e-9);
  assert.equal(body.image_urls.length,1);assert.equal(body.audio_urls,undefined);
  // Worker validates actual reference payload independently; forged preview
  // hints do not change the actual generated route or currency guard.
  assert.throws(()=>nov.payload({...opts,model:{providerModelId:nov.channelUpstream}},[{role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/a.mp3'}]),/10 seconds or less/);
});

test('SV28 maintenance is an actionable no-charge conflict and does not affect Channel 1',async t=>{
  const calls=[];
  let maintenance=true;
  t.mock.method(global,'fetch',async(url,req)=>{
    const body=JSON.parse(req.body);calls.push([url,body]);
    if(maintenance&&body.server==='sv28')return Response.json({code:'server_maintenance',message:'private provider detail',healthy_servers:[]},{status:409});
    return Response.json({cost:360,currency:'VND',server_id:body.server,canonical_model:body.model});
  });
  await assert.rejects(nov.quote(s,{...opts,duration:17},true),err=>err.statusCode===409&&err.providerCode==='server_maintenance'&&/under maintenance.*Channel 1/.test(err.message)&&!err.message.includes('private'));
  const channel=await nov.quote(s,{...opts,model:nov.channelId,duration:10},true);
  assert.equal(channel.quote.sourceUsd,.36);
  assert.equal(calls.length,2);
  const {video}=await nov.catalog(s);
  assert.ok(video.every(m=>m.novLivePricing));
  const q=new NovaiQueue({getSettings:async()=>s});
  q.references=async()=>[];
  await assert.rejects(q.submit({execute:async()=>assert.fail('must not dispatch')},{id:'maintenance-job',model:nov.id,generation_options:JSON.stringify({...opts,sourceUsd:.45,model:{providerModelId:nov.upstream}})},s.novaiApiKey),/under maintenance/);
  assert.ok(calls.every(([url])=>url.endsWith('/estimate')));
  maintenance=false;
  assert.equal((await nov.quote(s,{...opts,duration:17},true)).quote.sourceUsd,.36);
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
