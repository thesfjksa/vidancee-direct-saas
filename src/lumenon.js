'use strict';
const {mp4Seconds,validateReferences,quoteGateway}=require('./vercel_models');
const {publicVideoModel}=require('./provider_models');
const {CREDITS_PER_USD}=require('./billing');
const {providerFailureReason}=require('./provider_errors');
const {readBounded}=require('./provider/vercel');
const {redact}=require('./activity_log');

const models={
  dance_2_5:{name:'Dance 2.5',images:30,videos:10,audios:10},
  dance_2_5_flash:{name:'Dance 2.5 Flash',images:10,videos:5,audios:5},
  dance_2_6:{name:'Dance 2.6',images:30,videos:10,audios:10},
  // The Flash variant's reference inputs have not been verified.
  dance_2_6_flash:{name:'Dance 2.6 Flash',images:0,videos:0,audios:0},
  klingx_4_5:{name:'Klingx 4.5 Preview',images:2,videos:0,audios:0,framesOnly:true,promptMax:50000},
  happywanx:{name:'HappyWanx',images:50,videos:10,audios:10},
};
const prefix='dance_video_';
const isModel=id=>typeof id==='string'&&id.startsWith(prefix)&&Object.hasOwn(models,id.slice(prefix.length));
const fail=(message,statusCode=400)=>{throw Object.assign(new Error(message),{statusCode});};
async function api(key,path,body,family='dance'){
  if(!['dance','gt-mage','veo'].includes(family))fail('Invalid service.');
  const multipart=body instanceof FormData;
  const response=await fetch('https://lumenon.ai/api/v2/'+family+'/'+path,{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,...(body&&!multipart?{'Content-Type':'application/json'}:{})},
    body:multipart?body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(45000)
  });
  if(!response.ok){
    let reason='',code=null;
    try{
      const raw=(await readBounded(response,64*1024)).toString('utf8');
      let payload;try{payload=JSON.parse(raw);}catch{}
      if(payload){
        reason=providerFailureReason(payload);
        const rawCode=payload.code||payload.error?.code;
        if(typeof rawCode==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(rawCode))code=rawCode;
      }
      else reason=raw.slice(0,1000);
    }catch{}
    reason=redact(reason).replace(/https?:\/\/[^\s"'<>]+/gi,'[URL removed]').slice(0,1000);
    // Keep web requests provider-neutral (503), but retain the actual upstream
    // status and exact documented quota error for worker classification.
    if(response.status===400&&/^Insufficient quota$/i.test(reason.trim()))code='insufficient_quota';
    const stage=path.split(/[/?]/)[0];
    throw Object.assign(new Error('Video service returned HTTP '+response.status),{
      providerStatus:response.status,statusCode:503,providerMessage:reason,code,
      recoveryStage:'lumenon.'+stage,requestMethod:body?'POST':'GET'
    });
  }
  return response.json();
}
let catalogCache;
async function rawOptions(key,referenceSeconds=0,fresh=false){
  if(!key)fail('Lumenon API key is missing.',503);
  if(!fresh&&!referenceSeconds&&catalogCache?.key===key&&catalogCache.expires>Date.now())return catalogCache.promise;
  const promise=api(key,'options'+(referenceSeconds?'?reference_seconds='+referenceSeconds:'')).then(data=>{
    if(!Array.isArray(data.options))fail('Lumenon returned an invalid options list.',503);
    return data.options;
  });
  if(!referenceSeconds)catalogCache={key,promise,expires:Date.now()+30000};
  return promise;
}
async function options(...args){
  return (await rawOptions(...args)).filter(row=>Object.hasOwn(models,row.model)&&row.in_stock===true&&Number.isInteger(row.price)&&row.price>0&&Number.isInteger(row.duration)&&row.duration>0);
}
function modelFromRows(id,rows,usd){
  const spec=models[id],happy=id==='happywanx',offers=rows.filter(r=>r.model===id);
  if(!offers.length||!(usd>0))fail('This Lumenon model is unavailable.',503);
  const cap=(max,roles,formats,maxBytes)=>({max,min:0,supported:max>0,roles:max>0?roles:[],formats,maxBytes});
  const imageRoles=spec.framesOnly?['start_image','end_image']:['image_references','start_image','end_image'];
  const aspectRatios=['16:9','9:16','1:1','4:3','3:4','21:9'];
  if(!spec.framesOnly&&spec.images)aspectRatios.push('auto');
  const seconds={minSeconds:happy?2:1.8,maxSeconds:happy?45.2:30.2,maxTotalSeconds:happy?45.2:30.2};
  const referenceCapabilities={textOnly:true,totalMax:spec.images+spec.videos+spec.audios,
    image:{...cap(spec.images,imageRoles,['jpg','png','webp'],20000000),minPixels:300,maxPixels:6000,maxAspectRatio:2.5},
    video:{...cap(spec.videos,['video_references'],['mp4'],50000000),...seconds},
    audio:{...cap(spec.audios,['audio_references'],['mp3','wav'],15000000),...seconds}};
  const first=offers.find(r=>r.resolution==='720p'&&r.duration===5)||offers[0];
  return {publicModelId:prefix+id,providerModelId:id,provider:'lumenon',label:spec.name,mediaType:'video',adapterSupported:true,
    inputLimits:{text:{max_chars:spec.promptMax||(happy?24000:15000)}},referenceCapabilities,mediaRoles:referenceCapabilities.image.roles,
    durations:[...new Set(offers.map(r=>r.duration))].sort((a,b)=>a-b),resolutions:[...new Set(offers.map(r=>r.resolution))],
    defaultResolution:first.resolution,defaultDuration:first.duration,aspectRatios,defaultAspectRatio:'16:9',
    lumenonPrices:Object.fromEntries(offers.map(r=>[r.resolution+'/'+r.duration,r.price*usd/100]))};
}
async function catalog(s){
  const rows=await options(s.lumenonApiKey);
  return {video:Object.keys(models).filter(id=>rows.some(r=>r.model===id)).map(id=>{
    const m=modelFromRows(id,rows,s.lumenonUsdPerCredit),v=publicVideoModel(m);
    for(const resolution of v.resolutions)resolution.durations=resolution.durations.filter(d=>m.lumenonPrices[resolution.id+'/'+d.seconds]>0);
    return v;
  })};
}
async function quote(s,input,preview=false){
  if(!s.lumenonEnabled||!isModel(input.model))fail('Lumenon is unavailable.',503);
  const lengths=input.videos?.length?input.videos.map(file=>mp4Seconds(file.data)):preview?(input.previewVideoSeconds||[]):[];
  if(!Array.isArray(lengths)||lengths.some(n=>!Number.isFinite(n)||n<=0))fail('Invalid reference video duration.');
  const referenceSeconds=Math.ceil(Math.floor(lengths.reduce((sum,n)=>sum+n,0)*10)/10);
  if(referenceSeconds>31)fail('Lumenon can quote up to 31 seconds of reference video per request.');
  const rows=await options(s.lumenonApiKey,referenceSeconds),model=modelFromRows(input.model.slice(prefix.length),rows,s.lumenonUsdPerCredit);
  validateReferences(model,input,{forQuote:preview,deferImageFit:true});
  const order=typeof input.referenceOrder==='string'?JSON.parse(input.referenceOrder):input.referenceOrder||[];
  const roles=order.map(r=>r.role),frames=roles.filter(r=>['start_image','end_image'].includes(r));
  if(models[model.providerModelId].framesOnly){
    if(roles.some(role=>!['start_image','end_image'].includes(role)))fail('Choose a start frame and optional end frame for this model.');
    const reused=input.reuseImageIds||[];
    const count=(input.images||[]).length+(typeof reused==='string'?JSON.parse(reused):reused).length;
    if(count>1&&!frames.length)fail('Assign the start and end frames before submitting.');
  }
  if(frames.length&&(!frames.includes('start_image')||new Set(frames).size!==frames.length||frames.length!==roles.length||input.audios?.length||input.videos?.length))fail('Choose a start frame and optional end frame, or ordinary reference files.');
  return {model,quote:{...quoteGateway(model,input,CREDITS_PER_USD),referenceSeconds}};
}
async function upload(key,files){
  const media={};
  for(let offset=0;offset<files.length;offset+=12){
    const batch=files.slice(offset,offset+12);
    const {uploads}=await api(key,'uploads',{files:batch.map(f=>({size:f.media_data.length,content_type:f.mime_type}))});
    if(!Array.isArray(uploads)||uploads.length!==batch.length)fail('Lumenon upload reservation failed.',502);
    for(const [i,file] of batch.entries()){
      const target=uploads[i];
      if(new URL(target.url).protocol!=='https:'||!target.key)fail('Invalid Lumenon upload target.',502);
      const response=await fetch(target.url,{method:'PUT',body:file.media_data,headers:{'Content-Type':target.content_type},redirect:'error',signal:AbortSignal.timeout(120000)});
      if(!response.ok)fail('Lumenon reference upload failed.',502);
      if(['start_image','end_image'].includes(file.media_role))media[file.media_role]=target.key;
      else (media['reference_'+file.media_kind+'s']||=[]).push(target.key);
    }
  }
  return media;
}
module.exports={api,rawOptions,options,modelFromRows,catalog,quote,isModel,upload};
