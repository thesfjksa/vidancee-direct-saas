'use strict';
const {MODELS,modelFor,ASPECTS}=require('./omnibiu_catalog');
const {keyFingerprint}=require('./provider/omnibiu');
const {CNY_PER_USD}=require('./billing');
const isOmniBiuModel=id=>MODELS.some(m=>m.publicId===id);
function unitOf(s){
 const u=String(s||'').toLowerCase();
 if(['second','seconds','per_second','sec','秒'].includes(u))return 'second';
 if(['request','per_request','video','per_video','clip','per_clip','generation','per_generation','task','per_task','job','per_job','item','per_item','条','次'].includes(u))return 'request';
 return null;
}
function int(v){return typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:null;}
function rateFor(cap,res,m){
 const by=cap.pricing_by_resolution;
 const entry=Array.isArray(by)?by.find(x=>x?.resolution===res):by?.[res];
 const value=int(entry)||int(entry?.sale_points)||int(entry?.points)||int(entry?.regular_points)||
   (Object.keys(m.points).length===1?int(cap.sale_points)||int(cap.regular_points):null);
 return value;
}
function mediaModel(m,cap,key){
 const valid=cap?.model===m.id&&cap.available===true&&unitOf(cap.billing_unit)===m.unit&&Number(cap.points_per_yuan)===100;
 const rates={};
 for(const r of Object.keys(m.points)){
  const rate=rateFor(cap||{},r,m);
  if(valid&&Array.isArray(cap.resolutions)&&cap.resolutions.includes(r)&&rate&&rate<=m.points[r])rates[r]=rate;
 }
 const min=Math.max(m.min,Number(cap?.min_duration)||m.min),max=Math.min(m.max,Number(cap?.max_duration)||m.max);
 const durations=Number.isInteger(min)&&Number.isInteger(max)&&min<=max?Array.from({length:max-min+1},(_,i)=>min+i):[];
 const aspectRatios=ASPECTS.filter(r=>Array.isArray(cap?.aspect_ratios)&&cap.aspect_ratios.includes(r));
 const modes=Array.isArray(cap?.modes)?cap.modes:[];
 const text=modes.includes('text_to_video')&&!m.referenceRequired;
 const image=modes.includes('multi_image_to_video')||modes.includes('reference_to_video');
 const mixed=modes.includes('reference_to_video');
 const maxFor=(k,n)=>Number.isInteger(cap?.[k])&&cap[k]>=0?Math.min(n,cap[k]):0;
 // Relay advertises reference-video pricing fields without a documented rate
 // structure. Until the scope is verified, do not sell that input combination.
 const videoPriceVerified=m.id!=='sd25-n'||['output','output_only','output_seconds'].includes(cap?.pricing_scope);
 const counts={image:image?maxFor('max_images',m.images):0,video:mixed&&videoPriceVerified?maxFor('max_videos',m.videos):0,audio:mixed?maxFor('max_audios',m.audios):0};
 const resolutions=Object.keys(rates);
 const ready=!!(valid&&resolutions.length&&durations.length&&aspectRatios.length&&(text||counts.image||counts.video));
 const caps={textOnly:text,totalMax:maxFor('max_materials',m.total)};
 for(const kind of ['image','video','audio']){
  const formats={image:['png','jpeg','jpg','webp'],video:['mp4','mov','webm'],audio:['mp3','wav']}[kind];
  const roles={image:['image_references'],video:['reference_video'],audio:['reference_audio']}[kind];
  const bytes=maxFor('max_reference_'+kind+'_bytes',m[kind+'MiB']*1024*1024);
  caps[kind]={supported:counts[kind]>0&&bytes>0,max:bytes?counts[kind]:0,min:0,roles:bytes&&counts[kind]?roles:[],formats,maxBytes:bytes,...(kind==='audio'?{needsImage:true}:{}),...(kind!=='image'?{minSeconds:m[kind+'Min'],maxTotalSeconds:m[kind+'Total']}: {})};
 }
 const supported=ready&&(text||caps.image.supported||caps.video.supported);
 return {providerModelId:m.id,publicModelId:m.publicId,label:m.label,mediaType:'video',options:{
  catalogVerified:true,adapterSupported:supported,setupReason:supported?'':'Unavailable or unverified live capability/pricing',eligibility:{status:supported?'eligible':'ineligible'},gatewayType:'video',
  durations,resolutions,aspectRatios,defaultDuration:durations[0],defaultResolution:resolutions.includes('720p')?'720p':resolutions[0],defaultAspectRatio:aspectRatios.includes('16:9')?'16:9':aspectRatios[0],
  supportsAudio:true,inputLimits:{text:{max_chars:Math.min(m.promptMax,Number(cap?.max_prompt_chars)||m.promptMax)}},referenceCapabilities:caps,
  supportedOperations:[...(text?['text-to-video']:[]),...(caps.image.supported||caps.video.supported?['reference-to-video']:[])],
  omnibiu:{rates,unit:m.unit,modes,credential:keyFingerprint(key),referenceVideoPriceVerified:videoPriceVerified,verifiedAt:Date.now()}
 }};
}
async function liveModels(client){
 return Promise.all(MODELS.map(async m=>{try{return mediaModel(m,await client.capabilities(m.id),client.apiKey);}catch{return mediaModel(m,null,client.apiKey);}}));
}
function fresh(model,key,now=Date.now()){
 return !!(model?.ready&&key&&model.omnibiu?.credential===keyFingerprint(key)&&Number.isFinite(model.omnibiu?.verifiedAt)&&now-model.omnibiu.verifiedAt<30*60000);
}
function points(model,chosen){
 const rate=model.omnibiu?.rates?.[chosen.resolution];
 if(!int(rate))throw Object.assign(Error('Model price is unavailable.'),{statusCode:409});
 return rate*(model.omnibiu.unit==='second'?chosen.duration:1);
}
function usd(model,chosen){return points(model,chosen)/100/CNY_PER_USD;}
function checkRefs(model,refs){
 const caps=model.referenceCapabilities;
 const counts={image:0,video:0,audio:0};
 for(const r of refs){if(!Object.hasOwn(counts,r.kind))throw Error('Unsupported reference.');counts[r.kind]++;if(counts[r.kind]>caps[r.kind].max)throw Error('Too many '+r.kind+' references.');}
 if(refs.length>caps.totalMax||(!caps.textOnly||counts.audio)&&!counts.image&&!counts.video)throw Error('Invalid reference selection.');
}
module.exports={isOmniBiuModel,mediaModel,liveModels,fresh,points,usd,checkRefs};
