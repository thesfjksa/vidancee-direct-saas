'use strict';
// One explicitly approved paid provider smoke test per reviewed model.
// It is separate from the customer wallet, and cannot be replayed by clicking twice.
const {randomUUID}=require('node:crypto');
const {modelFor,buildPayload}=require('./omnibiu_catalog');
const {mediaModel,points}=require('./omnibiu_live');
const {OmniBiuClient,keyFingerprint}=require('./provider/omnibiu');
const {stageVideo}=require('./staged_video');
const {getSettingValue,setSettingValue,getProviderSettings}=require('./settings');
const SPECS=Object.freeze({'sd20-fast-900':{resolution:'720p',duration:4,maxPoints:147},'sd25-n':{resolution:'480p',duration:5,maxPoints:105}});
const error=(message,statusCode=400)=>Object.assign(Error(message),{statusCode});
const setting=id=>'omnibiu_smoke_'+id;
const parse=raw=>{try{return JSON.parse(raw||'null');}catch{throw error('Saved test record cannot be read. Do not repeat the paid request.',409);}};
const publicState=r=>r?{model:r.model,status:r.status,taskId:r.taskId||null,maxPoints:r.payload?.max_points??null,resolution:r.payload?.resolution??null,duration:r.payload?.duration_seconds??null,startedAt:r.startedAt,finishedAt:r.finishedAt||null,latencyMs:r.latencyMs??null,bytes:r.bytes??null,httpStatus:r.httpStatus??null}:null;
async function locked(db,id,fn){
 const conn=await db.getConnection(),name='cmm_omni_smoke_'+id;let acquired=false;
 try{const [[r]]=await conn.query('SELECT GET_LOCK(?,0) AS acquired',[name]);acquired=Number(r?.acquired)===1;if(!acquired)throw error('A test operation is already in progress. Do not resubmit.',409);return await fn();}
 finally{if(acquired)await conn.query('SELECT RELEASE_LOCK(?)',[name]).catch(()=>{});conn.release();}
}
async function smoke(db,action,id,body={},deps={}){
 if(!Object.hasOwn(SPECS,id))throw error('Unsupported smoke test model.');
 const read=deps.read||getSettingValue,write=deps.write||setSettingValue,settings=deps.settings||getProviderSettings;
 const stage=deps.stage||stageVideo,makeClient=deps.client||((apiKey)=>new OmniBiuClient({apiKey}));
 if(action==='status')return publicState(parse(await read(setting(id),'null')));
 if(!['start','check'].includes(action))throw error('Invalid smoke test action.');
 if(action==='start'&&body.confirmPaid!==true)throw error('Confirm the maximum provider charge first.');
 return locked(db,id,async()=>{
  let rec=parse(await read(setting(id),'null'));
  if(action==='start'&&rec)return publicState(rec);
  if(action==='check'&&!rec)throw error('No original test exists.',404);
  if(action==='check'&&['completed','failed','submission_unknown'].includes(rec.status))return publicState(rec);
  const s=await settings(),key=s.omnibiuApiKey;
  if(!key)throw error('Save the API key first.');
  const client=makeClient(key),save=async()=>write(setting(id),JSON.stringify(rec));
  if(action==='start'){
   if(!s.allowProviderCharges)throw error('Provider charges are paused.',409);
   const spec=SPECS[id],m=modelFor(id),live=mediaModel(m,await client.capabilities(id),key).options;
   if(!live.adapterSupported||!live.omnibiu.modes.includes('text_to_video')||!live.resolutions.includes(spec.resolution)||!live.durations.includes(spec.duration)||!live.aspectRatios.includes('16:9'))throw error('This model and low-cost test configuration are not currently verified.',409);
   const payload=buildPayload(id,{...spec,aspectRatio:'16:9',prompt:'A white paper boat floats on a calm pond in daylight, with a steady camera.',generateAudio:true});
   payload.max_points=points(live,spec);
   if(payload.max_points>spec.maxPoints)throw error('The test price exceeds the approved limit.',409);
   rec={model:id,key:'smoke-'+randomUUID(),credential:keyFingerprint(key),payload,status:'submitting',startedAt:new Date().toISOString()};
   await save();
   try{
    const result=await client.submit(id,payload,rec.key);
    if(typeof result?.id!=='string'||!/^[A-Za-z0-9_-]{1,191}$/.test(result.id))throw Error('Missing task ID');
    rec.taskId=result.id;rec.status='accepted';
   }catch(e){rec.httpStatus=e.providerStatus||null;rec.status=e.providerStatus===422?'failed':'submission_unknown';}
   await save();return publicState(rec);
  }
  if(rec.credential!==keyFingerprint(key))throw error('Restore original test account before checking.',409);
  if(!rec.taskId){rec.status='submission_unknown';await save();return publicState(rec);}
  const result=await client.task(id,rec.taskId);
  if(result?.id!==rec.taskId)throw error('Unexpected original task response.',502);
  if(result.status==='failed'){rec.status='failed';rec.finishedAt=new Date().toISOString();await save();}
  if(result.status==='succeeded'){
   const response=await client.result(id,rec.taskId);
   const output=await stage(response.body,{contentLength:response.headers.get('content-length'),maxBytes:256*1024*1024});
   try{rec.status='completed';rec.finishedAt=new Date().toISOString();rec.latencyMs=Date.parse(rec.finishedAt)-Date.parse(rec.startedAt);rec.bytes=output.size;await save();}finally{await output.cleanup();}
  }
  return publicState(rec);
 });
}
module.exports={smoke,SPECS};
