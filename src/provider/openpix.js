'use strict';
const {createHash}=require('node:crypto');
const {BASE_URL,VIDEO_GROUP,SEEDANCE_GROUP,mediaModels,mediaRole,validateMode}=require('../openpix_catalog');
const {readBounded}=require('./vercel');
const {stageVideo}=require('../staged_video');
const fingerprint=key=>createHash('sha256').update(key).digest('hex');
const safeId=id=>{if(!/^[a-zA-Z0-9_-]{1,191}$/.test(String(id)))throw Error('Invalid task ID');return id;};
class OpenPixClient{
  constructor(settings,{fetchImpl=fetch}={}){this.settings=settings;this.fetch=fetchImpl;this.keys={[VIDEO_GROUP]:settings.openpixVideoKey,[SEEDANCE_GROUP]:settings.openpixSeedanceKey};}
  async request(path,key,body){
    const response=await this.fetch(BASE_URL+path,{redirect:'error',signal:AbortSignal.timeout(60000),method:body?'POST':'GET',headers:{...(key?{authorization:'Bearer '+key}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    if(!response.ok){await response.body?.cancel?.();throw Object.assign(Error('Video service returned HTTP '+response.status),{providerStatus:response.status});}
    return response;
  }
  async json(path,key,body){return JSON.parse((await readBounded(await this.request(path,key,body),8*1024*1024)).toString('utf8'));}
  async models(){
    const pricing=await this.json('/api/pricing'),accounts={};
    await Promise.all(Object.entries(this.keys).filter(([,key])=>key).map(async([group,key])=>{
      const result=await this.json('/v1/models',key);
      if(!Array.isArray(result.data))throw Error('Invalid account model catalog');
      accounts[group]={ids:new Set(result.data.map(m=>m.id)),fingerprint:fingerprint(key)};
    }));
    return mediaModels(pricing,accounts,this.settings.openpixUsdPerCredit);
  }
  key(model){const key=this.keys[model.group];return key&&fingerprint(key)===model.credential?key:null;}
  async submit(requestId,model,options,refs,key){
    validateMode(model,options.duration,refs.length);
    const media=refs.map((r,i)=>({role:mediaRole(model,options.duration,i,refs.length),url:r.url}));
    return this.json('/v2/videos/requests/'+safeId(requestId),key,{model:model.providerModelId,prompt:options.prompt,duration:options.duration,resolution:options.resolution,aspect_ratio:options.aspectRatio,...(media.length?{media}:{})});
  }
  receipt(id,key){return this.json('/v2/videos/requests/'+safeId(id),key);}
  status(id,key){return this.json('/v2/videos/'+safeId(id),key);}
  async download(id,key){const response=await this.request('/v2/videos/'+safeId(id)+'/content',key);return stageVideo(response.body,{contentLength:response.headers.get('content-length'),maxBytes:256*1024*1024});}
}
module.exports={OpenPixClient,fingerprint};
