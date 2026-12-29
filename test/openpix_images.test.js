'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {groups,catalog,quote,payload,isImage}=require('../src/openpix_images');
const {OpenPixClient}=require('../src/provider/openpix');
const {OpenPixQueue}=require('../src/openpix_queue');
const {serializeProviderModel}=require('../src/provider_models');
const {output}=require('../src/openpix_image_jobs');
const sharp=require('sharp');
const ids=['gpt-image-2','gpt-image-2-1k','gpt-image-2-2k','gpt-image-2-4k','gpt-image-2.5',
  ...['2.5','2.6'].flatMap(v=>['flare','sunburst'].flatMap(name=>['','-1k','-max'].map(s=>'gpt-image-'+v+'-'+name+s))),
  'gemini-nano-banana-2.1','gemini-nano-banana-3','gemini-3.1-flash-image-preview','gemini-3-pro-image-preview',
  'mj-v6.1','mj-v7','mj-v8.1','mj-v8.2','grok-imagine-image','grok-imagine-image-2.0','kolors-4.0','seedream-5.5'];
function fixture(){
  const feed={success:true,data:[],image_routing:{}};
  for(const id of ids){
    const group=id.startsWith('gemini')?groups.banana:groups[id.split('-')[0]];
    feed.data.push({model_name:id,enable_groups:[group],group_model_prices:{[group]:0.008},
      billing_plugin_variants:[{billing_expr:group===groups.mj?'tier("request", 0.25)':'tier("image", u("charge_milli") / 1000)'}]});
    feed.image_routing[id]={[group]:[{qualities:['high']}]};
  }
  return feed;
}
const accounts=Object.fromEntries(Object.values(groups).map(group=>[group,{ids:new Set(ids),fingerprint:'test'}]));
const hydrate=r=>serializeProviderModel({provider:'openpix',provider_model_id:r.providerModelId,media_type:'image',
  public_model_id:r.publicModelId,options_json:JSON.stringify(r.options),enabled:1,available:1,label:r.label});
test('29 priced image IDs round trip through the catalog with locked native quality',()=>{
  const feed=fixture(),models=catalog(feed,accounts,0.14).map(hydrate);
  assert.equal(new Set(models.map(m=>m.publicModelId)).size,29);
  for(const m of models){
    assert.ok(m.ready&&isImage(m.publicModelId));
    const q=quote(m,{quality:'low'}),body=payload(m,q,[{url:'first'},{url:'second'}]);
    assert.ok(q.cost>0);
    assert.deepEqual(body.images,['first','second']);
    if(m.openpix.type==='gpt')assert.equal(body.quality,'high');
    else if(m.openpix.type==='mj')assert.equal(body.quality,2);
    else if(m.providerModelId==='grok-imagine-image-2.0')assert.equal(body.quality,'medium');
    else assert.equal(body.quality,undefined);
  }
  assert.equal(catalog(feed,{},0.14).length,0);
  feed.image_routing[ids[0]][groups.gpt][0].qualities=['medium'];
  assert.equal(catalog(feed,accounts,0.14).length,28);
  const mj=models.find(m=>m.openpix.type==='mj');
  assert.throws(()=>quote(mj,{prompt:'a'.repeat(2891)},1),/3,000/);
  const grok=models.find(m=>m.providerModelId==='grok-imagine-image-2.0');
  assert.equal(quote(grok,{},1).sourceUsd,0.118*0.14);
  assert.throws(()=>quote(grok,{},6),/Too many/);
});
test('price guard, one paid request, ambiguous receipt recovery and authenticated task poll',async()=>{
  const feed=fixture(),calls=[],writes=[];
  const png=await sharp({create:{width:8,height:8,channels:3,background:'red'}}).png().toBuffer();
  const client=new OpenPixClient({openpixImageKeys:{[groups.gpt]:'secret'},openpixUsdPerCredit:0.14},{fetchImpl:async(url,init)=>{
    calls.push([url,init]);
    if(url.endsWith('/api/pricing'))return Response.json(feed);
    if(url==='https://cdn.example.com/a.png'){assert.equal(init.headers,undefined);return new Response(png);}
    assert.equal(init.headers.authorization,'Bearer secret');
    if(url.endsWith('/v1/images/models'))return Response.json({data:[{id:ids[0]}]});
    if(init.method==='POST'){
      assert.equal(JSON.parse(init.body).quality,'high');
      throw Error('disconnected');
    }
    if(url.endsWith('/v1/images/requests/original'))return Response.json({state:'accepted',task_id:'task'});
    assert.ok(url.endsWith('/v1/images/tasks/task'));
    return Response.json({status:'completed',result:{data:[{url:'https://cdn.example.com/a.png'}]}});
  }});
  const m=hydrate((await client.models())[0]),o=quote(m,{});
  const q=new OpenPixQueue({getModel:async()=>m});
  q.recordPollError=()=>{};
  q.references=async()=>[];
  q.complete=async(db,j,image)=>image.data;
  const job={id:'original',model:m.publicModelId,prompt:'tree',media_type:'image',provider_cost:o.sourceUsd.toFixed(4),
    generation_options:JSON.stringify({...o,model:m})};
  const db={execute:async(sql,args)=>{writes.push(args);return [{affectedRows:1}]}};
  feed.data[0].group_model_prices[groups.gpt]=0.12;
  await assert.rejects(q.submit(db,job,client),/price changed/);
  assert.equal(writes.length,0);
  // 0.008 × 0.14 = 0.00112 USD. Both this and a small increase
  // round to 0.0011 in MySQL, but only the original quote may dispatch.
  assert.equal(job.provider_cost,'0.0011');
  feed.data[0].group_model_prices[groups.gpt]=0.0081;
  await assert.rejects(q.submit(db,job,client),/price changed/);
  assert.equal(writes.length,0);
  feed.data[0].group_model_prices[groups.gpt]=0.008;
  await q.submit(db,job,client);
  job.provider_operation=writes[0][0];
  await q.pollJob(db,client,job);
  job.provider_job_id=writes[1][0];
  assert.deepEqual(await q.pollJob(db,client,job),png);
  assert.equal(calls.filter(([,init])=>init.method==='POST').length,1);
});
test('MJ returns all four native images on one lossless canvas',async()=>{
  const png=await sharp({create:{width:8,height:10,channels:3,background:'red'}}).png().toBuffer();
  const result=await output({fetch:async()=>new Response(png)},Array(4).fill({url:'https://cdn.example.com/a.png'}),'mj');
  const meta=await sharp(result.data).metadata();
  assert.deepEqual([meta.width,meta.height,meta.format],[16,20,'png']);
});
test('one auto key covers authorized images and videos, retaining existing overrides',async()=>{
  const {VIDEO_GROUP}=require('../src/openpix_catalog');
  const feed=fixture(),id='kling-v4.0-flash';
  feed.group_ratio={[VIDEO_GROUP]:1};
  feed.data.push({model_name:id,enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],quota_type:1,model_price:.08});
  const fetchImpl=async(url,init)=>{
    if(url.endsWith('/api/pricing'))return Response.json(feed);
    const image=url.endsWith('/v1/images/models');
    return Response.json({data:(image?ids:[id]).map(id=>({id}))});
  };
  const s={openpixUniversalKey:'mock-universal',openpixUsdPerCredit:.14};
  const c=new OpenPixClient(s,{fetchImpl}),rows=await c.models();
  assert.equal(rows.length,30);
  assert.ok(rows.every(r=>c.key(r.options.openpix)===s.openpixUniversalKey));
  assert.ok(!JSON.stringify(rows).includes(s.openpixUniversalKey));
  const op=rows.find(r=>r.mediaType==='image').options.openpix;
  assert.equal((await c.imageModels(op.group,op.credential)).length,29);
  const both=new OpenPixClient({...s,openpixVideoKey:'specific'},{fetchImpl});
  assert.equal(both.key((await both.models({videoOnly:true}))[0].options.openpix),'specific');
  assert.equal(both.key(op),s.openpixUniversalKey);
});

test('failed image inspection uses only the original task and strips secrets',async()=>{
  const {inspectFailure}=require('../src/openpix_image_jobs');
  const job={provider:'openpix',media_type:'image',status:'failed',id:'local',provider_job_id:'imgtask_123',
    provider_operation:JSON.stringify({requestId:'local',credential:'expected'})};
  let gets=0;
  const client={key:op=>op.credential==='expected'?'secret-key':null,json:async(path,key,body)=>{
    assert.equal(path,'/v1/images/tasks/imgtask_123');
    assert.equal(key,'secret-key');assert.equal(body,undefined);gets++;
    return {status:'failed',error:{code:'invalid_size',message:'bad dimensions secret-key https://example.org/private'},result:{data:'private'}};
  }};
  for(const patch of [{status:'processing'},{media_type:'video'},{provider_job_id:'../invalid'},{provider_operation:'{}'},{provider:'other'}])
    assert.equal(await inspectFailure({...job,...patch},client),null);
  const result=await inspectFailure(job,client);
  assert.equal(gets,1);assert.equal(result.errorCode,'invalid_size');
  assert.doesNotMatch(JSON.stringify(result),/private|secret-key|example.org/);
});

test('overloaded image routes refund once, pause only that model and recover without replay',async()=>{
  const model='studio_img_'+ 'a'.repeat(24);
  for(const [message,busy] of [['当前系统过载，如果高密集排队，请稍后重试',true],['当前模型暂时不可用，请稍后重试或联系管理员。',true],['invalid input',false]]){
    const refunds=[],q=new OpenPixQueue({refund:async(...args)=>refunds.push(args)});
    let reads=0;
    const client={key:()=> 'mock',json:async(path,key,body)=>{
      assert.equal(body,undefined);assert.equal(path,'/v1/images/tasks/task');reads++;
      return {status:'failed',error:{message}};
    }};
    await q.pollJob({},client,{id:'local',media_type:'image',model,provider_job_id:'task',provider_operation:'{}'});
    assert.equal(reads,1);assert.equal(refunds.length,1);
    assert.equal(refunds[0][4].when({status:'failed',refunded_at:new Date()}),false);
    assert.equal(refunds[0][2].includes('temporarily busy'),busy);
    assert.doesNotMatch(refunds[0][2],/openpix/i);
    const params=[],sql=q.queuedSql(params);
    assert.deepEqual(params,busy?[model]:[]);
    if(busy){
      assert.match(sql,/g.media_type<>'image'.*INTERVAL 2 MINUTE[\s\S]*g.model NOT IN \(\?\)[\s\S]*LIMIT 20/);
      assert.equal(q.queueDelayFilter([],Date.now()+61000),'');
    }
  }
});
