'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {MUSE_GROUP,MUSE_720,MUSE_1080,mediaModels,inventory,publicId,priceFor,VIDEO_GROUP,contract,buildMedia,referenceCapabilities}=require('../src/openpix_catalog');
const row=(id,res,rate)=>({model_name:id,enable_groups:[MUSE_GROUP],supported_endpoint_types:['openai','openai-video'],billing_expr:`tier("${res}", u("seconds") * ${rate})`});
const sd=row(MUSE_720,'720p',0.01),hd=row(MUSE_1080,'1080p',0.015);
const feed=(...data)=>({success:true,data,group_ratio:{[MUSE_GROUP]:1}});
const accounts={[MUSE_GROUP]:{ids:new Set([MUSE_720,MUSE_1080]),fingerprint:'fixture'}};
test('Retired OpenPix Muse routes cannot be imported even with valid prices and entitlement',()=>{
  const other={model_name:'kling-v4.0-flash',enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],quota_type:1,model_price:.08};
  const catalog={...feed(sd,hd,other),group_ratio:{[MUSE_GROUP]:1,[VIDEO_GROUP]:1}};
  const accessible={...accounts,[VIDEO_GROUP]:{ids:new Set([other.model_name]),fingerprint:'video'}};
  assert.equal(priceFor(sd).creditsByResolution['720p'],.01);
  assert.deepEqual(inventory(catalog).map(r=>r.providerModelId),[other.model_name]);
  const result=mediaModels(catalog,accessible,.1);
  assert.equal(result.length,1);assert.equal(result[0].options.adapterSupported,true);
  assert.deepEqual(mediaModels(feed(sd,hd),accounts,.1),[]);
  const {isRetiredModel}=require('../src/retired_models');
  const {serializeProviderModel}=require('../src/provider_models');
  for(const id of [MUSE_720,MUSE_1080]){
    assert.equal(isRetiredModel(publicId(id)),true);
    assert.equal(isRetiredModel({provider:'openpix',providerModelId:id,publicModelId:'old-custom-id'}),true);
    const stale=serializeProviderModel({id:1,provider:'openpix',provider_model_id:id,public_model_id:publicId(id),label:'Muse',media_type:'video',enabled:1,available:1,options_json:JSON.stringify({adapterSupported:true,catalogVerified:true})});
    assert.equal(stale.ready,false);assert.equal(stale.available,false);
  }
  assert.equal(isRetiredModel('muse_video_2'),false);
  assert.equal(isRetiredModel({provider:'oairegbox',providerModelId:'muse-video-2.0',publicModelId:'muse_video_2',label:'Muse 2'}),false);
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
test('Retired Muse key is skipped on catalog import but retained for original receipt lookup',async()=>{
  const {OpenPixClient,fingerprint}=require('../src/provider/openpix');
  const calls=[];
  const client=new OpenPixClient({openpixMuseKey:'muse-key',openpixUniversalKey:'universal-key',openpixUsdPerCredit:.1},{fetchImpl:async(url,opts)=>{
    calls.push({url,opts});
    return Response.json(url.endsWith('/api/pricing')?feed(sd,hd):url.endsWith('/v1/models')?{data:[{id:MUSE_720},{id:MUSE_1080}]}:{remote_id:'task'});
  }});
  assert.deepEqual(await client.models({videoOnly:true}),[]);
  assert(!calls.some(c=>c.opts.headers.authorization==='Bearer muse-key'));
  const key=client.key({group:MUSE_GROUP,credential:fingerprint('muse-key')});
  assert.equal(key,'muse-key');
  const count=calls.length;
  await assert.rejects(client.submit('new-receipt',{providerModelId:MUSE_720},{},[],key),/retired/);
  assert.equal(calls.length,count);
  await client.receipt('original-receipt',key);
  assert.equal(calls.at(-1).url,'https://openpix.cc/v2/videos/requests/original-receipt');
  assert.equal(calls.at(-1).opts.headers.authorization,'Bearer muse-key');
});
test('queued Muse generations cannot create a new paid submission',async()=>{
  const {OpenPixQueue}=require('../src/openpix_queue');
  const q=new OpenPixQueue({getModel:async()=>{throw Error('unexpected catalog read')}});
  const job={id:'old',model:publicId(MUSE_720),media_type:'video',generation_options:JSON.stringify({model:{providerModelId:MUSE_720}})};
  await assert.rejects(q.submit({},job,{}),/retired/);
});
