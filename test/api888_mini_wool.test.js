'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {MINI_WOOL,validateMiniWoolReferences}=require('../src/api888_mini_wool');
const {api888MediaModels,quoteApi888,setApi888MediaRefs}=require('../src/api888_models');
const {Api888Client}=require('../src/provider/api888');
const {Api888Queue}=require('../src/api888_queue');
const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
const {validateReferences}=require('../src/vercel_models');
const ids=Object.keys(MINI_WOOL);
const discover=(id,price)=>api888MediaModels({data:[{id}],pricing:{success:true,group_ratio:{default:1},data:[{model_name:id,quota_type:1,model_price:price,enable_groups:['default']}]}})[0];
const asModel=r=>({...r.options,provider:'api888',providerModelId:r.providerModelId,publicModelId:r.publicModelId,mediaType:'video'});
function wav(seconds){const bytes=8000*seconds*2,b=Buffer.alloc(44+bytes);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(bytes,40);return {mimeType:'audio/wav',data:b};}
function mp4(seconds){const b=Buffer.alloc(32);b.write('mvhd',4);b.writeUInt32BE(1000,20);b.writeUInt32BE(seconds*1000,24);return {mimeType:'video/mp4',data:b};}
test('two exact new SKUs are account-scoped, fixed-price and expose all documented reference types',()=>{
 setApi888MediaRefs(false);
 for(const [id,s] of Object.entries(MINI_WOOL)){
  const r=discover(id,s.price),m=asModel(r);
  assert.equal(m.adapterSupported,true);assert.deepEqual(m.durations,Array.from({length:12},(_,i)=>i+4));assert.equal(m.aspectRatios.length,6);
  assert.equal(quoteApi888(m,{duration:4}).sourceCny,s.price);assert.equal(quoteApi888(m,{duration:15}).sourceCny,s.price);
  assert.equal(m.inputLimits.text.max_chars,5000);
  const caps=m.referenceCapabilities;assert.deepEqual([caps.image.max,caps.video.max,caps.audio.max],[9,3,3]);assert.equal(caps.audio.needsImage,true);
  const stored=serializeProviderModel({id:1,provider:'api888',provider_model_id:id,public_model_id:r.publicModelId,label:r.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(r.options)});
  const pub=publicVideoModel(stored);assert.equal(pub.capabilities.video.max,3);assert.equal(pub.capabilities.audio.maxTotalSeconds,15);assert.equal(pub.capabilities.audio.needsImage,true);
  assert.equal(discover(id,0).options.adapterSupported,false);
 }
 assert.equal(api888MediaModels({data:[{id:'seedance2.5-301010-wool'}]})[0].options.referenceCapabilities.audio.max,0);
});
test('mixed native HTTPS arrays and mention ordering are preserved in one outbound request',()=>{
 const c=new Api888Client(),refs=['image/png','video/mp4','audio/wav'].map((mimeType,i)=>({mimeType,url:'https://media.example.test/ref'+i}));
 for(const [id,s] of Object.entries(MINI_WOOL)){
  const m=asModel(discover(id,s.price)),p=c.videoBody(m,{duration:15,aspectRatio:'16:9',prompt:'@Image1 @Video1 @Audio1'},refs);
  assert.deepEqual(p,{model:id,prompt:'@图1 @视频1 @音频1',duration:15,resolution:s.resolution,ratio:'16:9',size:s.resolution==='480p'?'854x480':'1280x720',images:[refs[0].url],videos:[refs[1].url],audios:[refs[2].url]});
  assert.throws(()=>c.videoBody(m,{duration:4},[refs[2]]),/image or video/);
  assert.throws(()=>c.videoBody(m,{duration:4},Array(4).fill(refs[1])),/at most 3/);
 }
});
test('reject invalid clip duration or audio without visuals before charging',()=>{
 const m=asModel(discover(ids[0],.4));
 assert.doesNotThrow(()=>validateReferences(m,{videos:[mp4(3)],audios:[wav(5),wav(10)]}));
 assert.throws(()=>validateMiniWoolReferences(m,{audios:[wav(2)]}),/reference image or video/);
 assert.throws(()=>validateReferences(m,{videos:[mp4(1)]}),/at least 2 seconds/);
 assert.throws(()=>validateReferences(m,{videos:[mp4(8),mp4(8)]}),/15 seconds/);
 assert.throws(()=>validateReferences(m,{videos:[mp4(3)],audios:[wav(8),wav(8)]}),/15 seconds/);
});

test('Mini Wool-only accounts import the live constant-tier price with video and audio options',async()=>{
 const id=ids[0],client=new Api888Client();
 client.models=async()=>({data:[{id}]});
 client.pricing=async()=>({success:true,group_ratio:{default:1},data:[{
  model_name:id,quota_type:1,model_price:.4,enable_groups:['default'],billing_mode:'tiered_expr',billing_expr:'tier("base",0.40)',
 }]});
 const catalog=await client.catalog();
 const [model]=api888MediaModels(catalog);
 assert.equal(model.options.adapterSupported,true);
 assert.equal(quoteApi888(asModel(model),{duration:15}).sourceCny,.4);
 assert.equal(model.options.referenceCapabilities.video.max,3);
 assert.equal(model.options.referenceCapabilities.audio.max,3);
 const [row]=catalog.pricing.data;
 for(const expr of ['tier("base",0.41)','tier("base",0.40 * u("seconds"))','tier("high",0.40)']){
  row.billing_expr=expr;
  assert.equal(api888MediaModels(catalog)[0].options.adapterSupported,false);
 }
 row.billing_expr='tier("base",0.40)';
 row.enable_groups=['special'];
 assert.equal(api888MediaModels(catalog)[0].options.adapterSupported,false);
});

test('Mini Wool uploads the original video and audio before generation, and stops if an upload fails',async(t)=>{
 const env={APP_URL:process.env.APP_URL,PROVIDER_ASSET_SECRET:process.env.PROVIDER_ASSET_SECRET};
 process.env.APP_URL='https://studio.example.test';
 process.env.PROVIDER_ASSET_SECRET='test-secret';
 t.after(()=>{
  for(const [name,value] of Object.entries(env)){
   if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
 });
 const job={id:'0b0e0c0a-1111-2222-3333-444455556666',media_type:'video'};
 const model=asModel(discover(ids[0],.4));
 const options={duration:4,aspectRatio:'16:9',prompt:'Use the camera movement in @Video1 and voice in @Audio1'};
 const media=[mp4(3),{...wav(3),mimeType:'audio/vnd.wave'},mp4(4)];
 const events=[],submitted=[],uploads=[],requests=[];
 const queue=new Api888Queue();
 queue.log=(_job,event,_message,details)=>events.push({event,details});
 const db={execute:async(sql,args)=>{
  if(sql.startsWith('SELECT position_index,media_kind'))return [media.map((ref,i)=>({position_index:i,mime_type:ref.mimeType}))];
  if(sql.startsWith('SELECT media_data')){
   assert.equal(args[0],job.id);
   return [[{media_data:media[args[1]].data}]];
  }
  assert.match(sql,/UPDATE generations SET status='submitted'/);
  submitted.push(args);
  return [{affectedRows:1}];
 }};
 let rejectAudio=false;
 const urlFor=index=>'https://media.example.test/ref'+index+'?sig=test-signature';
 const client=new Api888Client({apiKey:'k',fetchImpl:async(url,request)=>{
  assert.equal(request.method,'POST');
  assert.equal(request.headers.authorization,'Bearer k');
  if(url==='https://888api.xin/creative/api/reference-media'){
   const index=uploads.length;
   uploads.push([request.headers['content-type'],request.body]);
   if(rejectAudio&&index===1)return Response.json({message:'upload failed'},{status:503});
   return Response.json({success:true,url:urlFor(index)});
  }
  assert.equal(url,'https://888api.xin/v1/videos');
  assert.equal(uploads.length,media.length);
  requests.push(JSON.parse(request.body));
  return Response.json({id:'task_123456'});
 }});
 await queue.send(db,job,client,model,options);
 assert.deepEqual(uploads,[['video/mp4',media[0].data],['audio/wav',media[1].data],['video/mp4',media[2].data]]);
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].videos,[urlFor(0),urlFor(2)]);
 assert.deepEqual(requests[0].audios,[urlFor(1)]);
 assert.equal(requests[0].prompt,'Use the camera movement in @视频1 and voice in @音频1');
 assert.deepEqual(submitted,[[JSON.stringify({requestId:'task_123456'}),'task_123456',job.id]]);
 assert.deepEqual(events[0],{event:'api888.reference_uploaded',details:{videoReferenceCount:2,audioReferenceCount:1}});
 assert.doesNotMatch(JSON.stringify(events),/test-signature/);

 uploads.length=0;
 rejectAudio=true;
 await assert.rejects(queue.send(db,job,client,model,options),error=>{
  assert.equal(error.recoveryStage,'video.reference_upload');
  assert.equal(error.providerStatus,503);
  assert.match(queue.submitFailureMessage(error,job),/Credits were refunded/);
  return true;
 });
 assert.equal(uploads.length,2);
 assert.equal(requests.length,1);
 assert.equal(submitted.length,1);
});
