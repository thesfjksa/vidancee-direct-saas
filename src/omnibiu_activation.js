'use strict';
const {fresh,isOmniBiuModel,liveModels}=require('./omnibiu_live');
const {syncProviderModels,setProviderModelEnabled,publicProviderCatalog}=require('./provider_models');
const {getSettingValue,setSettingValue}=require('./settings');
const {OmniBiuClient}=require('./provider/omnibiu');
async function activateOmniBiu(enabled,deps={}){
 const read=deps.read||getSettingValue,write=deps.write||setSettingValue;
 if(!enabled){await write('omnibiu_enabled','false');return {enabled:false,customerModels:[],models:[]};}
 const key=await read('omnibiu_api_key','');
 if(!key)throw Object.assign(Error('Save an API key first.'),{statusCode:400});
 const rows=await (deps.discover||((key)=>liveModels(new OmniBiuClient({apiKey:key}))))(key);
 if(key!==await read('omnibiu_api_key',''))throw Object.assign(Error('Credential changed. Try again.'),{statusCode:409});
 const stored=await (deps.sync||((rows)=>syncProviderModels('omnibiu',rows)))(rows);
 const enable=deps.enable||((id)=>setProviderModelEnabled('omnibiu',id,true));
 for(let i=0;i<stored.length;i++){
  const m=stored[i];
  if(isOmniBiuModel(m.publicModelId)&&m.available&&fresh(m,key)&&!m.enabled)stored[i]=await enable(m.id);
 }
 await write('omnibiu_models_visible','true');
 // Keep the worker enabled to discover recovery even if no models are ready.
 await write('omnibiu_enabled','true');
 const catalog=await (deps.catalog||(()=>publicProviderCatalog('omnibiu',{transform:m=>fresh(m,key)?m:{...m,resolutions:[]}})))();
 const customerModels=catalog.video.filter(m=>isOmniBiuModel(m.id)).map(m=>({id:m.id,label:m.label}));
 const ids=new Set(customerModels.map(m=>m.id));
 return {enabled:true,customerModels,models:stored.filter(m=>isOmniBiuModel(m.publicModelId)).map(m=>({label:m.label,ready:ids.has(m.publicModelId),rates:m.omnibiu?.rates||{},unit:m.omnibiu?.unit,reason:m.setupReason||null}))};
}
module.exports={activateOmniBiu};
