'use strict';
// 888api.xin/docs, reviewed December 5, 2026: these two exact new SKUs
// advertise native images/videos/audios. Do not enable old gateway mappings.
const MINI_WOOL=Object.freeze({
 'seedance2.0mini-480p-wool':{price:.4,resolution:'480p',label:'Seedance 2.0 Mini Wool 480p'},
 'seedance2.0mini-720p-wool':{price:.6,resolution:'720p',label:'Seedance 2.0 Mini Wool 720p'}
});
const isMiniWool=id=>Object.hasOwn(MINI_WOOL,id);
function validateMiniWoolReferences(model,input,{forQuote=false}={}){
 if(!isMiniWool(model.providerModelId)||forQuote)return;
 const images=input.images||[],videos=input.videos||[],audios=input.audios||[];
 const reuse=typeof input.reuseImageIds==='string'?JSON.parse(input.reuseImageIds||'[]'):input.reuseImageIds||[];
 const bad=message=>Object.assign(Error(message),{statusCode:400});
 if(audios.length&&!images.length&&!videos.length&&!reuse.length)throw bad('Add a reference image or video to use reference audio.');
 const {mp4Seconds}=require('./vercel_models');
 const {mp3Seconds,wavSeconds}=require('./wxksai_references');
 for(const [kind,files] of [['video',videos],['audio',audios]]){
  let total=0;
  for(const file of files){
   let seconds;
   try{seconds=kind==='video'?mp4Seconds(file.data):/mpeg|mp3/.test(file.mimeType)?mp3Seconds(file.data):wavSeconds(file.data);}catch{}
   if(!Number.isFinite(seconds)||seconds<2)throw bad('Each reference '+kind+' must be at least 2 seconds long and have readable duration.');
   total+=seconds;
  }
  if(total>15.05)throw bad('Reference '+kind+' clips must total no more than 15 seconds.');
 }
}
module.exports={MINI_WOOL,isMiniWool,validateMiniWoolReferences};
