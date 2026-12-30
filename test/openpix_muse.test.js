'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {MUSE_GROUP,MUSE_720,MUSE_1080,mediaModels,inventory,contract,buildMedia,referenceCapabilities}=require('../src/openpix_catalog');
const row=(id,res,rate)=>({model_name:id,enable_groups:[MUSE_GROUP],supported_endpoint_types:['openai','openai-video'],billing_expr:`tier("${res}", u("seconds") * ${rate})`});
const sd=row(MUSE_720,'720p',0.01),hd=row(MUSE_1080,'1080p',0.015);
const feed=(...data)=>({success:true,data,group_ratio:{[MUSE_GROUP]:1}});
const accounts={[MUSE_GROUP]:{ids:new Set([MUSE_720,MUSE_1080]),fingerprint:'fixture'}};
test('Muse uses the exact live pricing expression, and only lists currently offered entitled variants',()=>{
  const result=mediaModels(feed(sd),accounts,.1);
  assert.equal(result.length,1);
  assert.equal(result[0].options.adapterSupported,true);
  assert.equal(result[0].options.pricing.video_duration_pricing[0].cost_per_second,.001);
  assert.equal(result[0].options.openpix.group,MUSE_GROUP);
  assert.equal(mediaModels(feed(sd),{},.1)[0].options.adapterSupported,false);
  assert.equal(mediaModels(feed(sd),accounts,0)[0].options.adapterSupported,false);
  assert.equal(mediaModels(feed(sd,hd),accounts,.1)[1].options.adapterSupported,true);
  for(const r of [{...sd,billing_expr:'tier("720p", 0.01)'},{...sd,billing_expr:'tier("1080p", u("seconds") * 0.01)'},{...sd,enable_groups:['视频分组']}])
    assert.equal(inventory(feed(r))[0].price,null);
});
test('Muse supports only its documented duration, resolution and ordinary mixed references',()=>{
  for(const [id,res] of [[MUSE_720,'720p'],[MUSE_1080,'1080p']]){
    const spec=contract(id),model={providerModelId:id,openpix:spec};
    assert.deepEqual(spec.resolutions,[res]);
    assert.equal(spec.durations.length,27);
    assert.equal(spec.durations[0],4);
    assert.equal(spec.durations.at(-1),30);
    const caps=referenceCapabilities(id);
    assert.equal(caps.video.max,5);assert.equal(caps.audio.max,5);assert.equal(caps.video.maxTotalSeconds,30);
    const ref=kind=>({url:'https://example.com/ref',mimeType:kind+'/fixture'});
    assert.deepEqual(buildMedia(model,4,['image','video','audio'].map(ref)).map(m=>m.role),['reference_image','reference_video','reference_audio']);
    assert.throws(()=>buildMedia(model,4,Array(6).fill(ref('video'))),/Too many video/);
    assert.throws(()=>buildMedia(model,4,[...Array(20).fill(ref('image')),ref('audio')]),/Too many total/);
  }
});
test('Muse dedicated credential wins over universal key, and submit uses original receipt and resolved model',async()=>{
  const {OpenPixClient}=require('../src/provider/openpix');
  const calls=[];
  const client=new OpenPixClient({openpixMuseKey:'muse-key',openpixUniversalKey:'universal-key',openpixUsdPerCredit:.1},{fetchImpl:async(url,opts)=>{
    calls.push({url,opts});
    return Response.json(url.endsWith('/api/pricing')?feed(sd):url.endsWith('/v1/models')?{data:[{id:MUSE_720}]}:{remote_id:'task'});
  }});
  const [row]=await client.models({videoOnly:true});
  const model={...row.options,providerModelId:row.providerModelId};
  assert.equal(client.key(model.openpix),'muse-key');
  await client.submit('receipt',model,{duration:30,resolution:'720p',aspectRatio:'16:9',prompt:'test'},[],client.key(model.openpix));
  assert.equal(calls.at(-1).url,'https://openpix.cc/v2/videos/requests/receipt');
  assert.equal(calls.at(-1).opts.headers.authorization,'Bearer muse-key');
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),{model:MUSE_720,prompt:'test',duration:30,resolution:'720p',aspect_ratio:'16:9'});
});
