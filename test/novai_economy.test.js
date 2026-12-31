'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const e=require('../src/novai_economy');
const o={duration:17,resolution:'720p',aspectRatio:'16:9',prompt:'Example'};
const healthy=r=>({model_id:r.packageId,server_id:r.server,status:'active',enabled:true,server_status:'healthy'});
test('only explicitly allowlisted healthy packages, sorted by exact price',async()=>{
  const api=async(_key,path,body)=>{
    if(!body)return {servers:[...e.ROUTES.map(r=>({...healthy(r),...(r.id==='sv28'?{server_status:'maintenance'}:{})})),{model_id:'premium',server_id:'sv49',status:'active',enabled:true,server_status:'healthy'}]};
    assert.equal(path,'generations/estimate');
    return {cost:body.server==='sv59'?270:380,currency:'CREDITS',server_id:body.server,canonical_model:body.model};
  };
  assert.deepEqual((await e.candidates(api,'key',o,[])).map(x=>x.route.id),['sv59','sv58']);
  assert.deepEqual((await e.candidates(api,'key',o,[],['sv59'],300)).map(x=>x.route.id),[]);
});
test('reference roles preserved, unsupported duration and frame combinations excluded',()=>{
  const refs=[{mimeType:'image/jpeg',role:'image_references',url:'https://example.test/character.jpg'},{mimeType:'audio/mpeg',role:'audio_references',url:'https://example.test/voice.mp3'}];
  assert.deepEqual(e.routePayload(e.ROUTES[0],o,refs).ref_audio_urls,[refs[1].url]);
  assert.deepEqual(e.routePayload(e.ROUTES[1],o,refs).audio_urls,[refs[1].url]);
  assert.equal(e.routePayload(e.ROUTES[3],o,refs),null);
  assert.equal(e.routePayload(e.ROUTES[2],{...o,duration:3},[]),null);
});
test('only confirmed rejection or confirmed refunded transient failure is retryable',()=>{
  assert.equal(e.definitiveFailover({providerStatus:409,providerCode:'server_maintenance'}),true);
  assert.equal(e.definitiveFailover({providerStatus:503}),false);
  assert.equal(e.definitiveFailover({providerStatus:409,providerCode:'other'}),false);
  assert.equal(e.refundedFailure({status:'failed',refunded:true},'internal server error'),true);
  assert.equal(e.refundedFailure({status:'failed',refunded:false},'internal server error'),false);
  assert.equal(e.refundedFailure({status:'failed',refunded:true},'safety policy'),false);
  assert.equal(e.refundedFailure({status:'cancelled',refunded:true},''),false);
});
test('reject bad prices and mismatched package/server identity',()=>{
  const r=e.ROUTES[1],estimate={cost:100,currency:'VND',server_id:'sv59',canonical_model:'muse-video',model:'muse-video-8'};
  assert.equal(e.estimateCost(r,estimate),100);
  for(const patch of [{cost:true},{cost:0},{cost:1e8},{server_id:'sv49'},{model:'muse-video-7'},{currency:'USD'}])assert.equal(e.estimateCost(r,{...estimate,...patch}),null);
});
