'use strict';

const {createHash}=require('node:crypto');
const {CNY_PER_USD,cnyToCredits,roundYuanCredits}=require('./billing');

const MIB=1024*1024;
const HD=['480p','720p'];
const UHD=['480p','720p','1080p','4k'];
const WAN_RATIOS=['16:9','9:16','1:1','4:3','3:4'];
const SEEDANCE_RATIOS=[...WAN_RATIOS,'21:9'];

function spec(id,slug,label,resolutions,min,max,counts,options={}) {
  return {id,publicId:'final_'+slug,label,resolutions,min,max,counts,
    ratios:SEEDANCE_RATIOS,billing:'videos',...options};
}

// Only reviewed standard-video contracts whose prices can be reserved up front.
const MODELS=[
  spec('seedance-2-5-second-line-v','seedance_2_5_v','Seedance 2.5 · Line V',UHD,4,30,[30,10,10],{billing:'seconds',assets:true,frames:true,totalMax:50,videoRateTiers:true,promptMax:30000,ratios:[...SEEDANCE_RATIOS,'adaptive']}),
  spec('seedance-2-5-flash-second-line-l','seedance_2_5_flash_l','Seedance 2.5 Flash · Line L',HD,4,30,[10,5,5],{billing:'seconds',assets:true,totalMax:20,promptMax:15000,promptMaxBytes:65536,ratios:WAN_RATIOS,imageDimensions:true}),
  spec('seedance-2-5-request-line-b','seedance_2_5_b','Seedance 2.5 · Line B',['480p','720p','1080p'],4,30,[30,10,10],{frames:true,totalMax:50,promptMax:45000,ratios:['16:9','9:16','1:1','21:9']}),
  spec('seedance-2-0-mini-second-line-l','seedance_2_0_mini_l','Seedance 2.0 Mini · Line L',HD,5,15,[9,3,3],{billing:'seconds',assets:true,totalMax:12,promptMax:30000,promptMaxBytes:65536,ratios:WAN_RATIOS,imageDimensions:true}),
  // Admin setup must list this route even before the saved key and live price are verified.
  // Both deployed web and worker processes must use this same model registry.
  spec('happywan','happywan_per_second','HappyWan · Per second',['480p','720p','1080p'],4,45,[50,10,10],{billing:'seconds',frames:true,totalMax:50,billReferenceVideo:true,referenceVideoMax:30,separateReferenceLimit:true,happywanRates:true,needsAudioVisual:true}),
  spec('happywan-request','happywan_fixed','HappyWan · Per video',['480p','720p','1080p'],4,45,[50,10,10],{frames:true,totalMax:70,billReferenceVideo:true,referenceVideoMin:1.8,referenceVideoMax:45.2,referenceAudioMax:45.2,separateReferenceLimit:true,happywanFixedRates:true,needsAudioVisual:true,ratios:[...SEEDANCE_RATIOS,'adaptive'],defaultResolution:'1080p'}),
  spec('wan3-second','wan_3_0_per_second','Wan 3.0 · Per second',['480p','720p','1080p'],2,30,[10,5,5],{ratios:[...SEEDANCE_RATIOS,'adaptive'],billing:'seconds',frames:true,billReferenceVideo:true,referenceVideoMax:15,wanMedia:true,defaultResolution:'1080p',defaultAspectRatio:'adaptive'}),
];
const byPublicId=new Map(MODELS.map(model=>[model.publicId,model]));
const isListedEveModel=id=>MODELS.some(model=>model.id===id);
// A family is a CMMTools selection alias, never an EveAPIs provider ID.
const FAMILIES=[
  ['final_family_seedance_2_5','Seedance 2.5',id=>id.startsWith('final_seedance_2_5_')&&!id.startsWith('final_seedance_2_5_flash')],
  ['final_family_seedance_2_5_flash','Seedance 2.5 Flash',id=>id.startsWith('final_seedance_2_5_flash')],
  ['final_family_seedance_2_0','Seedance 2.0',id=>id==='final_seedance_2_0'||(id.startsWith('final_seedance_2_0_')&&!/^final_seedance_2_0_(fast|mini)/.test(id))],
  ['final_family_seedance_2_0_fast','Seedance 2.0 Fast',id=>id.startsWith('final_seedance_2_0_fast')],
  ['final_family_seedance_2_0_mini','Seedance 2.0 Mini',id=>id.startsWith('final_seedance_2_0_mini')],
  ['final_family_happywan','HappyWan',id=>['final_happywan_per_second','final_happywan_fixed'].includes(id)],
  ['final_family_wan','Wan',id=>id.startsWith('final_wan_')],
];
const familyById=new Map(FAMILIES.map(([id,label,matches])=>[id,{label,matches}]));
// Retain old mixed-billing aliases for saved jobs and API clients. New
// customer selections always pin the requested billing contract.
const BILLING_TABS=[['fixed','videos','per_request','Fixed'],['per_second','seconds','per_second','Per second']];
for(const [id,label,matches] of FAMILIES){
  for(const [suffix,unit] of BILLING_TABS)
    familyById.set(id+'_'+suffix,{label,matches:route=>matches(route)&&byPublicId.get(route)?.billing===unit});
}
const isEveFamily=id=>familyById.has(id);
const isEveModel=id=>byPublicId.has(id)||isEveFamily(id);
const eveFamilyContains=(family,route)=>byPublicId.has(route)&&Boolean(familyById.get(family)?.matches(route));

function groupEveCatalog(routes,{splitBilling=false}={}) {
  const union=values=>[...new Set(values)];
  const max=values=>Math.max(0,...values.map(Number).filter(Number.isFinite));
  const groups=splitBilling?FAMILIES.flatMap(([id,label])=>BILLING_TABS.map(([suffix,unit,billingMode,caption])=>{
    const alias=id+'_'+suffix;
    return [alias,label+' · '+caption,familyById.get(alias).matches,billingMode,suffix];
  })):FAMILIES;
  return groups.flatMap(([id,label,matches,billingMode,billingTab])=>{
    const rows=routes.filter(row=>byPublicId.has(row.id)&&matches(row.id));
    if(!rows.length)return [];
    const resolutions=union(rows.flatMap(row=>row.resolutions.map(r=>r.id))).map(r=>({
      id:r,label:r,durations:union(rows.flatMap(row=>(row.resolutions.find(x=>x.id===r)?.durations||[]).map(d=>d.seconds)))
        .sort((a,b)=>a-b).map(seconds=>({seconds,label:seconds+' sec',cost:null})),
    }));
    const durations=union(resolutions.flatMap(r=>r.durations.map(d=>d.seconds))).sort((a,b)=>a-b)
      .map(seconds=>({seconds,label:seconds+' sec',cost:null}));
    const capabilities={textOnly:rows.some(r=>r.capabilities.textOnly),totalMax:max(rows.map(r=>r.capabilities.totalMax))};
    for(const kind of ['image','video','audio']){
      const caps=rows.map(r=>r.capabilities[kind]).filter(c=>c?.supported);
      capabilities[kind]={supported:caps.length>0,max:max(caps.map(c=>c.max)),min:0,
        roles:union(caps.flatMap(c=>c.roles||[])),requiredRoles:[],
        maxBytes:max(caps.map(c=>c.maxBytes)),formats:union(caps.flatMap(c=>c.formats||[])),
        needsImage:caps.length>0&&caps.every(c=>c.needsImage===true),
        ...(caps.length&&caps.every(c=>c.maxTotalSeconds>0)?{maxTotalSeconds:max(caps.map(c=>c.maxTotalSeconds))}:{})};
    }
    return [{id,label:rows.length===1?rows[0].label:label,dynamicCost:true,eveFamily:true,routeCount:rows.length,
      ...(billingMode?{billingMode,billingTab}:{}),
      defaultResolution:rows.length===1&&rows[0].defaultResolution?rows[0].defaultResolution:resolutions.some(r=>r.id==='720p')?'720p':resolutions[0].id,
      defaultDuration:durations.some(d=>d.seconds===5)?5:durations[0].seconds,
      resolutions,durations,aspectRatios:union(rows.flatMap(r=>r.aspectRatios)),
      defaultAspectRatio:rows.length===1&&rows[0].defaultAspectRatio?rows[0].defaultAspectRatio:'16:9',promptMaxChars:max(rows.map(r=>r.promptMaxChars)),capabilities}];
  });
}

function selectEveRoute(family,routes,input,{forQuote=false}={}) {
  const candidates=[];
  for(const model of routes){
    if(!eveFamilyContains(family,model.publicModelId))continue;
    try{
      const spec=byPublicId.get(model.publicModelId);
      const hint=forQuote&&input.previewEveReferences&&typeof input.previewEveReferences==='object'?input.previewEveReferences:null;
      const order=typeof input.referenceOrder==='string'?JSON.parse(input.referenceOrder||'[]'):input.referenceOrder||[];
      const reused=typeof input.reuseImageIds==='string'?JSON.parse(input.reuseImageIds||'[]'):input.reuseImageIds||[];
      const previewVideos=forQuote&&Array.isArray(input.previewVideoSeconds)?input.previewVideoSeconds:[];
      const counts=[(input.images||[]).length+reused.length,(input.videos||[]).length,(input.audios||[]).length];
      const roles=hint?hint.imageRoles:order.map(r=>r.role);
      if(hint){
        if(!Array.isArray(roles)||roles.length>100||!Number.isInteger(hint.audioCount)||hint.audioCount<0||hint.audioCount>100)fail('Invalid reference preview.');
        counts[0]=Math.max(counts[0],roles.length);
        counts[2]=Math.max(counts[2],hint.audioCount);
      }
      counts[1]=Math.max(counts[1],previewVideos.length);
      if(counts.some((n,i)=>n>spec.counts[i])||counts.reduce((a,b)=>a+b,0)>(spec.totalMax||spec.counts.reduce((a,b)=>a+b,0)))continue;
      const frameRoles=roles.filter(r=>r==='start_image'||r==='end_image');
      if(roles.some(r=>r&&!model.referenceCapabilities.image.roles.includes(r)))continue;
      if(frameRoles.length&&spec.videoRateTiers&&input.aspectRatio==='adaptive')continue;
      if(frameRoles.length&&(!spec.frames||frameRoles.length!==counts[0]||counts[1]||counts[2]||!frameRoles.includes('start_image')||new Set(frameRoles).size!==frameRoles.length))continue;
      if((spec.needsImage&&(counts[1]||counts[2])||spec.needsAudioImage&&counts[2])&&!counts[0])continue;
      if(spec.needsAudioVisual&&counts[2]&&!counts[0]&&!counts[1])continue;
      if(spec.lowerResolutionVideoOnly&&counts[1]&&!HD.includes(input.resolution||model.defaultResolution))continue;
      const quote=eveQuote(model,input,{forQuote});
      candidates.push({model,quote});
    }catch(error){if(error.statusCode!==400&&!(error instanceof SyntaxError))throw error;}
  }
  candidates.sort((a,b)=>a.quote.sourceCny-b.quote.sourceCny||a.model.publicModelId.localeCompare(b.model.publicModelId));
  if(!candidates.length)fail('No available route in this model family supports these settings and references.');
  return candidates[0];
}
const keyFingerprint=key=>createHash('sha256').update(key).digest('hex');
const PRICE_TTL_MS=20*60*1000;
const REFRESH_MS=5*60*1000;

function fail(message) {
  throw Object.assign(new Error(message),{statusCode:400});
}

function pricingRates(spec,row) {
  if(!row?.enable_groups?.includes('default')||!row.supported_endpoint_types?.includes('openai_video'))return null;
  if(!row.billing_expr && spec.documentedRate &&
    row.billing_usage_schema?.videos?.unit==='count' &&
    row.billing_usage_schema?.resolution?.enum?.join(',')===spec.resolutions.join(','))
    return {[spec.resolutions[0]]:spec.documentedRate};

  // EVA's public catalog expresses base amounts in USD with ¥7.30 display
  // conversion. Parse only constant per-video/per-second resolution tiers.
  // Never evaluate a provider expression or give unknown terms a zero price.
  if(row.billing_mode!=='tiered_expr'||typeof row.billing_expr!=='string'||row.billing_expr.length>3000)return null;
  if(spec.happywanFixedRates){
    // Exact published three-way tree: one output clip plus measured input
    // video seconds. Never execute provider expressions or ignore extra terms.
    const tiers=[];
    const syntax=row.billing_expr.replace(/\s/g,'').replace(/tier\("([A-Za-z0-9]+)",u\("videos"\)\*(\d+(?:\.\d+)?)\+u\("input_seconds"\)\*(\d+(?:\.\d+)?)\)/g,(_match,label,base,input)=>{
      tiers.push({label,base:Number(base),input:Number(input)});return 'T';
    });
    const expected='u("resolution")=="480p"?T:(u("resolution")=="720p"?T:T)';
    if(syntax!==expected||tiers.map(t=>t.label).join(',')!=='480p,720p,1080p'||
       tiers.some(t=>!Number.isFinite(t.base)||!Number.isFinite(t.input)||t.base<=0||t.input<=0))return null;
    const rates=Object.fromEntries(tiers.flatMap(t=>[[t.label,roundYuanCredits(t.base*7.3)],[t.label+'-input',roundYuanCredits(t.input*7.3)]]));
    return Object.values(rates).every(rate=>Number.isFinite(rate)&&rate>0)?rates:null;
  }
  if(spec.happywanRates){
    // HappyWan charges the same resolution rate for output and input video seconds.
    // Accept only the documented constant expression, never arbitrary pricing code.
    const tiers=[],conditions=[];
    const syntax=row.billing_expr.replace(/\s/g,'')
      .replace(/tier\("([A-Za-z0-9]+)",u\("seconds"\)\*(\d+(?:\.\d+)?)\+u\("input_seconds"\)\*(\d+(?:\.\d+)?)\)/g,(_match,label,output,input)=>{
        tiers.push({label,output:Number(output),input:Number(input)});
        return 'T';
      })
      .replace(/u\("resolution"\)=="([A-Za-z0-9]+)"\?/g,(_match,label)=>{conditions.push(label);return '?';})
      .replace(/[()]/g,'');
    if(syntax!=='?T:?T:T'||tiers.map(t=>t.label.toLowerCase()).join(',')!=='480p,720p,1080p'||
      conditions.length!==2||conditions.some((label,i)=>label!==tiers[i].label)||
      tiers.some(t=>!Number.isFinite(t.output)||t.output<=0||t.input!==t.output))return null;
    return Object.fromEntries(tiers.map(t=>[t.label.toLowerCase(),roundYuanCredits(t.output*7.3)]));
  }
  if(spec.videoRateTiers){
    // Match the documented decision tree, not arbitrary executable expressions.
    const tiers=[];
    const syntax=row.billing_expr.replace(/\s/g,'').replace(/tier\("([A-Za-z0-9-]+)",u\("seconds"\)\*(\d+(?:\.\d+)?)\)/g,(_match,label,amount)=>{
      tiers.push([label,roundYuanCredits(Number(amount)*7.3)]);
      return 'T';
    });
    const expected='u("resolution")=="480p"?T:(u("resolution")=="720p"?T:(u("resolution")=="1080p"?(u("has_reference_video")==true?T:T):(u("has_reference_video")==true?T:T)))';
    if(syntax!==expected||tiers.map(t=>t[0]).join(',')!=='480p,720p,1080p-ref,1080p,4k-ref,4k'||tiers.some(t=>!Number.isFinite(t[1])||t[1]<=0))return null;
    const rates=Object.fromEntries(tiers);
    return rates['1080p-ref']>=rates['1080p']&&rates['4k-ref']>=rates['4k']?rates:null;
  }
  const tiers=[],conditions=[];
  const syntax=row.billing_expr.replace(/\s/g,'')
    .replace(/tier\("([A-Za-z0-9]+)",u\("(videos|seconds)"\)\*(\d+(?:\.\d+)?)\)/g,(_match,label,unit,amount)=>{
      tiers.push({label,unit,amount:Number(amount)});
      return 'T';
    })
    .replace(/u\("resolution"\)=="([A-Za-z0-9]+)"\?/g,(_match,condition)=>{
      conditions.push(condition);
      return '?';
    }).replace(/[()]/g,'');
  if(tiers.length===0 || syntax!=='?T:'.repeat(tiers.length-1)+'T' ||
    conditions.some((condition,i)=>condition!==tiers[i].label) ||
    tiers.some(tier=>tier.unit!==spec.billing||!(tier.amount>0)))return null;

  if(tiers.length===1&&tiers[0].label==='video')
    return Object.fromEntries(spec.resolutions.map(resolution=>[resolution,roundYuanCredits(tiers[0].amount*7.3)]));
  const rates=Object.fromEntries(tiers.map(({label,amount})=>[label.toLowerCase(),roundYuanCredits(amount*7.3)]));
  return tiers.length===spec.resolutions.length&&spec.resolutions.every(resolution=>rates[resolution]>0)?rates:null;
}

function modelRows(account,pricing,key,now=Date.now(),onDiagnostic=()=>{}) {
  if(!Array.isArray(account?.data)||pricing?.success!==true||!Array.isArray(pricing.data))
    throw new Error('The video catalog returned an unexpected response.');
  const accountIds=new Set(account.data.map(row=>row?.id));
  const rowsById=new Map(pricing.data.map(row=>[row?.model_name,row]));
  return MODELS.flatMap(spec=>{
    // Report only the known model ID, a fixed reason, and safe public pricing metadata.
    // Never include key, account response, headers, prompts or generation data.
    const priceRow=rowsById.get(spec.id);
    const reject=(reason,details={})=>{onDiagnostic({id:spec.id,reason,...details});return [];};
    if(!accountIds.has(spec.id))return reject('key_model_missing');
    if(!priceRow)return reject('public_price_missing');
    if(!Array.isArray(priceRow.enable_groups)||!priceRow.enable_groups.includes('default'))return reject('default_group_missing');
    if(!Array.isArray(priceRow.supported_endpoint_types)||!priceRow.supported_endpoint_types.includes('openai_video'))return reject('video_endpoint_missing');
    const rates=pricingRates(spec,priceRow);
    // Never evaluate or trust an unsupported pricing expression. The admin-only
    // diagnostic is a bounded display of public formula text, not executable code.
    if(!rates){
      const expr=priceRow.billing_expr;
      const formula=typeof expr==='string'&&expr.length<=3000&&/^[a-zA-Z0-9_".()?!,:+*<>=&|% /\-\s]+$/.test(expr)&&
        !/https?:|bearer|sk-|api[_-]?key|token[_-]?secret/i.test(expr)?expr.replace(/\s+/g,' ').trim():null;
      const mode=typeof priceRow.billing_mode==='string'&&/^[a-z_]{1,40}$/.test(priceRow.billing_mode)?priceRow.billing_mode:null;
      return reject('unsupported_price_formula',{mode,formula});
    }
    // Preserve the existing fail-closed group multiplier rule.
    if(!priceRow.enable_groups.every(group=>pricing.group_ratio?.[group]===1))return reject('group_multiplier_mismatch',{
      defaultMultiplier:Number.isFinite(pricing.group_ratio?.default)?pricing.group_ratio.default:null,
      nonUnitGroupCount:priceRow.enable_groups.filter(group=>pricing.group_ratio?.[group]!==1).length,
    });
    onDiagnostic({id:spec.id,reason:'verified'});
    const [image,video,audio]=spec.counts;
    const references={
      textOnly:true,totalMax:spec.totalMax||image+video+audio,
      image:{supported:true,max:image,min:0,maxBytes:10*MIB,formats:['jpeg','jpg','png','webp'],
        roles:['image_references',...(spec.frames?['start_image','end_image']:[])],...(spec.imageDimensions?{minPixels:300,maxPixels:6000,maxAspectRatio:2.5}:{})},
      video:{supported:video>0,max:video,min:0,maxBytes:25*MIB,formats:['mp4'],
        roles:video?['video_references']:[],...((spec.referenceVideoMax||spec.billReferenceVideo)?{maxTotalSeconds:spec.referenceVideoMax||15}:{})},
      audio:{supported:audio>0,max:audio,min:0,maxBytes:15*MIB,formats:['mp3','wav'],
        roles:audio?['audio_references']:[],...(spec.referenceAudioMax?{maxTotalSeconds:spec.referenceAudioMax}:{}),needsImage:Boolean(spec.needsImage||spec.needsAudioImage||spec.needsAudioVisual)},
    };
    return [{providerModelId:spec.id,publicModelId:spec.publicId,label:spec.label,mediaType:'video',
      options:{catalogVerified:true,adapterSupported:true,
        durations:Array.from({length:spec.max-spec.min+1},(_,i)=>spec.min+i),defaultDuration:5,
        resolutions:spec.resolutions,defaultResolution:spec.defaultResolution||(spec.resolutions.includes('720p')?'720p':spec.resolutions[0]),
        aspectRatios:spec.ratios,defaultAspectRatio:spec.defaultAspectRatio||'16:9',referenceCapabilities:references,
        inputLimits:{text:{max_chars:spec.promptMax||20000}},
        eveapis:{rates,billing:spec.billing,credential:keyFingerprint(key),checkedAt:now}},
    }];
  });
}

function freshEveModel(model,key,now=Date.now()) {
  const spec=byPublicId.get(model?.publicModelId);
  return Boolean(key&&spec?.id===model?.providerModelId&&model?.ready&&model.available&&model.enabled&&
    // Reject an old Line B row immediately, even while its old quote is within TTL.
    (spec.id!=='seedance-2-5-request-line-b'||(model.resolutions?.join(',')===spec.resolutions.join(',')&&model.durations?.[0]===spec.min&&model.durations?.at(-1)===spec.max&&spec.resolutions.every(r=>model.eveapis?.rates?.[r]>0)))&&
    (!spec.happywanFixedRates||(model.eveapis?.billing==='videos'&&spec.resolutions.every(r=>Number.isFinite(model.eveapis?.rates?.[r])&&model.eveapis.rates[r]>0&&Number.isFinite(model.eveapis?.rates?.[r+'-input'])&&model.eveapis.rates[r+'-input']>0)))&&
    model.eveapis?.credential===keyFingerprint(key)&&now-model.eveapis.checkedAt<PRICE_TTL_MS);
}

function videoSeconds(input,forQuote,spec) {
  const {mp4Seconds}=require('./vercel_models');
  const files=input.videos||[];
  const values=files.length?files.map(file=>{
    try{return mp4Seconds(file.data);}catch{return null;}
  }):forQuote&&Array.isArray(input.previewVideoSeconds)?input.previewVideoSeconds.map(Number):[];
  if(values.some(seconds=>!Number.isFinite(seconds)||seconds<=0))fail('Use MP4 references with a readable duration.');
  if(spec?.referenceVideoMin&&values.some(seconds=>seconds<spec.referenceVideoMin))
    fail('Each reference video must be at least '+spec.referenceVideoMin+' seconds.');
  const total=values.reduce((sum,seconds)=>sum+seconds,0);
  if(spec?.referenceVideoMax&&total>spec.referenceVideoMax)
    fail('Reference videos can total up to '+spec.referenceVideoMax+' seconds.');
  return total;
}

function eveSourcePrice(model,chosen,referenceSeconds=0) {
  const spec=byPublicId.get(model.publicModelId);
  if(!spec||!spec.resolutions.includes(chosen.resolution)||!Number.isInteger(chosen.duration)||chosen.duration<spec.min||chosen.duration>spec.max)fail('Unsupported model settings. Please refresh and try again.');
  const rateKey=spec?.videoRateTiers&&referenceSeconds>0&&!HD.includes(chosen.resolution)?chosen.resolution+'-ref':chosen.resolution;
  const rate=model.eveapis?.rates?.[rateKey];
  if(!spec||!(rate>0))fail('This model price is unavailable.');
  const refs=spec.billReferenceVideo?referenceSeconds:0;
  const maxRefs=spec.referenceVideoMax||15;
  if(!Number.isFinite(refs)||refs<0||refs>maxRefs)fail(spec.separateReferenceLimit?'Reference video can total up to '+maxRefs+' seconds.':'Reference video can total up to '+maxRefs+' seconds, with up to 30 seconds for input and output combined.');
  if(!spec.separateReferenceLimit&&chosen.duration+refs>30)fail('Reference video can total up to 15 seconds, with up to 30 seconds for input and output combined.');
  if(spec.happywanFixedRates){
    const inputRate=model.eveapis?.rates?.[chosen.resolution+'-input'];
    if(!Number.isFinite(inputRate)||inputRate<=0)fail('This model reference video price is unavailable.');
    // Reserve conservatively to a whole reference second, as with HappyWan
    // per-second. Output duration does not affect the fixed base price.
    return roundYuanCredits(rate+inputRate*Math.ceil(refs));
  }
  return roundYuanCredits(rate*(spec.billing==='seconds'?chosen.duration+Math.ceil(refs):1));
}

function validateEveReferences(model,input,{forQuote=false}={}) {
  const {validateReferences}=require('./vercel_models');
  validateReferences(model,input,{forQuote});
  const spec=byPublicId.get(model.publicModelId);
  const videos=Math.max((input.videos||[]).length,forQuote&&Array.isArray(input.previewVideoSeconds)?input.previewVideoSeconds.length:0), audios=(input.audios||[]).length;
  const reused=typeof input.reuseImageIds==='string'?JSON.parse(input.reuseImageIds||'[]'):input.reuseImageIds||[];
  const images=(input.images||[]).length+reused.length;
  const order=typeof input.referenceOrder==='string'?JSON.parse(input.referenceOrder||'[]'):input.referenceOrder||[];
  const frames=order.filter(ref=>ref.role==='start_image'||ref.role==='end_image');
  if(frames.length&&!spec.frames)fail('This model does not support first/last frames.');
  if(frames.length&&spec.videoRateTiers&&input.aspectRatio==='adaptive')fail('Choose a fixed aspect ratio for first/last frames.');
  if(frames.length&&(frames.length!==images||videos||audios||frames.every(ref=>ref.role==='end_image')))
    fail('Choose a start frame with an optional end frame, or use reference files.');
  if(spec.needsImage && (videos||audios) && !images)fail('Add a reference image to use video or audio references with this model.');
  if(spec.needsAudioImage && audios && !images)fail('Add a reference image to use audio references with this model.');
  if(spec.needsAudioVisual&&audios&&!images&&!videos)fail('Add a reference image or video to use audio references with this model.');
  if(spec.referenceAudioMax){
    // WAV duration can be measured locally. MP3 duration is checked upstream,
    // consistent with the other video adapters; audio does not affect billing.
    const {wavSeconds}=require('./media_info');
    const measured=(input.audios||[]).map(file=>wavSeconds(file.data)).filter(seconds=>seconds!==null);
    if(measured.some(seconds=>seconds<1.8||seconds>spec.referenceAudioMax)||measured.reduce((a,b)=>a+b,0)>spec.referenceAudioMax)
      fail('Reference audio must be 1.8–45.2 seconds per clip and at most 45.2 seconds total.');
  }
  if(spec.lowerResolutionVideoOnly&&videos&&!HD.includes(input.resolution||model.defaultResolution))
    fail('Use 480p or 720p for this model when adding a video reference.');
}

function eveQuote(model,input,{forQuote=false}={}) {
  const {selection}=require('./vercel_models');
  const chosen=selection(model,input);
  validateEveReferences(model,input,{forQuote});
  const spec=byPublicId.get(model.publicModelId);
  if(forQuote&&!spec.counts[1]&&Array.isArray(input.previewVideoSeconds)&&input.previewVideoSeconds.length)
    fail('Unsupported video references for this model.');
  const referenceSeconds=(spec.billReferenceVideo||spec.referenceVideoMax||spec.videoRateTiers)?videoSeconds(input,forQuote,spec):0;
  if(spec.promptMaxBytes&&Buffer.byteLength(String(input.prompt||''),'utf8')>spec.promptMaxBytes)fail('The prompt exceeds this model’s 64 KiB text limit.');
  const sourceCny=eveSourcePrice(model,chosen,referenceSeconds);
  return {...chosen,referenceSeconds,sourceCny,cost:cnyToCredits(sourceCny)};
}

function eveModelUsd(model,chosen) {
  return eveSourcePrice(model,chosen)/CNY_PER_USD;
}

function evePayload(model,options,refs) {
  const spec=byPublicId.get(model.publicModelId);
  if(!spec||spec.id!==model.providerModelId)fail('This model is unavailable.');
  if(spec.promptMaxBytes&&Buffer.byteLength(String(options.prompt||''),'utf8')>spec.promptMaxBytes)fail('The prompt exceeds this model’s 64 KiB text limit.');
  const payload={model:spec.id,prompt:options.prompt,seconds:options.duration,resolution:options.resolution,aspect_ratio:options.aspectRatio};
  const fields={image:'reference_images',video:'reference_videos',audio:'reference_audios'};
  const assets=[];
  const hasFrames=refs.some(ref=>ref.role==='start_image'||ref.role==='end_image');
  for(const ref of refs) {
    const url=new URL(ref.url);
    const kind=ref.mimeType.split('/')[0];
    if(url.protocol!=='https:'||url.username||url.password||!Object.hasOwn(fields,kind))
      fail('Reference files require a valid HTTPS link.');
    const frame=ref.role==='start_image'?'first_frame':ref.role==='end_image'?'last_frame':null;
    if(hasFrames&&(!frame||kind!=='image'||!spec.frames))
      fail('Choose either start/end frames or reference files for this generation.');
    if(!spec.counts[['image','video','audio'].indexOf(kind)])fail('Unsupported '+kind+' references for this model.');
    if(spec.wanMedia)assets.push({type:frame||'reference_'+kind,url:url.href});
    else if(spec.assets)assets.push({media_type:kind,url:url.href,role:frame||'reference'});
    else if(frame)payload[spec.happywanRates?frame:frame+'_image']=url.href;
    else (payload[fields[kind]]??=[]).push(url.href);
  }
  if(spec.wanMedia){
    payload.duration=payload.seconds; delete payload.seconds;
    payload.ratio=payload.aspect_ratio; delete payload.aspect_ratio;
    payload.resolution=payload.resolution.toUpperCase();
    if(assets.length)payload.media=assets;
  }else if(assets.length)payload.reference_assets=assets;
  if(spec.videoRateTiers){
    // Keep the stored quote tied to the actual uploaded video presence.
    if(Boolean(options.referenceSeconds)!==assets.some(asset=>asset.media_type==='video'))fail('Reference video selection changed. Please refresh and try again.');
    payload.duration=payload.seconds; delete payload.seconds;
    payload.ratio=payload.aspect_ratio; delete payload.aspect_ratio;
    payload.generate_audio=true;
  }
  return payload;
}

module.exports={MODELS,REFRESH_MS,isListedEveModel,isEveModel,isEveFamily,eveFamilyContains,groupEveCatalog,selectEveRoute,keyFingerprint,modelRows,freshEveModel,
  eveSourcePrice,eveQuote,eveModelUsd,evePayload};
