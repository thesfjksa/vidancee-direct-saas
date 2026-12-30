'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,quote,verify}=require('../src/oairegbox');
const {OairegboxQueue,payload}=require('../src/oairegbox_queue');
const settings={oairegboxEnabled:true,oairegboxApiKey:'mock'};
const input={model:'muse_video_2',duration:30,aspectRatio:'21:9',resolution:'720p',prompt:'Ocean'};
const listing={code:'ID82610',flat:{model_price:0.03,group_ratio:1},group_ratio:1,pool_status:{available:1},
  capabilities:{resolutions:[{tier:'720p',price:0.03,is_default:true}]}};
const pricing=src=>({success:true,data:[{model_name:'muse-video-2.0',billing_mode:'per_second',listings:[src]}]});
test('Muse only accepts the specified price and source',()=>{
  for(const change of [{code:'other'},{group_ratio:2},{pool_status:{available:0}},{flat:{model_price:0.13,group_ratio:1}}])
    assert.throws(()=>verify(pricing({...listing,...change})),/unavailable/);
});
test('Muse keeps the pinned source available after a verified price reduction',()=>{
  const atPrice=price=>({...listing,flat:{...listing.flat,model_price:price},
    capabilities:{resolutions:[{tier:'720p',price,is_default:true}]}});
  for(const price of [0.03,0.027,0.02])assert.doesNotThrow(()=>verify(pricing(atPrice(price))));
  for(const price of [0.031,0.13,0,-0.01,NaN,Infinity,'0.027',null])
    assert.throws(()=>verify(pricing(atPrice(price))),/unavailable/);
  assert.throws(()=>verify(pricing({...atPrice(0.027),flat:{model_price:0.031,group_ratio:1}})),/unavailable/);
  assert.throws(()=>verify(pricing({...atPrice(0.027),pool_status:{available:0}})),/unavailable/);
});
test('Muse quotes, validates, rechecks and records a single pinned submission',async t=>{
  let src=listing,posts=0;
  t.mock.method(global,'fetch',async(url,init)=>{
    if(url.endsWith('/api/pricing'))return Response.json(pricing(src));
    posts++;
    assert.equal(url,'https://api.oairegbox.cc/v1/videos');
    assert.equal(init.headers.Authorization,'Bearer mock');
    assert.deepEqual(JSON.parse(init.body),{model:'muse-video-2.0@ID82610',prompt:'Ocean',seconds:'30',aspect_ratio:'21:9',
      reference_images:['i'],reference_videos:['v'],reference_audios:['a']});
    return Response.json({id:'video-1'});
  });
  assert.deepEqual(await catalog({}),{video:[]});
  const {video}=await catalog(settings);
  assert.equal(video[0].id,input.model);
  assert.equal(video[0].resolutions[0].durations.length,27);
  const priced=await quote(settings,input);
  assert.equal(priced.quote.cost,864);
  for(const duration of [3,31])await assert.rejects(quote(settings,{...input,duration}));
  for(const [kind,n] of [['images',21],['videos',6],['audios',6]])
    await assert.rejects(quote(settings,{...input,[kind]:Array(n).fill({})}),/too many/);
  const q=new OairegboxQueue(),writes=[];
  q.references=async()=>['image/png','video/mp4','audio/mpeg'].map(mimeType=>({mimeType,url:mimeType[0]}));
  const db={execute:async(sql,args)=>{writes.push(args);return [{affectedRows:1}]}};
  const job={id:'job',prompt:input.prompt,generation_options:JSON.stringify({...priced.quote,model:priced.model})};
  await q.submit(db,job,'mock');
  assert.equal(writes[1][0],'video-1');
  assert.equal(writes[1][2],'submitted');
  src={...listing,group_ratio:2};
  await assert.rejects(q.submit(db,job,'mock'),/unavailable/);
  assert.equal(posts,1);
  const frames=payload(input,[{role:'start_image',url:'first'},{role:'end_image',url:'last'}]);
  assert.equal(frames.first_frame,'first');
  assert.equal(frames.last_frame,'last');
});
test('Muse polls existing receipts and handles failed tasks',async t=>{
  const q=new OairegboxQueue();
  t.mock.method(global,'fetch',async url=>Response.json({status:'failed'}));
  q.refund=async(id,status)=>[id,status];
  assert.deepEqual(await q.pollJob({},'mock',{id:'job',provider_job_id:'video-1'}),['job','failed']);
});
for(const fallback of [false,true])test('Muse recovers a processing job via '+(fallback?'content redirect':'direct link'),async t=>{
  const q=new OairegboxQueue(),calls=[];
  const base='https://api.oairegbox.cc/v1/videos/task_123',link='https://muse.ai/files/test.mp4';
  const mp4=Buffer.from('0000000866747970000000086d6f6f76000000086d646174','hex');
  t.mock.method(global,'fetch',async(url,init)=>{
    calls.push([url,init.method,init.headers.Authorization]);
    if(url===base)return Response.json(fallback?{data:{status:'SUCCESS',video_url:link}}:{status:'completed',video_url:link});
    if(url===link&&fallback)return new Response(null,{status:403});
    if(url===base+'/content')return Response.redirect(link+'?fresh');
    return new Response(mp4);
  });
  q.complete=async(db,job,out)=>[job.id,out.size];
  assert.deepEqual(await q.pollJob({},'mock',{id:'existing',provider_job_id:'task_123',status:'processing'}),['existing',mp4.length]);
  assert.deepEqual(calls,[[base,'GET','Bearer mock'],[link,'GET',undefined],
    ...(fallback?[[base+'/content','GET','Bearer mock'],[link+'?fresh','GET',undefined]]:[])]);
});
test('Muse 2 caps each reference independently before storage and keeps the output quote',async t=>{
  const clip=require('node:fs').readFileSync(require.resolve('./fixtures/reference-40s.mp4'));
  const {trimMp4}=require('../src/mp4_trim');
  const {mp4Seconds}=require('../src/vercel_models');
  const short=trimMp4(clip,3).data,ten=trimMp4(clip,10).data;
  t.mock.method(global,'fetch',async()=>Response.json(pricing(listing)));
  const videos=[ten,short,clip].map((data,i)=>({mimeType:'video/mp4',filename:i+'.mp4',data}));
  for(const duration of [4,8,9,10,30]){
    const order={...input,duration,videos};
    const preview=await quote(settings,order,true);
    assert.equal(preview.videos,undefined);
    const result=await quote(settings,order);
    assert.equal(result.quote.duration,duration);
    assert.equal(result.quote.cost,preview.quote.cost);
    assert.deepEqual(result.notices.map(n=>n.filename),['0.mp4','2.mp4']);
    assert.equal(result.videos[1].data,short);
    for(const i of [0,2]){
      const actual=mp4Seconds(result.videos[i].data),limit=Math.min(duration,9.9);
      assert.ok(actual<=limit&&actual>limit-.3);
    }
    assert.equal(videos[0].data,ten);
    assert.equal(videos[2].data,clip);
  }
  await assert.rejects(quote(settings,{...input,videos:[{mimeType:'video/mp4',data:Buffer.from('invalid')}]}),{statusCode:400});
});
