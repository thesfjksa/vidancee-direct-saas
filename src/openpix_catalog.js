'use strict';
const {createHash}=require('node:crypto');
const BASE_URL='https://openpix.cc';
const OPENPIX_PROMPT_CHARS=10000;
const VIDEO_GROUP='视频分组', SEEDANCE_GROUP='seedance视频分组', DISCOUNT_GROUP='seedance视频特惠分组（随时死）';
const MUSE_GROUP='muse图片视频专属分组', MUSE_720='muse-video-2.0-v', MUSE_1080='muse-video-2.0-hd-v';
const isMuse=id=>[MUSE_720,MUSE_1080].includes(id);
const museResolution=id=>id===MUSE_1080?'1080p':'720p';
const publicId=id=>'latest_'+createHash('sha256').update(id).digest('hex').slice(0,24);
const isOpenPixModel=id=>/^latest_[a-f0-9]{24}$/.test(String(id));
const retiredMusePublicIds=new Set([publicId(MUSE_720),publicId(MUSE_1080)]);
const isRetiredMusePublicId=id=>retiredMusePublicIds.has(String(id));
function priceFor(row){
  const expr=row.billing_expr;
  if(expr){
    // Muse has a single output resolution per provider route. Require an explicit
    // positive per-output-second expression, never infer a rate from a flat price.
    if(isMuse(row.model_name)){
      const single=expr.match(/^tier\("(720p|1080p|second|seconds|duration)",\s*u\("seconds"\)\s*\*\s*(\d+(?:\.\d+)?)\)$/);
      const plain=expr.match(/^u\("seconds"\)\s*\*\s*(\d+(?:\.\d+)?)$/);
      const resolution=museResolution(row.model_name);
      if(single&&(!/p$/.test(single[1])||single[1]===resolution)&&+single[2]>0&&Number.isFinite(+single[2]))return {unit:'second',creditsByResolution:{[resolution]:+single[2]}};
      if(plain&&+plain[1]>0&&Number.isFinite(+plain[1]))return {unit:'second',creditsByResolution:{[resolution]:+plain[1]}};
      return null;
    }
    const flat=expr.match(/^tier\("request",\s*(\d+(?:\.\d+)?)\)$/);
    if(flat&&+flat[1]>0)return {unit:'request',credits:+flat[1]};
    const tier=expr.match(/^u\("resolution"\) == "480p" \? tier\("480p", u\("seconds"\) \* (\d+(?:\.\d+)?)\) : tier\("720p", u\("seconds"\) \* (\d+(?:\.\d+)?)\)$/);
    if(tier&&+tier[1]>0&&+tier[2]>0)return {unit:'second',creditsByResolution:{'480p':+tier[1],'720p':+tier[2]}};
    return null;
  }
  if(isMuse(row.model_name))return null;
  return Number(row.quota_type)===1&&Number(row.model_price)>0?{unit:'request',credits:Number(row.model_price)}:null;
}
function inventory(pricing){
  if(pricing?.success!==true||!Array.isArray(pricing.data))throw Error('Video catalog unavailable');
  // Retired Muse routes must not reappear even if pricing or key access returns.
  return pricing.data.filter(row=>!isMuse(row.model_name)&&row.supported_endpoint_types?.includes('openai-video')).map(row=>{
    const group=(isMuse(row.model_name)?[MUSE_GROUP]:row.model_name==='seedance-2.0-mini-line-e'?[DISCOUNT_GROUP]:[VIDEO_GROUP,SEEDANCE_GROUP]).find(g=>row.enable_groups?.includes(g));
    return {id:publicId(row.model_name),providerModelId:row.model_name,group,price:group&&Number(pricing.group_ratio?.[group])===1?priceFor(row):null};
  });
}
module.exports={BASE_URL,OPENPIX_PROMPT_CHARS,VIDEO_GROUP,SEEDANCE_GROUP,DISCOUNT_GROUP,publicId,isOpenPixModel,priceFor,inventory};
// Conservative documented text/first-frame modes. Unsupported modes remain
// in admin inventory, rather than being advertised as working.
// Historical route identifier retained for existing receipts; Flash D is restored.
const RETIRED_LINE_D='seedance-2.5-line-h';
const RETIRED_LINE_D_PUBLIC_ID=publicId(RETIRED_LINE_D);
const FAST_LINE_D='seedance-2.0-fast-line-h', MINI_LINE_E='seedance-2.0-mini-line-e';
const SELECTED=new Set([RETIRED_LINE_D,'kling-v4.0-flash','MiniMax-H3','magi-2-line-a','seedance-2.5-line-c',FAST_LINE_D,MINI_LINE_E]);
const LABELS={'kling-v4.0-flash':'Kling 4.0 Flash','MiniMax-H3':'MiniMax H3','seedance-2.5-line-h':'Seedance 2.5 Flash D','magi-2-line-a':'Magi 2','seedance-2.5-line-c':'Seedance 2.5 Line C',[FAST_LINE_D]:'Seedance 2.0 Fast D',[MINI_LINE_E]:'Seedance 2.0 Mini E',[MUSE_720]:'Muse 2 · 720p',[MUSE_1080]:'Muse 2 · 1080p'};
const range=(a,b)=>Array.from({length:b-a+1},(_,i)=>a+i);
function contract(id){
  if(isMuse(id))return {durations:range(4,30),resolutions:[museResolution(id)],aspectRatios:id===MUSE_1080?['16:9','9:16']:['16:9','9:16','1:1','4:3','3:4','21:9'],images:20,defaultDuration:30,defaultResolution:museResolution(id)};
  if(id==='kling-v4.0-flash')return {durations:[11],resolutions:['720p'],aspectRatios:['16:9','9:16','1:1'],images:10,kling:true,required:true,defaultDuration:11};
  if(id==='kling-v4.0')return {durations:[5,6],resolutions:['720p'],images:10,kling:true};
  if(id==='kling-v3.0')return {durations:[10],resolutions:['720p'],images:2,kling:true};
  if(id==='kling-v2.6'||id==='kling-v2.1')return {durations:[5,10],resolutions:['720p'],images:1,kling:true,required:id==='kling-v2.1'};
  if(id==='MiniMax-H3')return {durations:[...range(2,15),20,30],resolutions:['768p','672p'],resolutionDurations:{'768p':range(2,15),'672p':[20,30]},defaultDuration:30,defaultResolution:'672p',images:9};
  if(id==='magi-2-line-a')return {durations:range(4,12),resolutions:['1080p'],images:10};
  if(id===RETIRED_LINE_D)return {durations:range(4,30),resolutions:['720p'],aspectRatios:['16:9','9:16','1:1','4:3','3:4','21:9'],images:10,defaultDuration:30,defaultResolution:'720p'};
  if(/^seedance-2\.5-line-[abch]$/.test(id))return {durations:range(4,30),resolutions:id.endsWith('-h')?['720p']:['480p','720p'],images:id.endsWith('-h')?10:30};
  if(/^seedance-2\.0-(line-b|fast-line-a)$/.test(id))return {durations:range(5,15),resolutions:['480p','720p'],images:9};
  if(id===FAST_LINE_D||id===MINI_LINE_E)return {durations:range(4,15),resolutions:['720p'],aspectRatios:['16:9','9:16','1:1','4:3','3:4','21:9'],images:9,defaultDuration:15,defaultResolution:'720p'};
  if(/^seedance-2\.0-fast-line-[fg]$/.test(id))return {durations:range(4,15),resolutions:id.endsWith('-g')?['480p']:['480p','720p'],images:9};
  return null;
}
// OpenPix v2 reference roles and model limits. Existing CMM upload ceilings
// remain 25 MiB video / 15 MiB audio, below the provider's generic ceiling.
function referenceCapabilities(id){
  const spec=contract(id);
  if(!spec)return null;
  let videos=0,audios=0,total=spec.images||0,videoTotalSeconds,audioTotalSeconds,minSeconds,needsImage=false;
  if(/^seedance-2\.5-line-[abh]$/.test(id)){
    videos=10;audios=10;total=50;
    if(id.endsWith('-h')){videos=5;audios=5;total=20;videoTotalSeconds=30;audioTotalSeconds=30;minSeconds=2;}
  }
  // Line C is not enumerated in the current v2 reference-limit table.
  if(isMuse(id)){videos=5;audios=5;total=20;videoTotalSeconds=30;}
  if(id==='MiniMax-H3'){videos=3;audios=3;total=12;}
  if(id==='magi-2-line-a'){videos=3;audios=3;total=16;videoTotalSeconds=90;audioTotalSeconds=90;needsImage=true;}
  if(/^seedance-2\.0-(line-b|fast-line-a)$/.test(id)){videos=3;audios=3;total=15;}
  if(/^seedance-2\.0-fast-line-[fg]$/.test(id)){audios=3;total=12;audioTotalSeconds=15;}
  if(id===MINI_LINE_E){videos=3;audios=3;total=12;}
  const ref=(max,role,formats,maxBytes,min=0)=>({supported:max>0,max,min,roles:max?[role]:[],formats,maxBytes});
  return {textOnly:!spec.required,totalMax:total,...(id===MINI_LINE_E?{videoAudioMax:3}:{}),
    image:ref(spec.images||0,'image_references',['jpg','jpeg','png'],10*1024*1024,spec.required?1:0),
    video:{...ref(videos,'video_references',['mp4','mov'],25*1024*1024),...(videoTotalSeconds?{maxTotalSeconds:videoTotalSeconds}:{}),...(isMuse(id)?{minSeconds:4}:minSeconds?{minSeconds}:{})},
    audio:{...ref(audios,'audio_references',['mp3','wav'],15*1024*1024),...(audioTotalSeconds?{maxTotalSeconds:audioTotalSeconds}:{}),...(minSeconds?{minSeconds}:{}),...(needsImage?{needsImage:true}:{})}};
}
function mediaModels(pricing,accounts,usdPerCredit){
  return inventory(pricing).map(row=>{
    const spec=contract(row.providerModelId),account=accounts[row.group],accessible=!!account?.ids.has(row.providerModelId);
    const reason=!SELECTED.has(row.providerModelId)?'Not selected for customer listing':!spec?'Route contract not yet verified':!row.price?'Unverified pricing':isMuse(row.providerModelId)&&row.price.unit!=='second'?'Muse requires verified per-second pricing':row.providerModelId===RETIRED_LINE_D&&(row.price.unit!=='request'||row.group!==SEEDANCE_GROUP)?'Flash D requires verified per-video pricing and Seedance group':row.providerModelId==='MiniMax-H3'&&row.price.unit!=='request'?'MiniMax H3 requires verified per-video pricing':[FAST_LINE_D,MINI_LINE_E].includes(row.providerModelId)&&row.price.unit!=='request'?'Seedance 2.0 discount routes require verified per-video pricing':!accessible?'Model not accessible to saved group key':!(usdPerCredit>0)?'Configure actual USD cost per provider quota credit':'';
    const durations=spec?.durations||[5],resolutions=spec?.resolutions||['720p'];
    const limit=spec?.images||0;
    const refs=referenceCapabilities(row.providerModelId)||{textOnly:true,totalMax:0,image:{supported:false,max:0,min:0,roles:[]},video:{supported:false,max:0,min:0,roles:[]},audio:{supported:false,max:0,min:0,roles:[]}};
    const pricing={video_duration_prices:[],video_duration_pricing:[]};
    if(usdPerCredit>0&&row.price)for(const resolution of resolutions){
      if(row.price.unit==='second'&&row.price.creditsByResolution[resolution])pricing.video_duration_pricing.push({resolution,cost_per_second:row.price.creditsByResolution[resolution]*usdPerCredit});
      if(row.price.unit==='request')pricing.video_duration_prices.push(...(spec?.resolutionDurations?.[resolution]||durations).map(duration=>({resolution,duration,cost:row.price.credits*usdPerCredit})));
    }
    return {providerModelId:row.providerModelId,publicModelId:row.id,label:LABELS[row.providerModelId]||row.providerModelId,mediaType:'video',options:{
      catalogVerified:true,adapterSupported:!reason,setupReason:reason,eligibility:{status:accessible?'eligible':'ineligible'},gatewayType:'video',
      pricing,durations,resolutions,aspectRatios:spec?.aspectRatios||['16:9','9:16'],defaultDuration:spec?.defaultDuration??(durations.includes(5)?5:durations[0]),defaultResolution:spec?.defaultResolution??resolutions[0],defaultAspectRatio:'16:9',
      inputLimits:{text:{max_chars:OPENPIX_PROMPT_CHARS}},referenceCapabilities:refs,
      supportedOperations:[...(spec?.required?[]:['text-to-video']),...(limit?['reference-to-video']:[])],openpix:{...spec,group:row.group,credential:account?.fingerprint,usdPerCredit,accessible}
    }};
  });
}
function mediaRole(model,duration,index,count){
  const spec=model.openpix;
  if(!spec.kling)return 'reference_image';
  if(model.providerModelId==='kling-v4.0-flash'&&duration!==11)throw Error('Kling 4.0 Flash requires 11 seconds.');
  if((model.providerModelId==='kling-v4.0-flash'&&duration===11)||(model.providerModelId==='kling-v4.0'&&duration===6))return 'reference_image';
  if(count>1&&!(count===2&&['kling-v3.0','kling-v4.0'].includes(model.providerModelId)))throw Error('Select reference-image duration for multiple images.');
  return index===0?'first_frame':'last_frame';
}
function validateMode(model,duration,count){
  if(model.providerModelId==='kling-v4.0-flash'&&duration!==11)throw Error('Kling 4.0 Flash requires 11 seconds.');
  if(model.providerModelId==='MiniMax-H3'&&count>(duration<=8?8:duration<=15?7:9))throw Error('Too many reference images for this duration.');
  if((model.providerModelId==='kling-v4.0-flash'&&duration===11||model.providerModelId==='kling-v4.0'&&duration===6)&&!count)throw Error('This duration requires at least one reference image.');
  if(count)mediaRole(model,duration,count-1,count);
}
function validateCounts(model,duration,counts){
  const caps=referenceCapabilities(model.providerModelId);
  if(!caps)throw Error('Unsupported reference model.');
  const {image=0,video=0,audio=0}=counts;
  for(const [kind,count] of Object.entries({image,video,audio})){
    if(count>caps[kind].max)throw Error('Too many '+kind+' references for this model.');
  }
  if(caps.videoAudioMax&&video+audio>caps.videoAudioMax)throw Error('At most '+caps.videoAudioMax+' combined video and audio references are supported.');
  if(image+video+audio>caps.totalMax)throw Error('Too many total reference files for this model.');
  if(audio&&caps.audio.needsImage&&!image&&!video)throw Error('This model needs an image or video reference with audio.');
  validateMode(model,duration,image);
}
function buildMedia(model,duration,refs){
  const kindOf=r=>{
    const mime=String(r.mimeType||'').toLowerCase(),role=String(r.role||'');
    const kind=mime?mime.split('/')[0]:['video_references','reference_video'].includes(role)?'video':['audio_references','reference_audio'].includes(role)?'audio':'image';
    if(!['image','video','audio'].includes(kind))throw Error('Unsupported reference media type.');
    if(role&&!(kind==='image'?['image_references','reference_image']:kind==='video'?['video_references','reference_video']:['audio_references','reference_audio']).includes(role))throw Error('Invalid reference media role.');
    if(!r.url||!/^https:\/\//i.test(r.url))throw Error('Reference media needs a readable HTTPS URL.');
    return kind;
  };
  const kinds=refs.map(kindOf),counts={image:0,video:0,audio:0};
  for(const k of kinds)counts[k]++;
  validateCounts(model,duration,counts);
  let i=0;
  return refs.map((r,index)=>({role:kinds[index]==='image'?mediaRole(model,duration,i++,counts.image):'reference_'+kinds[index],url:r.url}));
}
function validateInputReferences(model,input){
  const caps=referenceCapabilities(model.providerModelId);
  if(!caps)return;
  const {mp4Seconds}=require('./vercel_models'),{wavSeconds}=require('./media_info');
  for(const [kind,files,measure] of [['video',input.videos||[],mp4Seconds],['audio',input.audios||[],wavSeconds]]){
    let total=0;
    for(const file of files){
      let seconds=null;
      try{seconds=measure(file.data);}catch{}
      // MP3 duration and other unmeasurable containers are checked upstream.
      if(seconds==null)continue;
      if(caps[kind].minSeconds&&seconds<caps[kind].minSeconds-0.01)throw Error('Each reference '+kind+' must be at least '+caps[kind].minSeconds+' seconds.');
      total+=seconds;
    }
    if(caps[kind].maxTotalSeconds&&total>caps[kind].maxTotalSeconds+0.01)throw Error('Total reference '+kind+' duration exceeds '+caps[kind].maxTotalSeconds+' seconds.');
  }
}
// A saved catalog row must also prove one constant positive price for every
// supported resolution/duration pair; do not revive an old metered row.
function fixedRequestPrice(model,id){
  const p=model.pricing||{},tiers=p.video_duration_prices;
  if(model.priceOverride||p.video_duration_pricing?.length||!Array.isArray(tiers))return false;
  const spec=contract(id),expected=spec.resolutions.flatMap(resolution=>(spec.resolutionDurations?.[resolution]||spec.durations).map(duration=>resolution+'|'+duration));
  const rate=Number(tiers[0]?.cost);
  return Number.isFinite(rate)&&rate>0&&tiers.length===expected.length&&
    new Set(tiers.map(t=>t.resolution+'|'+t.duration)).size===expected.length&&
    tiers.every(t=>expected.includes(t.resolution+'|'+t.duration)&&Number(t.cost)===rate);
}
const fixedFlashDPrice=model=>fixedRequestPrice(model,RETIRED_LINE_D);
const fixedH3Price=model=>fixedRequestPrice(model,'MiniMax-H3');
const fixedFastDPrice=model=>fixedRequestPrice(model,FAST_LINE_D);
const fixedMiniEPrice=model=>fixedRequestPrice(model,MINI_LINE_E);
Object.assign(module.exports,{MUSE_GROUP,MUSE_720,MUSE_1080,isMuse,isRetiredMusePublicId,fixedFlashDPrice,MINI_LINE_E,fixedMiniEPrice,FAST_LINE_D,fixedFastDPrice,fixedH3Price,RETIRED_LINE_D,RETIRED_LINE_D_PUBLIC_ID,contract,mediaModels,mediaRole,validateMode,referenceCapabilities,validateCounts,buildMedia,validateInputReferences});
