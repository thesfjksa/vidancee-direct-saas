'use strict';
const {selection,quoteGateway,validateReferences}=require('./vercel_models');
const {publicVideoModel}=require('./provider_models');
const {CREDITS_PER_USD}=require('./billing');
const {readBounded}=require('./provider/vercel');
const id='muse_video_2_sv28', upstream='muse-video-2.0-3-30s-per-second';
const channelId='muse_video_2_channel_1',channelUpstream='muse-sv1';
const economy=require('./novai_economy');
const exclusiveId='exclusive_video_sv47',exclusiveUpstream='muse-video-v3',exclusivePrice=10000; // safety ceiling; actual charge always comes from a live quote
const cinemaId='cinema_video_sv4',cinemaUpstream='cinema-video-5-20s';
const cinemaDurations=[10,15,20,30],cinemaRatios=['16:9','9:16','1:1'];
const isModel=value=>value===exclusiveId||value===cinemaId;
const CHANNEL_PRICES={5:300,8:360,10:360,15:540,20:900,25:1140,30:1380};
const CHANNEL_DURATIONS=Object.keys(CHANNEL_PRICES).map(Number);
const CHANNEL_MAX_ESTIMATE=10000; // safety bound on live reference-inclusive quotes, not a tariff
const isChannel=value=>value===channelId||value===channelUpstream;
const publicIdForUpstream=value=>value===cinemaUpstream?cinemaId:value===exclusiveUpstream?exclusiveId:value===economy.UPSTREAM?economy.ID:value===upstream?id:value===channelUpstream?channelId:null;
// The published SV28 range is 45–440 credits; keep the existing 30s
// conservative ceiling as an account-wide sanity bound, not a per-duration tariff.
const MAX_ESTIMATE_CREDITS=450;
const fail=(message,statusCode=503)=>{throw Object.assign(Error(message),{statusCode});};
const cap=(max,roles,formats,maxBytes)=>({supported:true,min:0,max,roles,formats,maxBytes});
function modelFor(s,selected=id){
  const rate=Number(s.novaiUsdPerCredit);
  if(!s.novaiEnabled||!s.novaiApiKey||!Number.isFinite(rate)||rate<=0)fail('This model is unavailable.');
  if(selected===cinemaId)return {provider:'novai',publicModelId:cinemaId,providerModelId:cinemaUpstream,label:'Cinema 4',mediaType:'video',adapterSupported:true,
    defaultResolution:'720p',resolutions:['720p','1080p'],defaultDuration:10,durations:cinemaDurations,
    defaultAspectRatio:'16:9',aspectRatios:cinemaRatios,inputLimits:{text:{max_chars:50000}},
    mediaRoles:['image_references','start_image','end_image'],referenceCapabilities:{textOnly:true,totalMax:4,
      image:cap(4,['image_references','start_image','end_image'],['jpg','png','webp'],10000000)}};
  if(selected===exclusiveId)return {provider:'novai',publicModelId:exclusiveId,providerModelId:exclusiveUpstream,label:'Exclusive Video',mediaType:'video',adapterSupported:true,
    defaultResolution:'720p',resolutions:['720p','1080p'],defaultDuration:10,durations:Array.from({length:21},(_,i)=>i+4),
    defaultAspectRatio:'9:16',aspectRatios:['9:16','16:9','1:1','4:3','3:4','21:9'],inputLimits:{text:{max_chars:4000}},
    pricing:{video_duration_pricing:[{cost_per_second:51*rate}]},
    mediaRoles:['image_references','start_image','end_image'],referenceCapabilities:{textOnly:true,totalMax:21,image:cap(20,['image_references','start_image','end_image'],['jpg','png','webp'],10000000),audio:{...cap(1,['audio_references'],['mp3','wav','m4a'],15000000),needsImage:true}}};
  if(selected===economy.ID)return {provider:'novai',publicModelId:economy.ID,providerModelId:economy.UPSTREAM,label:'Muse 2',mediaType:'video',adapterSupported:true,
    defaultResolution:'720p',resolutions:['720p'],defaultDuration:5,durations:Array.from({length:28},(_,i)=>i+3),
    defaultAspectRatio:'16:9',aspectRatios:['16:9','9:16','1:1','4:3','3:4','21:9'],
    inputLimits:{text:{max_chars:8000}},pricing:{video_duration_pricing:[{resolution:'720p',cost_per_second:15*rate}]},
    mediaRoles:['image_references','start_image','end_image'],referenceCapabilities:{textOnly:true,totalMax:10,
      image:cap(10,['image_references','start_image','end_image'],['jpg','png','webp'],10000000),
      video:{...cap(3,['video_references'],['mp4'],20000000),minSeconds:4,maxTotalSeconds:30},
      audio:cap(3,['audio_references'],['mp3'],15000000)}};
  if(selected!==id&&selected!==channelId)fail('This model is unavailable.');
  if(selected===channelId)return {provider:'novai',publicModelId:channelId,providerModelId:channelUpstream,label:'Muse 2 · Channel 1',mediaType:'video',adapterSupported:true,
    defaultResolution:'720p',resolutions:['720p'],defaultDuration:5,durations:CHANNEL_DURATIONS,
    defaultAspectRatio:'16:9',aspectRatios:['16:9','9:16','1:1','4:3','3:4','21:9'],
    inputLimits:{text:{max_chars:8000}},pricing:{video_duration_prices:CHANNEL_DURATIONS.map(duration=>({duration,cost:CHANNEL_PRICES[duration]*rate}))},
    mediaRoles:['image_references','start_image','end_image'],referenceCapabilities:{textOnly:true,totalMax:30,
      image:cap(20,['image_references','start_image','end_image'],['jpg','png','webp'],10000000),
      video:{...cap(5,['video_references'],['mp4','mov'],20000000),minSeconds:4},
      audio:cap(5,['audio_references'],['mp3'],30000000)}};
  return {provider:'novai',publicModelId:id,providerModelId:upstream,label:'Muse 2 · Per second',mediaType:'video',adapterSupported:true,
    defaultResolution:'720p',resolutions:['720p'],defaultDuration:5,durations:Array.from({length:28},(_,i)=>i+3),
    defaultAspectRatio:'16:9',aspectRatios:['16:9','9:16','1:1','4:3','3:4','21:9'],
    inputLimits:{text:{max_chars:20000}},pricing:{video_duration_pricing:[{resolution:'720p',cost_per_second:15*rate}]},
    mediaRoles:['image_references','start_image'],referenceCapabilities:{textOnly:true,totalMax:10,
      image:cap(10,['image_references','start_image'],['jpg','png','webp'],20000000),
      video:cap(3,['video_references'],['mp4'],50000000),audio:cap(3,['audio_references'],['mp3','wav'],15000000)}};
}
async function api(key,path,body,idempotencyKey){
  const response=await fetch('https://nov.ai.vn/api/v1/'+path,{method:body?'POST':'GET',headers:{'X-API-Key':key,...(body?{'Content-Type':'application/json'}:{}),...(idempotencyKey?{'Idempotency-Key':idempotencyKey}:{})},body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(45000)});
  if(!response.ok){
    // NOV uses HTTP 409 for maintenance, concurrency and route conflicts.
    // Parse only documented machine codes; never expose raw provider content.
    let providerCode=null;
    if(response.status===409){
      try{
        const data=JSON.parse((await readBounded(response,16384)).toString('utf8'));
        if(['server_maintenance','server_mismatch','ambiguous_package'].includes(data?.code))providerCode=data.code;
      }catch{}
      const alternate=' Retry later.';
      const message=providerCode==='server_maintenance'
        ?'This model is temporarily under maintenance.'+alternate
        :'This model is temporarily unavailable.'+alternate;
      throw Object.assign(Error(message),{providerStatus:409,statusCode:409,code:providerCode||'novai_conflict',providerCode});
    }
    await response.body?.cancel().catch(()=>{});
    throw Object.assign(Error('Video service returned HTTP '+response.status),{providerStatus:response.status,statusCode:503});
  }
  return JSON.parse((await readBounded(response,1024*1024)).toString('utf8'));
}
function payload(o,refs=[]){
  const selected=o.model?.providerModelId||o.model||upstream;
  if(selected===cinemaUpstream||selected===cinemaId){
    if(!cinemaDurations.includes(Number(o.duration))||!['720p','1080p'].includes(o.resolution)||
      !cinemaRatios.includes(o.aspectRatio)||typeof o.prompt!=='string'||!o.prompt.trim()||o.prompt.length>50000)
      fail('Unsupported video settings.',400);
    const images=[],start=[],end=[];
    for(const ref of refs){
      if(!['image/jpeg','image/png','image/webp'].includes(ref.mimeType))fail('Only image references are supported.',400);
      if(ref.role==='image_references')images.push(ref.url);
      else if(ref.role==='start_image')start.push(ref.url);
      else if(ref.role==='end_image')end.push(ref.url);
      else fail('Unsupported reference role.',400);
    }
    if(start.length>1||end.length>1||images.length+start.length>4||(images.length&&(start.length||end.length))||(end.length&&!start.length))fail('Choose up to four reference images or a start frame with an optional end frame.',400);
    const urls=[...start,...images];
    return {model:cinemaUpstream,server:'sv4',prompt:o.prompt,duration:String(Number(o.duration)),resolution:o.resolution,
      aspect_ratio:o.aspectRatio,...(urls.length?{image_urls:urls}:{}),...(end.length?{end_image_url:end[0]}:{})};
  }
  if(selected===exclusiveUpstream||selected===exclusiveId){
    const n=Number(o.duration);
    if(!Number.isInteger(n)||n<4||n>24||!['720p','1080p'].includes(o.resolution)||!['9:16','16:9','1:1','4:3','3:4','21:9'].includes(o.aspectRatio)||typeof o.prompt!=='string'||!o.prompt.trim()||o.prompt.length>4000)fail('Unsupported video settings.',400);
    const images=refs.filter(r=>['image/jpeg','image/png','image/webp'].includes(r.mimeType));
    const audio=refs.filter(r=>['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/mp4','audio/m4a','audio/x-m4a'].includes(r.mimeType)&&r.role==='audio_references');
    if(images.length+audio.length!==refs.length||images.length>20||audio.length>1)fail('Unsupported references.',400);
    const starts=images.filter(r=>r.role==='start_image'),ends=images.filter(r=>r.role==='end_image'),ordinary=images.filter(r=>r.role==='image_references');
    if(starts.length+ends.length+ordinary.length!==images.length||starts.length>1||ends.length>1||ends.length&&!starts.length||((starts.length||ends.length)&&(ordinary.length||audio.length))||audio.length&&!ordinary.length)fail('Choose image references with optional audio, or a start frame with optional end frame.',400);
    const mode=ends.length?'start-end':starts.length?'i2v':ordinary.length?'ref':'t2v';
    return {model:exclusiveUpstream,server:'sv47',mode,prompt:o.prompt,duration:n,aspect_ratio:o.aspectRatio,upscale4k:o.resolution==='1080p'?'1080p':'goc',
      ...(starts.length?{image_url:starts[0].url}:{}),...(ends.length?{last_frame_url:ends[0].url}:{}),
      ...(ordinary.length?{image_urls:ordinary.map(r=>r.url)}:{}),...(audio.length?{audio_url:audio[0].url}:{})};
  }
  if(isChannel(selected))return channelPayload(o,refs);
  if(selected!==upstream&&selected!==id)fail('This model is unavailable.');
  const body={model:upstream,server:'sv28',prompt:o.prompt,mode:refs.length?'ref':'t2v',duration:String(o.duration),aspect_ratio:o.aspectRatio,audio:'sound',upscale4k:'goc'};
  const frames=refs.filter(r=>r.role==='start_image');
  if(frames.length){if(frames.length!==1||refs.length!==1)fail('Choose a single start image or ordinary references.',400);body.mode='i2v';body.image_url=frames[0].url;return body;}
  for(const r of refs){
    const field={image:'image_urls',video:'ref_video_urls',audio:'ref_audio_urls'}[r.mimeType.split('/')[0]];
    if(!field||r.role==='end_image')fail('Unsupported reference.',400);
    (body[field]??=[]).push(r.url);
  }
  return body;
}
function channelRules(duration,imageRoles,videoCount,audioCount){
  if(!CHANNEL_DURATIONS.includes(Number(duration)))fail('Channel 1 supports 5, 8, 10, 15, 20, 25 or 30 seconds.',400);
  if(!Array.isArray(imageRoles)||imageRoles.length>20||!Number.isInteger(videoCount)||videoCount<0||videoCount>5||!Number.isInteger(audioCount)||audioCount<0||audioCount>5)fail('Too many reference files for this model.',400);
  if((videoCount||audioCount)&&Number(duration)>10)fail('Channel 1 video or voice references require a duration of 10 seconds or less.',400);
  const starts=imageRoles.filter(r=>r==='start_image').length,ends=imageRoles.filter(r=>r==='end_image').length;
  if(imageRoles.some(r=>!['image_references','start_image','end_image'].includes(r))||starts>1||ends>1||ends&&!starts||((starts||ends)&&(imageRoles.includes('image_references')||videoCount||audioCount)))fail('Choose ordinary references or one start frame with an optional end frame.',400);
}
function channelPayload(o,refs=[]){
  const imageRoles=refs.filter(r=>String(r.mimeType).startsWith('image/')).map(r=>r.role);
  const videoCount=refs.filter(r=>String(r.mimeType).startsWith('video/')).length,audioCount=refs.filter(r=>String(r.mimeType).startsWith('audio/')).length;
  channelRules(o.duration,imageRoles,videoCount,audioCount);
  if(o.resolution!=='720p')fail('Unsupported resolution for this model.',400);
  const body={model:channelUpstream,server:'sv62',prompt:o.prompt,resolution:'720p',aspect_ratio:o.aspectRatio,duration:String(o.duration)};
  for(const r of refs){
    if(r.role==='start_image'||r.role==='end_image'){
      if(!String(r.mimeType).startsWith('image/'))fail('Unsupported reference.',400);
      body[r.role==='start_image'?'image_url':'last_frame_url']=r.url;continue;
    }
    const field={image:'image_urls',video:'video_urls',audio:'audio_urls'}[String(r.mimeType).split('/')[0]];
    if(!field||({image:'image_references',video:'video_references',audio:'audio_references'}[String(r.mimeType).split('/')[0]])!==r.role)fail('Unsupported reference.',400);
    (body[field]??=[]).push(r.url);
  }
  return body;
}
function listInput(value){
  if(value==null||value==='')return [];
  try{const list=typeof value==='string'?JSON.parse(value):value;if(Array.isArray(list))return list;}catch{}
  fail('Invalid reference selection.',400);
}
function channelQuoteRefs(input,preview,duration){
  let imageRoles,videoCount,audioCount;
  if(preview&&input.previewNovReferences){
    ({imageRoles,videoCount,audioCount}=input.previewNovReferences);
  }else{
    const images=(input.images?.length||0)+listInput(input.reuseImageIds).length;
    const order=listInput(input.referenceOrder);
    if(order.length&&order.length!==images)fail('Invalid reference image order.',400);
    imageRoles=order.length?order.map(r=>r.role||'image_references'):Array(images).fill('image_references');
    videoCount=input.videos?.length||0;audioCount=input.audios?.length||0;
    if(preview&&input.previewHasReferences&&!images&&!videoCount&&!audioCount)fail('Refresh the price with the selected references.',400);
  }
  channelRules(duration,imageRoles,videoCount,audioCount);
  // The free estimate uses reference counts/roles; no customer media is
  // uploaded or exposed before reservation. The exact asset URLs are priced
  // again in the worker, and any increased charge is refused before dispatch.
  const placeholder=(kind,role,i,ext,mime)=>({role,mimeType:mime,url:'https://example.com/quote-'+kind+'-'+i+'.'+ext});
  return [...imageRoles.map((role,i)=>placeholder('image',role,i,'jpg','image/jpeg')),
    ...Array.from({length:videoCount},(_,i)=>placeholder('video','video_references',i,'mp4','video/mp4')),
    ...Array.from({length:audioCount},(_,i)=>placeholder('audio','audio_references',i,'mp3','audio/mpeg'))];
}
async function catalog(s){const model=publicVideoModel(modelFor(s,exclusiveId));return {video:[{...model,resolutions:model.resolutions.map(r=>r.id==='1080p'?{...r,label:'1080p (enhanced)'}:r),novLivePricing:true,novReferencePricing:true},
    {...publicVideoModel(modelFor(s,cinemaId)),billingCategory:'per_video',novLivePricing:true,novReferencePricing:true}]};}
async function quote(s,input,preview=false){
  if(!isModel(input.model))fail('This model is unavailable.');
  const model=modelFor(s,input.model);
  validateReferences(model,input,{forQuote:preview});
  const baseline=selection(model,input);
  let imageRoles,audioCount,videoCount;
  if(preview&&input.previewNovReferences)({imageRoles,audioCount,videoCount}=input.previewNovReferences);
  else{
    const count=(input.images?.length||0)+listInput(input.reuseImageIds).length;
    const order=listInput(input.referenceOrder);
    if(order.length&&order.length!==count)fail('Invalid reference image order.',400);
    imageRoles=order.length?order.map(r=>r.role||'image_references'):Array(count).fill('image_references');
    audioCount=input.audios?.length||0;videoCount=input.videos?.length||0;
  }
  if(!Array.isArray(imageRoles)||imageRoles.length>20||!Number.isInteger(audioCount)||audioCount<0||audioCount>1||videoCount)fail('Unsupported references.',400);
  const refs=imageRoles.map((role,i)=>({role,mimeType:'image/jpeg',url:'https://example.com/reference-'+i+'.jpg'}));
  if(audioCount)refs.push({role:'audio_references',mimeType:'audio/mpeg',url:'https://example.com/audio.mp3'});
  const body=payload({...baseline,model:input.model,prompt:'Price estimate'},refs);
  const credits=await verifyEstimate(s.novaiApiKey,body,exclusivePrice);
  const priced={...model,pricing:{video_duration_prices:[{duration:baseline.duration,cost:credits*Number(s.novaiUsdPerCredit)}]}};
  return {model,quote:quoteGateway(priced,input,CREDITS_PER_USD)};
}
async function quoteEconomy(s,input,preview=false){
  if(input.model!==economy.ID)fail('This model is unavailable.');
  const model=modelFor(s,economy.ID);
  validateReferences(model,input,{forQuote:preview});
  const baseline=quoteGateway(model,input,CREDITS_PER_USD);
  let imageRoles,videoCount,audioCount;
  if(preview&&input.previewNovReferences)({imageRoles,videoCount,audioCount}=input.previewNovReferences);
  else{
    const images=(input.images?.length||0)+listInput(input.reuseImageIds).length;
    const order=listInput(input.referenceOrder);
    if(order.length&&order.length!==images)fail('Invalid reference image order.',400);
    imageRoles=order.length?order.map(r=>r.role||'image_references'):Array(images).fill('image_references');
    videoCount=input.videos?.length||0;audioCount=input.audios?.length||0;
  }
  if(!Array.isArray(imageRoles)||imageRoles.length>10||!Number.isInteger(videoCount)||videoCount<0||videoCount>3||!Number.isInteger(audioCount)||audioCount<0||audioCount>3||imageRoles.length+videoCount+audioCount>10)fail('Too many reference files.',400);
  const placeholder=(kind,role,i,ext,mime)=>({role,mimeType:mime,url:'https://example.com/quote-'+kind+'-'+i+'.'+ext});
  const refs=[...imageRoles.map((role,i)=>placeholder('image',role,i,'jpg','image/jpeg')),
    ...Array.from({length:videoCount},(_,i)=>placeholder('video','video_references',i,'mp4','video/mp4')),
    ...Array.from({length:audioCount},(_,i)=>placeholder('audio','audio_references',i,'mp3','audio/mpeg'))];
  const routes=await economy.candidates(api,s.novaiApiKey,{...baseline,prompt:'Price estimate'},refs);
  if(!routes.length)throw economy.unavailable();
  // Show a single fixed credit price that covers the verified fallback routes.
  // The worker starts with the cheapest, and never exceeds the approved price.
  const sourceUsd=Math.max(...routes.map(r=>r.cost))*Number(s.novaiUsdPerCredit);
  const priced={...model,pricing:{video_duration_prices:[{duration:baseline.duration,cost:sourceUsd}]}};
  return {model,quote:quoteGateway(priced,input,CREDITS_PER_USD)};
}
async function verifyEstimate(key,body,maxCost){
  const cinema=body.model===cinemaUpstream,exclusive=body.model===exclusiveUpstream,channel=body.model===channelUpstream;
  if(!cinema&&!exclusive&&!channel&&body.model!==upstream)fail('This model is unavailable.');
  const maximum=cinema?585:exclusive?exclusivePrice:channel?CHANNEL_MAX_ESTIMATE:MAX_ESTIMATE_CREDITS;
  if(maxCost===undefined)maxCost=cinema||exclusive||channel?maximum:15*Number(body.duration);
  const estimate=await api(key,'generations/estimate',body);
  const cost=typeof estimate?.cost==='number'||(typeof estimate?.cost==='string'&&estimate.cost.trim()!=='')?Number(estimate.cost):NaN;
  const limit=Math.min(maximum,Number(maxCost));
  const currencyOk=['VND','CREDIT','CREDITS'].includes(String(estimate?.currency).trim().toUpperCase());
  const serverOk=estimate?.server_id===(cinema?'sv4':exclusive?'sv47':channel?'sv62':'sv28');
  const modelOk=(cinema?[cinemaUpstream]:exclusive?[exclusiveUpstream]:channel?[channelUpstream]:[upstream,upstream.replace('2.0','2-0')]).includes(estimate?.canonical_model||estimate?.model);
  const reject=(code,detail)=>{throw Object.assign(Error('The video price could not be verified. Credits were refunded.'),{statusCode:503,code,recoveryStage:'novai.estimate',detail});};
  // Log only bounded numeric costs and fixed reason codes, not raw provider
  // responses, prompts, reference URLs, keys, or other customer information.
  if(!Number.isFinite(cost)||cost<=0)reject('invalid_estimate_cost','Missing or invalid cost');
  if(!currencyOk||!serverOk||!modelOk)reject('estimate_identity_mismatch','currency='+currencyOk+' server='+serverOk+' model='+modelOk);
  if(!Number.isFinite(limit)||limit<=0||cost-limit>1e-8)reject('estimate_above_reservation','duration='+Number(body.duration)+' cost='+cost+' maximum='+limit);
  return cost;
}
module.exports={cinemaId,cinemaUpstream,id,upstream,channelId,channelUpstream,exclusiveId,exclusiveUpstream,quoteEconomy,isModel,publicIdForUpstream,modelFor,api,payload,catalog,quote,verifyEstimate};
