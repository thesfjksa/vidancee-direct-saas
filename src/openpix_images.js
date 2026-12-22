'use strict';
const {publicId}=require('./openpix_catalog');
const {CREDITS_PER_USD}=require('./billing');
const groups={
  gpt:'GPT生图福利分组',adobe:'adobe2全质量专属分组',flare:'GPT 2.6 五档全参分组',
  banana:'香蕉谷歌生图分组',gemini:'gemini生图稳定分组',promo:'香蕉生图特惠分组',
  mj:'Midjourney 生图专属组',grok:'grok视频生图分组',seedream:'Seedream 生图专属组',kolors:'可灵生图专属组'
};
const names={
  'gemini-nano-banana-2.1':'Nano Banana 2.1','gemini-nano-banana-3':'Nano Banana 3',
  'gemini-3.1-flash-image-preview':'Gemini 3.1 Flash Image','gemini-3-pro-image-preview':'Gemini 3 Pro Image',
  'grok-imagine-image':'Grok Imagine Image','grok-imagine-image-2.0':'Grok Imagine Image 2.0',
  'seedream-5.5':'Seedream 5.5','kolors-4.0':'Kolors 4.0'
};
function family(id){
  if(/^gpt-image-2(?:-full|-[124]k|\.5|\.[56]-(?:flare|sunburst)(?:-max|-1k)?)?$/.test(id))return 'gpt';
  if(/^mj-v(?:6\.1|7|8\.1|8\.2)$/.test(id))return 'mj';
  if(Object.hasOwn(names,id))return id.split('-')[0];
}
const label=id=>names[id]||id.replace(/^mj-/,'Midjourney ').replace(/^gpt-image-/,'GPT Image ').replace(/-/g,' ').replace(/\b(flare|sunburst|max|[124]k)\b/g,s=>s.endsWith('k')?s.toUpperCase():s[0].toUpperCase()+s.slice(1));
const imageId=id=>'studio_img_'+publicId(id).slice(7);
const isImage=id=>/^studio_img_[a-f0-9]{24}$/.test(id);
function units(row,group,type){
  const variants=row.billing_plugin_variants||[];
  if(type==='mj'){
    const prices=variants.map(v=>Number(/^tier\("request",\s*([\d.]+)\)$/.exec(v.billing_expr)?.[1]));
    return prices.length&&prices.every(n=>n>0&&n===prices[0])?prices[0]:0;
  }
  // The Grok plugin publishes a milli-credit formula. Its documented 2K
  // per-image and reference rates are separate from the generic model price.
  if(type==='grok')return variants.some(v=>v.billing_expr==='tier("image", u("charge_milli") / 1000)')?
    (row.model_name.endsWith('2.0')?0.105:0.035):0;
  const prices=row.group_quality_prices?.[group];
  return Number(prices?.high??prices?.default??row.group_model_prices?.[group]);
}
function catalog(feed,accounts,usdPerCredit,{auto=false}={}){
  if(feed?.success!==true||!Array.isArray(feed.data))throw Error('Image catalog unavailable.');
  const rows=[];
  for(const row of feed.data){
    const id=row.model_name,type=family(id);
    if(!type)continue;
    const candidates=Object.values(groups).flatMap(group=>{
      const account=accounts[group],rate=units(row,group,type);
      if(!account?.ids.has(id)||!row.enable_groups?.includes(group)||!(rate>0&&Number.isFinite(rate)))return [];
      if(type==='gpt'&&!feed.image_routing?.[id]?.[group]?.some(r=>r.qualities?.includes('high')))return [];
      return [{group,rate,credential:account.fingerprint}];
    }).sort((a,b)=>a.rate-b.rate);
    // Auto routing may retry another group. Budget for the highest verified rate.
    const route=auto?candidates.at(-1):candidates[0];
    if(!route)continue;
    const fixed=/-([24])k$/.exec(id);
    const sizes=fixed?[fixed[1]+'K']:type==='mj'?['1K']:['seedream','kolors','grok'].includes(type)?['2K']:['1K','2K','4K'];
    const quality=type==='gpt'?'high':type==='grok'&&id.endsWith('2.0')?'medium':null;
    const max={grok:5,mj:5,seedream:10,kolors:10}[type]??(id==='gemini-3-pro-image-preview'?8:14);
    const ratios=type==='kolors'?['auto']:['1:1','16:9','9:16','4:3','3:4','3:2','2:3'];
    const refRate=type==='grok'?(quality?0.0125:0.0025):0;
    rows.push({providerModelId:id,publicModelId:imageId(id),mediaType:'image',label:label(id),options:{
      catalogVerified:true,adapterSupported:usdPerCredit>0,gatewayType:'image',eligibility:{status:'eligible'},
      setupReason:usdPerCredit>0?'':'Set the quota credit cost first.',
      openpix:{...route,usdPerCredit,type,refRate},pricing:{image:route.rate*usdPerCredit},
      aspectRatios:ratios,defaultAspectRatio:ratios[0],imageSizes:sizes,defaultImageSize:sizes.at(-1),
      qualities:quality?[quality]:[],defaultQuality:quality,supportedOperations:['text-to-image','image-to-image'],
      referenceCapabilities:{textOnly:true,totalMax:max,image:{supported:true,min:0,max,roles:['image_references'],
        formats:['jpg','png','webp'],maxBytes:10000000}}
    }});
  }
  return rows;
}
function quote(model,input,count=0){
  if(!Number.isInteger(count)||count<0||count>model.referenceCapabilities.image.max)
    throw Object.assign(Error('Too many reference images.'),{statusCode:400});
  if(model.openpix.type==='mj'&&Array.from(String(input.prompt||'').trim()).length+110*count>3000)
    throw Object.assign(Error('Midjourney allows 3,000 characters including 110 per reference.'),{statusCode:400});
  const {quoteGateway}=require('./vercel_models');
  const {rate,refRate,usdPerCredit}=model.openpix;
  const amount=refRate?Math.ceil((rate+refRate*count)*1000-1e-9)/1000:rate;
  return quoteGateway({...model,priceOverride:null,pricing:{image:amount*usdPerCredit}},
    {...input,quality:model.defaultQuality},CREDITS_PER_USD);
}
function payload(model,o,refs){
  const type=model.openpix.type;
  const body={model:model.providerModelId,prompt:o.prompt,n:1};
  if(refs.length)body.images=refs.map(r=>r.url);
  if(type==='mj')return {...body,size:o.aspectRatio,quality:2};
  if(type==='kolors')return {...body,size:'auto',resolution:'2k'};
  if(type==='seedream')return {...body,size:o.aspectRatio,resolution:'2K'};
  body.size=require('./vercel_models').imageDimensions(model,o);
  if(model.defaultQuality)body.quality=model.defaultQuality;
  return body;
}
module.exports={groups,catalog,quote,payload,isImage};
