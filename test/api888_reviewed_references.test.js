'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {REF,validateReviewedReferences}=require('../src/api888_reviewed_references');
const {api888MediaModels,setApi888MediaRefs}=require('../src/api888_models');
const {Api888Client}=require('../src/provider/api888');
const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
const model=id=>{const r=api888MediaModels({data:[{id}]})[0];return {...r.options,provider:'api888',providerModelId:id,mediaType:'video'};};
const source=(kind)=>({mimeType:{image:'image/png',video:'video/mp4',audio:'audio/wav'}[kind],url:'https://media.example.test/'+kind});
function mp4(seconds){const b=Buffer.alloc(32);b.write('mvhd',4);b.writeUInt32BE(1000,20);b.writeUInt32BE(seconds*1000,24);return {mimeType:'video/mp4',data:b};}
function wav(seconds){const bytes=16000*seconds,b=Buffer.alloc(44+bytes);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(bytes,40);return {mimeType:'audio/wav',data:b};}
test('reviewed per-SKU references work with legacy global switch off',()=>{
 setApi888MediaRefs(false);
 const c=new Api888Client();
 for(const [id,s] of Object.entries(REF)){
  const m=model(id);assert.equal(m.adapterSupported,true,id);
  assert.deepEqual([m.referenceCapabilities.image.max,m.referenceCapabilities.video.max,m.referenceCapabilities.audio.max],[s.images,s.videos,s.audios],id);
  const refs=[source('image'),...(s.videos?[source('video')]:[]),...(s.audios?[source('audio')]:[])];
  if(s.needsLivePrice)m.api888.priceSource='888api-public-default';
  const b=c.videoBody(m,{duration:m.defaultDuration,prompt:'@Image1'},refs);
  assert.deepEqual(b[s.imageField||'images'],[refs[0].url],id);
  if(s.videos)assert.deepEqual(b[s.videoField||'videos'],[source('video').url],id);
  else assert.throws(()=>c.videoBody(m,{duration:m.defaultDuration},[source('video')]),/at most 0/);
  if(s.audios)assert.deepEqual(b[s.audioField||'audios'],[source('audio').url],id);
 }
 assert.equal(model('seedance2.5-301010-wool').referenceCapabilities.video.max,0);
});
test('reference audio visual prerequisites and combined duration validated before paid generation',()=>{
 const m=model('seedance2.0-933-c4-mini');
 assert.doesNotThrow(()=>validateReviewedReferences(m,{videos:[mp4(6)],audios:[wav(9)]}));
 assert.throws(()=>validateReviewedReferences(m,{videos:[mp4(8)],audios:[wav(8)]}),/together/);
 const a=model('seedance2.0-903');
 assert.throws(()=>validateReviewedReferences(a,{audios:[wav(4)]}),/reference image/);
 assert.throws(()=>validateReviewedReferences(a,{reuseImageIds:[1],audios:[wav(16)]}),/15 seconds/);
});
test('existing imported row refreshes reference fields, preserving account status and billing',()=>{
 const id='seedance2.0-903',r=api888MediaModels({data:[{id}]})[0];
 const old={...r.options,referenceCapabilities:{image:r.options.referenceCapabilities.image,video:{supported:false,max:0},audio:{supported:false,max:0}},api888:{...r.options.api888,sourceCny:3.1,audioField:null}};
 const m=serializeProviderModel({id:1,provider:'api888',provider_model_id:id,public_model_id:r.publicModelId,label:r.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(old)});
 assert.equal(m.api888.sourceCny,3.1);assert.equal(m.api888.audioField,'audios');
 assert.equal(publicVideoModel(m).capabilities.audio.max,3);
});
