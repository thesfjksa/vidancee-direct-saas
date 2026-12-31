'use strict';
const {quoteGateway,validateReferences}=require('./vercel_models');
const {publicVideoModel}=require('./provider_models');
const {CREDITS_PER_USD}=require('./billing');
const {readBounded}=require('./provider/vercel');
const id='muse_video_2_sv28', upstream='muse-video-2.0-3-30s-per-second';
const isModel=value=>value===id;
// The published SV28 range is 45–440 credits; keep the existing 30s
// conservative ceiling as an account-wide sanity bound, not a per-duration tariff.
const MAX_ESTIMATE_CREDITS=450;
const fail=(message,statusCode=503)=>{throw Object.assign(Error(message),{statusCode});};
const cap=(max,roles,formats,maxBytes)=>({supported:true,min:0,max,roles,formats,maxBytes});
function modelFor(s){
  const rate=Number(s.novaiUsdPerCredit);
  if(!s.novaiEnabled||!s.novaiApiKey||!Number.isFinite(rate)||rate<=0)fail('This model is unavailable.');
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
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw Object.assign(Error('Video service returned HTTP '+response.status),{providerStatus:response.status,statusCode:503});}
  return JSON.parse((await readBounded(response,1024*1024)).toString('utf8'));
}
function payload(o,refs=[]){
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
async function catalog(s){return {video:[publicVideoModel(modelFor(s))]};}
async function quote(s,input,preview=false){
  const model=modelFor(s);
  if(!isModel(input.model))fail('This model is unavailable.');
  validateReferences(model,input,{forQuote:preview});
  const order=typeof input.referenceOrder==='string'?JSON.parse(input.referenceOrder):input.referenceOrder||[];
  const roles=order.map(r=>r.role);
  if(roles.includes('end_image')||(roles.includes('start_image')&&(roles.length!==1||input.videos?.length||input.audios?.length)))fail('Choose one start image or ordinary references.',400);
  const baseline=quoteGateway(model,input,CREDITS_PER_USD);
  // Estimates do not start or charge for a generation. SV28 pricing is by output
  // duration; request the selected duration with a neutral prompt and no private
  // reference URLs. The worker rechecks the exact uploaded-reference payload.
  let verified;
  try{verified=await verifyEstimate(s.novaiApiKey,payload({...baseline,prompt:'Price estimate'}),MAX_ESTIMATE_CREDITS);}
  catch(error){if(error.recoveryStage==='novai.estimate')error.message='The video price could not be verified. Please try again.';throw error;}
  const sourceUsd=Math.max(baseline.sourceUsd,verified*Number(s.novaiUsdPerCredit));
  // Preserve the existing customer price floor. If a verified duration costs
  // more, quote it before wallet reservation, never after the user is charged.
  const priced={...model,pricing:{video_duration_prices:[{duration:baseline.duration,cost:sourceUsd}]}};
  return {model,quote:quoteGateway(priced,input,CREDITS_PER_USD)};
}
async function verifyEstimate(key,body,maxCost=15*Number(body.duration)){
  const estimate=await api(key,'generations/estimate',body);
  const cost=typeof estimate?.cost==='number'||(typeof estimate?.cost==='string'&&estimate.cost.trim()!=='')?Number(estimate.cost):NaN;
  const limit=Math.min(MAX_ESTIMATE_CREDITS,Number(maxCost));
  const currencyOk=['VND','CREDIT','CREDITS'].includes(String(estimate?.currency).trim().toUpperCase());
  const serverOk=estimate?.server_id==='sv28';
  const modelOk=[upstream,upstream.replace('2.0','2-0')].includes(estimate?.canonical_model||estimate?.model);
  const reject=(code,detail)=>{throw Object.assign(Error('The video price could not be verified. Credits were refunded.'),{statusCode:503,code,recoveryStage:'novai.estimate',detail});};
  // Log only bounded numeric costs and fixed reason codes, not raw provider
  // responses, prompts, reference URLs, keys, or other customer information.
  if(!Number.isFinite(cost)||cost<=0)reject('invalid_estimate_cost','Missing or invalid cost');
  if(!currencyOk||!serverOk||!modelOk)reject('estimate_identity_mismatch','currency='+currencyOk+' server='+serverOk+' model='+modelOk);
  if(!Number.isFinite(limit)||limit<=0||cost-limit>1e-8)reject('estimate_above_reservation','duration='+Number(body.duration)+' cost='+cost+' maximum='+limit);
  return cost;
}
module.exports={id,upstream,isModel,modelFor,api,payload,catalog,quote,verifyEstimate};
