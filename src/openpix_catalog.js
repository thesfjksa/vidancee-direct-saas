'use strict';
const {createHash}=require('node:crypto');
const BASE_URL='https://openpix.cc';
const OPENPIX_PROMPT_CHARS=10000;
const VIDEO_GROUP='视频分组', SEEDANCE_GROUP='seedance视频分组';
const publicId=id=>'latest_'+createHash('sha256').update(id).digest('hex').slice(0,24);
const isOpenPixModel=id=>/^latest_[a-f0-9]{24}$/.test(String(id));
function priceFor(row){
  const expr=row.billing_expr;
  if(expr){
    const flat=expr.match(/^tier\("request",\s*(\d+(?:\.\d+)?)\)$/);
    if(flat&&+flat[1]>0)return {unit:'request',credits:+flat[1]};
    const tier=expr.match(/^u\("resolution"\) == "480p" \? tier\("480p", u\("seconds"\) \* (\d+(?:\.\d+)?)\) : tier\("720p", u\("seconds"\) \* (\d+(?:\.\d+)?)\)$/);
    if(tier&&+tier[1]>0&&+tier[2]>0)return {unit:'second',creditsByResolution:{'480p':+tier[1],'720p':+tier[2]}};
    return null;
  }
  return Number(row.quota_type)===1&&Number(row.model_price)>0?{unit:'request',credits:Number(row.model_price)}:null;
}
function inventory(pricing){
  if(pricing?.success!==true||!Array.isArray(pricing.data))throw Error('Video catalog unavailable');
  return pricing.data.filter(row=>row.supported_endpoint_types?.includes('openai-video')).map(row=>{
    const group=[VIDEO_GROUP,SEEDANCE_GROUP].find(g=>row.enable_groups?.includes(g));
    return {id:publicId(row.model_name),providerModelId:row.model_name,group,price:group&&Number(pricing.group_ratio?.[group])===1?priceFor(row):null};
  });
}
module.exports={BASE_URL,OPENPIX_PROMPT_CHARS,VIDEO_GROUP,SEEDANCE_GROUP,publicId,isOpenPixModel,priceFor,inventory};
// Conservative documented text/first-frame modes. Unsupported modes remain
// in admin inventory, rather than being advertised as working.
const SELECTED=new Set(['kling-v4.0-flash','MiniMax-H3','seedance-2.5-line-h','magi-2-line-a','seedance-2.5-line-c']);
const LABELS={'kling-v4.0-flash':'Kling 4.0 Flash','MiniMax-H3':'MiniMax H3','seedance-2.5-line-h':'Seedance 2.5 Line D','magi-2-line-a':'Magi 2','seedance-2.5-line-c':'Seedance 2.5 Line C'};
const range=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i);
function contract(id){
  if(id==='kling-v4.0-flash')return {durations:[5,10,11],resolutions:['720p'],images:10,kling:true};
  if(id==='kling-v4.0')return {durations:[5,6],resolutions:['720p'],images:10,kling:true};
  if(id==='kling-v3.0')return {durations:[10],resolutions:['720p'],images:2,kling:true};
  if(id==='kling-v2.6'||id==='kling-v2.1')return {durations:[5,10],resolutions:['720p'],images:1,kling:true,required:id==='kling-v2.1'};
  if(id==='MiniMax-H3')return {durations:[...range(2,15),20,30],resolutions:['768p','672p'],resolutionDurations:{'768p':range(2,15),'672p':[20,30]},defaultDuration:30,defaultResolution:'672p',images:9};
  if(id==='magi-2-line-a')return {durations:range(4,12),resolutions:['1080p'],images:10};
  if(/^seedance-2\.5-line-[abch]$/.test(id))return {durations:range(4,30),resolutions:id.endsWith('-h')?['720p']:['480p','720p'],images:30};
  if(/^seedance-2\.0-(line-b|fast-line-a)$/.test(id))return {durations:range(5,15),resolutions:['480p','720p'],images:9};
  if(/^seedance-2\.0-fast-line-[fg]$/.test(id))return {durations:range(4,15),resolutions:id.endsWith('-g')?['480p']:['480p','720p'],images:9};
  return null;
}
function mediaModels(pricing,accounts,usdPerCredit){
  return inventory(pricing).map(row=>{
    const spec=contract(row.providerModelId),account=accounts[row.group],accessible=!!account?.ids.has(row.providerModelId);
    const reason=!SELECTED.has(row.providerModelId)?'Not selected for customer listing':!spec?'Route contract not yet verified':!row.price?'Unverified pricing':!accessible?'Model not accessible to saved group key':!(usdPerCredit>0)?'Configure actual USD cost per provider quota credit':'';
    const durations=spec?.durations||[5],resolutions=spec?.resolutions||['720p'];
    const limit=spec?.images||0;
    const ref=(max,min=0)=>({supported:max>0,max,min,roles:max?['image_references']:[],formats:['jpg','jpeg','png'],maxBytes:10*1024*1024});
    const pricing={video_duration_prices:[],video_duration_pricing:[]};
    if(usdPerCredit>0&&row.price)for(const resolution of resolutions){
      if(row.price.unit==='second'&&row.price.creditsByResolution[resolution])pricing.video_duration_pricing.push({resolution,cost_per_second:row.price.creditsByResolution[resolution]*usdPerCredit});
      if(row.price.unit==='request')pricing.video_duration_prices.push(...(spec?.resolutionDurations?.[resolution]||durations).map(duration=>({resolution,duration,cost:row.price.credits*usdPerCredit})));
    }
    return {providerModelId:row.providerModelId,publicModelId:row.id,label:LABELS[row.providerModelId]||row.providerModelId,mediaType:'video',options:{
      catalogVerified:true,adapterSupported:!reason,setupReason:reason,eligibility:{status:accessible?'eligible':'ineligible'},gatewayType:'video',
      pricing,durations,resolutions,aspectRatios:['16:9','9:16'],defaultDuration:spec?.defaultDuration??(durations.includes(5)?5:durations[0]),defaultResolution:spec?.defaultResolution??resolutions[0],defaultAspectRatio:'16:9',
      inputLimits:{text:{max_chars:OPENPIX_PROMPT_CHARS}},referenceCapabilities:{textOnly:!spec?.required,totalMax:limit,image:ref(limit,spec?.required?1:0),video:ref(0),audio:ref(0)},
      supportedOperations:[...(spec?.required?[]:['text-to-video']),...(limit?['reference-to-video']:[])],openpix:{...spec,group:row.group,credential:account?.fingerprint,usdPerCredit,accessible}
    }};
  });
}
function mediaRole(model,duration,index,count){
  const spec=model.openpix;
  if(!spec.kling)return 'reference_image';
  if((model.providerModelId==='kling-v4.0-flash'&&duration===11)||(model.providerModelId==='kling-v4.0'&&duration===6))return 'reference_image';
  if(count>1&&!(count===2&&['kling-v3.0','kling-v4.0'].includes(model.providerModelId)))throw Error('Select reference-image duration for multiple images.');
  return index===0?'first_frame':'last_frame';
}
function validateMode(model,duration,count){
  if(model.providerModelId==='MiniMax-H3'&&count>(duration<=8?8:duration<=15?7:9))throw Error('Too many reference images for this duration.');
  if((model.providerModelId==='kling-v4.0-flash'&&duration===11||model.providerModelId==='kling-v4.0'&&duration===6)&&!count)throw Error('This duration requires at least one reference image.');
  if(count)mediaRole(model,duration,count-1,count);
}
Object.assign(module.exports,{contract,mediaModels,mediaRole,validateMode});
