'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const nov=require('../src/novai');
const {NovaiQueue}=require('../src/novai_queue');
const s={novaiEnabled:true,novaiApiKey:'test-key',novaiUsdPerCredit:0.001};
const opts={model:nov.id,duration:30,resolution:'720p',aspectRatio:'16:9',prompt:'test'};
test('SV28 is independently gated and exposes all integer durations at 720p',async()=>{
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
