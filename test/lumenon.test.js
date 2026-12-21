'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,quote,upload}=require('../src/lumenon');
const {LumenonQueue}=require('../src/lumenon_queue');
test('prices and stock come from Lumenon and the worker submits and stores one original task',async t=>{
  const input={model:'dance_video_dance_2_5',resolution:'720p',duration:5,aspectRatio:'16:9',prompt:'A sunrise'};
  const s={lumenonApiKey:'test',lumenonUsdPerCredit:0.03,lumenonEnabled:true};
  const calls=[];
  t.mock.method(global,'fetch',async (url,init)=>{
    calls.push([url,init]);
    if(url.endsWith('/options'))return Response.json({options:[
      {model:'dance_2_5',duration:5,resolution:'720p',in_stock:true,price:250},
      {model:'happywanx',duration:45,resolution:'1080p',in_stock:false,price:600},
    ]});
    assert.ok(url.endsWith('/videos'));
    assert.deepEqual(JSON.parse(init.body),{model:'dance_2_5',resolution:'720p',duration:5,aspect_ratio:'16:9',prompt:'A sunrise'});
    return Response.json({id:'task-1'},{status:202});
  });
  const {video}=await catalog(s);assert.deepEqual(video.map(v=>v.id),[input.model]);
  const priced=await quote(s,input);assert.equal(priced.quote.cost,504);
  await assert.rejects(quote(s,{...input,prompt:'a'.repeat(15001)}),/text limit/);
  const q=new LumenonQueue();q.getSettings=async()=>s;
  const writes=[];
  await q.submit({execute:async(sql,args)=>{writes.push([sql,args]);return [[]]}},{id:'job',prompt:input.prompt,generation_options:JSON.stringify({...priced.quote,model:priced.model})},'test');
  assert.deepEqual(writes.at(-1)[1],['task-1','job']);
  assert.equal(calls.filter(([url])=>url.endsWith('/videos')).length,1);
});
test('reference images use uploaded keys and storage receives no bearer credential',async t=>{
  t.mock.method(global,'fetch',async(url,init)=>{
    if(url.endsWith('/uploads'))return Response.json({uploads:[{key:'ref/1',url:'https://storage.example/file',content_type:'image/jpeg'}]});
    assert.equal(init.method,'PUT');assert.equal(init.headers.Authorization,undefined);return new Response(null,{status:200});
  });
  assert.deepEqual(await upload('test',[{mime_type:'image/jpeg',media_role:'image_references',media_kind:'image',media_data:Buffer.from('abc')}]),{reference_images:['ref/1']});
});

test('failed task uses actual moderation reason and retains diagnostics',async t=>{
  const q=new LumenonQueue(),calls=[];
  q.refund=async(...args)=>{calls.push(args);return true;};
  let task={status:'failed',error_message:'Blocked because your prompt or reference files, or the generated result, may contain sensitive content.'};
  t.mock.method(global,'fetch',async()=>Response.json(task));
  await q.pollJob({},'key',{id:'job',provider_job_id:'task'});
  assert.match(calls[0][2],/safety filter blocked.*prompt or images.*Credits were refunded/);
  assert.match(calls[0][4].diagnostic.reason,/sensitive content/);
  assert.equal(calls[0][4].when({status:'processing',refunded_at:'already refunded'}),false);
  task={status:'failed'};
  await q.pollJob({},'key',{id:'job',provider_job_id:'task'});
  assert.match(calls[1][2],/could not be completed/);
  assert.doesNotMatch(calls[1][2],/safety|Lumenon/i);
});

test('documented insufficient quota response is preserved and classified without exposing the provider',async t=>{
  const {api}=require('../src/lumenon');
  const {submissionFailureMessage,BACKEND_PAYMENT_FAILURE}=require('../src/provider_errors');
  const calls=[];
  t.mock.method(global,'fetch',async(url,init)=>{
    calls.push([url,init.method]);
    return Response.json({error:'Insufficient quota'},{status:400});
  });
  await assert.rejects(api('private-key','videos',{model:'happywanx'}),error=>{
    assert.equal(error.providerStatus,400);
    assert.equal(error.code,'insufficient_quota');
    assert.equal(error.recoveryStage,'lumenon.videos');
    assert.equal(submissionFailureMessage(error),BACKEND_PAYMENT_FAILURE);
    assert.doesNotMatch(error.message,/lumenon|private-key/i);
    return true;
  });
  assert.equal(calls.length,1);
});

test('new discounted routes use priced account options and model-specific inputs',async t=>{
  const s={lumenonEnabled:true,lumenonApiKey:'new-options-test',lumenonUsdPerCredit:0.03};
  const ids=['dance_2_6','dance_2_6_flash','klingx_4_5'];
  t.mock.method(global,'fetch',async()=>Response.json({options:ids.map(model=>({
    model,duration:5,resolution:'480p',in_stock:true,price:200
  }))}));
  const {video}=await catalog(s);
  assert.equal(video.length,3);
  for(const item of video){
    const {model,quote:priced}=await quote(s,{model:item.id,prompt:'A sunrise'});
    assert.equal(item.id,'dance_video_'+model.providerModelId);
    assert.equal(priced.cost,404);
    assert.equal(item.capabilities.audio.supported,model.providerModelId==='dance_2_6');
    assert.equal(item.capabilities.video.supported,model.providerModelId==='dance_2_6');
    assert.equal(item.capabilities.image.supported,model.providerModelId!=='dance_2_6_flash');
  }
  const kling=video.find(v=>v.id.endsWith('klingx_4_5'));
  assert.deepEqual(kling.capabilities.image.roles,['start_image','end_image']);
  assert.equal(kling.aspectRatios.includes('auto'),false);
  await assert.rejects(quote(s,{model:kling.id,referenceOrder:[{role:'image_references'}]}),/start frame/);
});

test('Dance 2.6 quotes reference-video seconds and maps audio and video uploads',async t=>{
  const s={lumenonEnabled:true,lumenonApiKey:'dance-reference-test',lumenonUsdPerCredit:0.03};
  const requests=[];
  t.mock.method(global,'fetch',async(url,init)=>{
    requests.push(url);
    if(url.includes('/options?'))return Response.json({options:[{model:'dance_2_6',resolution:'720p',duration:30,in_stock:true,price:600}]});
    if(url.endsWith('/uploads'))return Response.json({uploads:JSON.parse(init.body).files.map((file,i)=>({
      key:'ref/'+i,url:'https://storage.example/'+i,content_type:file.content_type
    }))});
    return new Response(null,{status:200});
  });
  const {model,quote:priced}=await quote(s,{model:'dance_video_dance_2_6',duration:30,resolution:'720p',previewVideoSeconds:[2,3]},true);
  const caps=model.referenceCapabilities;
  assert.deepEqual([caps.image.max,caps.video.max,caps.audio.max,caps.totalMax],[30,10,10,50]);
  assert.equal(priced.referenceSeconds,5);
  assert.equal(priced.cost,1210);
  assert.ok(requests[0].endsWith('/options?reference_seconds=5'));
  const files=['video','audio'].map((kind,i)=>({media_kind:kind,media_role:kind+'_references',mime_type:['video/mp4','audio/mpeg'][i],media_data:Buffer.from('fixture')}));
  assert.deepEqual(await upload('test',files),{reference_videos:['ref/0'],reference_audios:['ref/1']});
});
