'use strict';
// Contract snapshot from the owner-supplied OmniBiu public API documentation.
// Availability and actual price must be checked with the account before enablement.
const BASE_URL='https://www.omnibiu.com/api/public/v1';
const ASPECTS=Object.freeze(['16:9','9:16','1:1','4:3','3:4','21:9']);
const MODELS=Object.freeze([
 {id:'sd20-fast-900',publicId:'newmodel_sd20_fast900',label:'Seedance 2.0 Fast 900',min:4,max:15,points:{'720p':147},unit:'request',promptMax:15000,images:9,videos:0,audios:0,total:9,imageMiB:15,videoMiB:100,audioMiB:15,forceAudio:true,documentedAvailable:true},
 {id:'sd25-stable',publicId:'newmodel_sd25_stable',label:'Seedance 2.5 Full Power Stable',min:5,max:30,points:{'480p':450,'720p':530,'1080p':850,'4k':1150},unit:'request',promptMax:15000,images:30,videos:10,audios:10,total:50,imageMiB:20,videoMiB:100,audioMiB:10,videoMin:2,videoTotal:30,audioMin:2,audioTotal:30,documentedAvailable:true},
 {id:'sd25-n',publicId:'newmodel_sd25_relay',label:'Seedance 2.5 Official Relay',min:5,max:30,points:{'480p':21,'720p':30,'1080p':42,'4k':52},unit:'second',promptMax:15000,images:30,videos:10,audios:10,total:50,imageMiB:20,videoMiB:100,audioMiB:10,videoMin:2,videoTotal:15,audioMin:1,audioTotal:15,documentedAvailable:true},
 {id:'magi2',publicId:'newmodel_magi2',label:'MAGI-2',min:5,max:30,points:{'1080p':300},unit:'request',promptMax:20000,images:10,videos:5,audios:5,total:20,imageMiB:20,videoMiB:100,audioMiB:15,videoMin:2,videoTotal:15,audioMin:1,audioTotal:15,referenceRequired:true,documentedAvailable:false}
].map(m=>Object.freeze({...m,points:Object.freeze(m.points)})));
function modelFor(id){const model=MODELS.find(m=>m.id===id||m.publicId===id);if(!model)throw Error('Unsupported video model.');return model;}
function quotePoints(id,resolution,duration){
 const m=modelFor(id),r=String(resolution||'').toLowerCase();
 if(!Object.hasOwn(m.points,r)||!Number.isInteger(duration)||duration<m.min||duration>m.max)throw Error('Unsupported video resolution or duration.');
 return m.points[r]*(m.unit==='second'?duration:1);
}
const TYPES={image:['image/png','image/jpeg','image/webp'],video:['video/mp4','video/quicktime','video/webm'],audio:['audio/mpeg','audio/mp3','audio/wav','audio/x-wav']};
function validateReferences(id,refs){
 const m=modelFor(id),counts={image:0,video:0,audio:0},seconds={video:0,audio:0};
 if(!Array.isArray(refs)||refs.length>m.total)throw Error('Too many reference files.');
 for(const r of refs){
  if(!Object.hasOwn(counts,r.kind))throw Error('Unsupported reference type.');
  counts[r.kind]++;
  if(counts[r.kind]>m[r.kind==='video'?'videos':r.kind==='audio'?'audios':'images'])throw Error('Too many '+r.kind+' references.');
  if(r.mimeType&&!TYPES[r.kind].includes(r.mimeType.toLowerCase()))throw Error('Unsupported reference format.');
  if(r.sizeBytes!=null&&(!Number.isFinite(r.sizeBytes)||r.sizeBytes<=0||r.sizeBytes>m[r.kind+'MiB']*1024*1024))throw Error('Reference file exceeds size limit.');
  if(r.kind!=='image'&&r.seconds!=null){
   if(!Number.isFinite(r.seconds)||r.seconds<m[r.kind+'Min'])throw Error('Reference duration is too short.');
   seconds[r.kind]+=r.seconds;
   if(seconds[r.kind]>m[r.kind+'Total'])throw Error('Combined reference duration exceeds limit.');
  }
 }
 if((m.referenceRequired||counts.audio)&&!counts.image&&!counts.video)throw Error('An image or video reference is required.');
 return counts.video||counts.audio?'reference_to_video':counts.image?'multi_image_to_video':'text_to_video';
}
function buildPayload(id,options,refs=[]){
 const m=modelFor(id);
 const {duration,resolution,aspectRatio,prompt}=options;
 const max_points=quotePoints(m.id,resolution,duration);
 if(typeof prompt!=='string'||!prompt.trim()||prompt.length>m.promptMax)throw Error('Invalid prompt length.');
 if(!ASPECTS.includes(aspectRatio))throw Error('Unsupported aspect ratio.');
 const mode=validateReferences(m.id,refs);
 const material_ids=refs.map(r=>{
  if(r.status!=='ready'||typeof r.id!=='string'||!r.id||r.id.length>191)throw Error('Reference is not ready.');
  return r.id;
 });
 return {model:m.id,mode,prompt,duration_seconds:duration,resolution:resolution.toLowerCase(),aspect_ratio:aspectRatio,generate_audio:m.forceAudio||options.generateAudio===true,...(material_ids.length?{material_ids}:{}),max_points};
}
module.exports={BASE_URL,ASPECTS,MODELS,modelFor,quotePoints,validateReferences,buildPayload};
