'use strict';
// Reviewed against https://888api.xin/docs and /docs-next/ on 2026-12-05.
// Explicit public API mappings, not theoretical model/plugin capabilities.
// Do not infer support for an unlisted SKU or one marked under maintenance.
const common933={images:9,videos:3,audios:3,combinedSeconds:15};
const audio903={images:9,videos:0,audios:3,audioSeconds:15,visual:'image'};
const REF=Object.freeze({
 'w3-c1':{images:10,videos:3,audios:3},
 'seedance2.0-933':{...common933,total:12},
 'seedance2.0-933-economy':{...common933,total:12},
 'seedance2.0-933-c4-mini':{...common933,total:15},
 'seedance2.0-933-c5-fast':{...common933,promptMax:8000},
 'seedance2.0-933-c7-fast-stable':{...common933},
 'seedance2.0-933-c8-full':{...common933,promptMax:8000},
 'sd_2.0_mini_special':{images:9,videos:3,audios:3,videoSeconds:15,audioSeconds:15,visual:'any',promptMax:5000,imageField:'image_urls',videoField:'video_urls',audioField:'audio_urls'},
 'seedance2.0-903':{...audio903},
 'seedance2.0-903-fast':{...audio903},
 'seedance2.0-903-mini':{...audio903},
 'seedance2.5-301010-full':{images:30,videos:10,audios:10,videoSeconds:15},
 'seedance2.5-480p-turbo':{images:30,videos:10,audios:10,videoSeconds:30,audioSeconds:30,combinedSeconds:30,total:50,visual:'image'},
 'mm-sd2.5-720p-v1':{images:30,videos:0,audios:10,audioSeconds:15,promptMax:15000},
 'seedance2.5-720p-novid-sec':{images:30,videos:0,audios:10,visual:'image'},
 'seedance2.5-flash-720p':{images:10,videos:0,audios:5,audioSeconds:30},
 'yy-seedance2.5-480p':{images:30,videos:0,audios:10},
 'yy-seedance2.5-720p':{images:30,videos:0,audios:10},
 // New docs have conflicting 15/30s totals; use stricter per-type limit.
 'sd2.5-720p-full':{images:30,videos:3,audios:5,videoSeconds:15,audioSeconds:15,combinedSeconds:30,total:30},
 // Current docs disagree on rate; sync live price before offering A/V.
 'wan30-720p':{images:10,videos:5,audios:5,combinedSeconds:15,needsLivePrice:true}
});
const spec=id=>Object.hasOwn(REF,id)?REF[id]:null;
function applyReferenceLimits(caps,s){
 if(!s)return caps;
 if(s.total)caps.totalMax=s.total;
 if(s.videoSeconds||s.combinedSeconds)caps.video.maxTotalSeconds=s.videoSeconds||s.combinedSeconds;
 if(s.audioSeconds||s.combinedSeconds)caps.audio.maxTotalSeconds=s.audioSeconds||s.combinedSeconds;
 if(s.visual)caps.audio.needsImage=true;
 return caps;
}
function validateSelection(s,counts,{duration}={}){
 if(!s)return;
 const bad=message=>Object.assign(Error(message),{statusCode:400});
 const {images,videos,audios}=counts;
 if(audios&&((s.visual==='image'&&!images)||(s.visual==='any'&&!images&&!videos)))throw bad(s.visual==='image'?'Add a reference image to use reference audio.':'Add a reference image or video to use reference audio.');
 if(s.total&&images+videos+audios>s.total)throw bad('Too many total reference files for this model.');
 if(s.minOutputWithRefs&&Number(duration)<s.minOutputWithRefs&&(videos||audios||images>9))throw bad('Choose at least '+s.minOutputWithRefs+' seconds with these references.');
}
function validateReviewedReferences(model,input,{forQuote=false}={}){
 const s=spec(model.providerModelId);
 if(!s||forQuote)return;
 const images=input.images||[],videos=input.videos||[],audios=input.audios||[];
 const reuse=typeof input.reuseImageIds==='string'?JSON.parse(input.reuseImageIds||'[]'):input.reuseImageIds||[];
 const bad=message=>Object.assign(Error(message),{statusCode:400});
 if(s.needsLivePrice&&(videos.length||audios.length)&&model.api888?.priceSource!=='888api-public-default')throw bad('Reference pricing requires a current model sync.');
 validateSelection(s,{images:images.length+reuse.length,videos:videos.length,audios:audios.length},input);
 const {mp4Seconds}=require('./vercel_models');
 const {mp3Seconds,wavSeconds}=require('./wxksai_references');
 let total=0;
 for(const [kind,files,limit] of [['video',videos,s.videoSeconds],['audio',audios,s.audioSeconds]]){
  if(!files.length||(!limit&&!s.combinedSeconds))continue;
  let seconds=0;
  for(const f of files){
   let n;
   try{n=kind==='video'?mp4Seconds(f.data):/mpeg|mp3/.test(f.mimeType)?mp3Seconds(f.data):wavSeconds(f.data);}catch{}
   if(!Number.isFinite(n)||n<=0)throw bad('Could not read reference '+kind+' duration.');
   seconds+=n;
  }
  if(limit&&seconds>limit+.05)throw bad('Reference '+kind+' clips must total no more than '+limit+' seconds.');
  total+=seconds;
 }
 if(s.combinedSeconds&&total>s.combinedSeconds+.05)throw bad('Reference audio and video together must total no more than '+s.combinedSeconds+' seconds.');
}
module.exports={REF,spec,applyReferenceLimits,validateSelection,validateReviewedReferences};
