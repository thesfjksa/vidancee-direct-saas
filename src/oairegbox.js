'use strict';
const {trimMp4}=require('./mp4_trim');
const {validateReferences,quoteGateway,mp4Seconds}=require('./vercel_models');
const {publicVideoModel}=require('./provider_models');
const {CREDITS_PER_USD,CNY_PER_USD}=require('./billing');
const {readBounded}=require('./provider/vercel');
const name='muse-video-2.0',code='ID82610',rate=0.03;
const cap=(max,roles,formats,maxBytes)=>({supported:true,min:0,max,roles,formats,maxBytes});
const image=cap(20,['image_references','start_image','end_image'],['jpg','png','webp'],20000000);
const model={
  publicModelId:'muse_video_2',providerModelId:name+'@'+code,provider:'oairegbox',label:'Muse 2',
  mediaType:'video',adapterSupported:true,defaultResolution:'720p',resolutions:['720p'],
  defaultDuration:5,durations:Array.from({length:27},(_,i)=>4+i),
  defaultAspectRatio:'16:9',aspectRatios:['16:9','9:16','1:1','4:3','3:4','21:9'],
  pricing:{video_duration_pricing:[{resolution:'720p',cost_per_second:rate/CNY_PER_USD}]},
  mediaRoles:image.roles,referenceCapabilities:{textOnly:true,totalMax:30,image,
    video:cap(5,['video_references'],['mp4'],19000000),
    audio:cap(5,['audio_references'],['mp3','wav'],15000000)}
};
const isModel=id=>id===model.publicModelId;
function unavailable(){throw Object.assign(Error('Muse 2 is temporarily unavailable. Refresh and try again.'),{statusCode:503});}
function verify(data){
  const row=data?.success&&data.data?.find(r=>r.model_name===name);
  const src=row?.listings?.find(l=>l.code===code);
  const tier=src?.capabilities?.resolutions?.find(r=>r.tier==='720p'&&r.is_default);
  // The configured rate is a cost ceiling, not an exact upstream price.
  // Safe discounts must not remove this model or stop an already quoted job.
  const withinBudget=price=>typeof price==='number'&&Number.isFinite(price)&&price>0&&price<=rate;
  if(row?.billing_mode!=='per_second'||!withinBudget(tier?.price)||!withinBudget(src?.flat?.model_price)||
     src.flat.group_ratio!==1||src.group_ratio!==1||!(src.pool_status?.available>0))unavailable();
}
let expires=0;
async function check(fresh=false){
  if(!fresh&&Date.now()<expires)return;
  expires=0;
  try{
    const response=await fetch('https://newapi.oairegbox.cc/api/pricing',{redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok)unavailable();
    verify(JSON.parse((await readBounded(response,5*1024*1024)).toString('utf8')));
    expires=Date.now()+60000;
  }catch{unavailable();}
}
async function catalog(s){
  if(!s.oairegboxEnabled||!s.oairegboxApiKey)return {video:[]};
  await check();
  return {video:[publicVideoModel(model)]};
}
// A per-reference precaution for Muse workspace duration rejections.
// Never reduce the requested output duration or share the cap between clips.
function prepareVideos(files,duration){
  const limit=Math.min(Number(duration),9.9),notices=[];
  const videos=(files||[]).map((file,index)=>{
    try{
      const result=trimMp4(file.data,limit,{strict:true});
      if(!result.trimmed)return file;
      const length=mp4Seconds(result.data);
      if(!(length>0&&length<=limit))throw Error('Invalid cut');
      notices.push({filename:String(file.filename||'video'),fromSeconds:mp4Seconds(file.data),toSeconds:length});
      return {...file,data:result.data};
    }catch{
      throw Object.assign(Error('Could not prepare reference video '+(index+1)+'. Please export it as a standard MP4 and upload it again.'),{statusCode:400});
    }
  });
  return {videos,notices};
}
async function quote(s,input,preview=false){
  if(!s.oairegboxEnabled||!s.oairegboxApiKey||!isModel(input.model))unavailable();
  validateReferences(model,input,{forQuote:preview});
  const order=typeof input.referenceOrder==='string'?JSON.parse(input.referenceOrder):input.referenceOrder||[];
  const frames=order.map(r=>r.role).filter(role=>['start_image','end_image'].includes(role));
  if(frames.length&&(!frames.includes('start_image')||new Set(frames).size!==frames.length||frames.length!==order.length||input.audios?.length))
    throw Object.assign(Error('Choose a start frame and optional end frame, or separate references.'),{statusCode:400});
  const quote=quoteGateway(model,input,CREDITS_PER_USD);
  await check();
  return preview?{model,quote}:{model,quote,...prepareVideos(input.videos,quote.duration)};
}
module.exports={model,isModel,verify,check,catalog,quote};
