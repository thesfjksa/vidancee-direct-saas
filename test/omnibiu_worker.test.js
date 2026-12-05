'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {mediaModel,points}=require('../src/omnibiu_live');
const {modelFor}=require('../src/omnibiu_catalog');
const {OmniBiuQueue}=require('../src/omnibiu_queue');
const {keyFingerprint}=require('../src/provider/omnibiu');
const {quoteGateway}=require('../src/vercel_models');
const key='mock-key',id='newmodel_sd20_fast900',spec=modelFor(id);
const cap={model:spec.id,available:true,billing_unit:'video',points_per_yuan:100,sale_points:147,resolutions:['720p'],min_duration:4,max_duration:15,aspect_ratios:['16:9','9:16'],modes:['text_to_video','multi_image_to_video'],max_images:9,max_videos:0,max_audios:0,max_materials:9,max_reference_image_bytes:15728640,max_prompt_chars:15000};
const row=()=>({...mediaModel(spec,cap,key).options,ready:true,provider:'omnibiu',providerModelId:spec.id,mediaType:'video'});
const opts={duration:4,resolution:'720p',aspectRatio:'9:16',generateAudio:true,model:{providerModelId:spec.id}};
const job={id:'job1',model:id,prompt:'Ocean',media_type:'video',provider_cost:1.47,generation_options:JSON.stringify(opts)};
test('verified price and availability gate',()=>{
 const m=row();assert.equal(m.adapterSupported,true);assert.equal(points(m,opts),147);assert.equal(quoteGateway(m,opts,6720).cost,1412);
 for(const c of [{...cap,available:false},{...cap,sale_points:148},{...cap,billing_unit:'unknown'}])assert.equal(mediaModel(spec,c,key).options.adapterSupported,false);
});
test('queue persists exact paid request first and does not replay an ambiguous response',async()=>{
 const writes=[];let submits=0;
 const q=new OmniBiuQueue({getModel:async()=>row(),refund:async()=>assert.fail('unknown outcome must not refund')});q.references=async()=>[];q.log=()=>{};
 const db={execute:async(sql,args)=>{writes.push({sql,args});return [{affectedRows:1}];}};
 const client={apiKey:key,capabilities:async()=>cap,submit:async(model,payload,key)=>{submits++;assert.match(writes[0].sql,/provider_operation/);assert.deepEqual(JSON.parse(writes[0].args[0]).payload,payload);assert.equal(key,'cmm-job1');throw Error('connection lost');}};
 await q.submit(db,job,client);assert.equal(submits,1);
 const op=JSON.parse(writes[0].args[0]);assert.equal(op.payload.max_points,147);assert.equal(writes[1].args[0],null);
 await assert.rejects(q.pollJob(db,client,{...job,provider_operation:JSON.stringify(op),provider_job_id:null}),/reconciliation/);assert.equal(submits,1);
});
test('original successful task downloads and completes; failed task refunds',async()=>{
 let completed=0,refunded=0,cleaned=0;
 const q=new OmniBiuQueue({stage:async()=>({cleanup:async()=>cleaned++}),refund:async()=>refunded++});q.complete=async()=>completed++;
 const j={...job,provider_job_id:'remote1',provider_operation:JSON.stringify({model:spec.id,credential:keyFingerprint(key)})};
 const client={apiKey:key,task:async()=>({id:'remote1',status:'succeeded'}),result:async()=>new Response('video')};
 await q.pollJob({},client,j);assert.equal(completed,1);assert.equal(cleaned,1);
 await q.pollJob({}, {...client,task:async()=>({id:'remote1',status:'failed'})},j);assert.equal(refunded,1);
});

test('live capability report exposes availability and rates, not credential or raw response',async()=>{
 const {OmniBiuClient}=require('../src/provider/omnibiu');const c=new OmniBiuClient({apiKey:key,fetchImpl:async()=>new Response('{}')});c.models=async()=>[];c.capabilities=async id=>id===spec.id?cap:{model:id,available:false};const rows=await c.inspect();assert.equal(rows[0].ready,true);assert.deepEqual(rows[0].rates,{'720p':147});assert.equal(rows[1].ready,false);assert.ok(!JSON.stringify(rows).includes(key));
});
