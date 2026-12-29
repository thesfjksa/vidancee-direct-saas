'use strict';
const {createHash}=require('node:crypto');
const {api,upload,rawOptions}=require('./lumenon');
const {selection,quoteGateway,validateReferences}=require('./vercel_models');
const {CREDITS_PER_USD}=require('./billing');
const fail=(message,statusCode=400)=>{throw Object.assign(Error(message),{statusCode});};
const nano={'1:1':'SQUARE','4:3':'LANDSCAPE_FOUR_THREE','3:4':'PORTRAIT_THREE_FOUR','16:9':'LANDSCAPE','9:16':'PORTRAIT'};
const standard=[...Object.keys(nano),'3:2','2:3'];
const specs=new Map();
function register(providerModelId,label,family,max,promptMaxChars,aspectRatios,imageSizes=[],qualities=[]){
  const id='studio_art_'+createHash('sha256').update(providerModelId).digest('hex').slice(0,16);
  specs.set(id,{id,label,providerModelId,family,max,promptMaxChars,aspectRatios,imageSizes,qualities});
}
for(const [id,label] of Object.entries({nano_banana_3:'3',nano_banana_2:'2.1',imagen_4:'2 Lite'})){
  register(id,'Nano Banana '+label,'veo',5,7000,Object.keys(nano),['Native','2K','4K',...(id==='nano_banana_3'?['8K']:[])]);
}
register('gtmage-2.5','GTMage 2.5','gt-mage',3,7500,standard);
for(const v of ['2.5','2.6'])for(const variant of ['Sunburst','Flare']){
  register('gtmage-'+v+'-'+variant.toLowerCase(),'GTMage '+v+' '+variant,'gt-mage',16,v==='2.6'?7000:7500,
    [...standard,'21:9','5:4','4:5',...(v==='2.6'?['3:1','1:3','1:2','2:1']:[])],['1K','2K','4K'],['low','medium','high']);
}
for(const [id,label,max,limit] of [['5_5','5.5',10,7000],['5_0','5.0',4,5000],['5_0_pro','5.0 Pro',10,5000]]){
  register('dance_image_'+id,'Dream Image '+label,'dance',max,limit,[...standard,'auto'],id==='5_0'?['2K']:['1K','2K']);
}
function describe(spec,rows){
  const {id,label,aspectRatios,qualities,family,providerModelId}=spec;
  const offers=rows.filter(r=>r.model===providerModelId&&r.duration===0&&r.in_stock===true&&Number.isInteger(r.price)&&r.price>0&&spec.imageSizes.includes(r.resolution?.toUpperCase()));
  const imageSizes=family==='dance'?spec.imageSizes.filter(size=>offers.some(r=>r.resolution.toUpperCase()===size)):spec.imageSizes;
  if(family==='dance'&&!imageSizes.length)return null;
  const max=Math.min(spec.max,...offers.map(r=>r.max_refs??spec.max));
  const promptMaxChars=Math.min(spec.promptMaxChars,...offers.map(r=>r.prompt_max||spec.promptMaxChars));
  const capabilities={textOnly:true,totalMax:max,image:{supported:max>0,min:0,max,roles:['image_references'],formats:['jpg','png','webp'],maxBytes:20000000}};
  const view={id,label,aspectRatios,defaultAspectRatio:'1:1',imageSizes,defaultImageSize:family==='veo'?'Native':imageSizes.includes('2K')?'2K':imageSizes[0],
    qualities,defaultQuality:qualities[0]?'high':null,capabilities,promptMaxChars,dynamicCost:true,referencePricing:true,cost:null};
  return {...view,view,providerModelId,family,offers,mediaType:'image',adapterSupported:true,referenceCapabilities:capabilities,inputLimits:{text:{max_chars:promptMaxChars}}};
}
async function catalog(s){
  if(!s.lumenonEnabled||!s.lumenonApiKey||!(s.lumenonUsdPerCredit>0))return [];
  // The Dance stock feed is independent of the two multipart APIs.
  const rows=await rawOptions(s.lumenonApiKey).catch(()=>[]);
  return [...specs.values()].map(spec=>describe(spec,rows)?.view).filter(Boolean);
}
function maxRefs(model,{aspectRatio,quality,imageSize}){
  if(!model.providerModelId.startsWith('gtmage-2.6')||quality!=='high'||imageSize==='1K')return model.capabilities.image.max;
  const ratio=aspectRatio.split(':').map(Number).sort((a,b)=>b-a).join(':');
  return (imageSize==='4K'?{'21:9':15,'2:1':13,'16:9':10,'3:2':8,'4:3':6,'5:4':5,'1:1':0}:{'4:3':14,'5:4':14,'1:1':9})[ratio]??16;
}
// Rates are hundredths of a provider credit for a single requested output.
// GTMage variants charge five units per weight point, including references.
function rate(model,chosen,count){
  if(model.family==='dance')return model.offers.find(r=>r.resolution.toUpperCase()===chosen.imageSize).price;
  if(!chosen.quality)return 100;
  const weights={low:[2,5,10],medium:[5,11,22],high:[8,20,40]};
  return 5*(weights[chosen.quality][model.imageSizes.indexOf(chosen.imageSize)]+count);
}
async function order(access,s,body,preview=false,fresh=false){
  const spec=specs.get(body.model);
  if(!spec)fail('This image model is no longer available. Choose a current image model.',403);
  if(!access.lumenon||!s.lumenonEnabled||!s.lumenonApiKey||!(s.lumenonUsdPerCredit>0))fail('This image model is unavailable.',403);
  const model=describe(spec,spec.family==='dance'?await rawOptions(s.lumenonApiKey,0,fresh):[]);
  if(!model)fail('This image model is temporarily unavailable.',503);
  const input={...body,reuseImageIds:undefined};
  validateReferences(model,input,{forQuote:preview});
  const count=preview?(body.previewImageCount??0):(body.images?.length||0);
  const chosen=selection(model,input),max=maxRefs(model,chosen);
  if(!Number.isInteger(count)||count<0||count>max)fail('This combination allows up to '+max+' reference images.');
  const amount=rate(model,chosen,count)*s.lumenonUsdPerCredit/100;
  return {model,quote:quoteGateway({...model,pricing:{image:amount}},input,CREDITS_PER_USD)};
}
async function start(key,model,o,images){
  const fields={model:model.providerModelId,prompt:o.prompt},resolution=o.imageSize?.toLowerCase();
  if(model.family==='dance'){
    const refs=await upload(key,images.map(i=>({media_kind:'image',media_data:i.data,mime_type:i.mimeType})));
    return api(key,'images',{...fields,resolution,aspect_ratio:o.aspectRatio,...refs});
  }
  const form=new FormData();
  if(model.family==='veo'){
    Object.assign(fields,{number_of_images:'1',aspect_ratio:'IMAGE_ASPECT_RATIO_'+nano[o.aspectRatio]});
    if(resolution!=='native')fields.upscale_resolution=resolution;
  }else{
    Object.assign(fields,{n:'1',size:o.aspectRatio});
    if(o.quality)Object.assign(fields,{quality:o.quality,resolution});
  }
  for(const [k,v] of Object.entries(fields))form.append(k,v);
  for(const [i,file] of images.entries())form.append('reference_images',new Blob([file.data],{type:file.mimeType}),'ref-'+i+'.'+file.mimeType.split('/')[1]);
  return api(key,'create-image',form,model.family);
}
module.exports={catalog,order,start,isImage:id=>specs.has(id),family:id=>specs.get(id)?.family};
