'use strict';

const {openPublicVideo}=require('../remote_image');
const {modelRows}=require('../eveapis_models');

const ORIGIN='https://api.eveapis.com';
const taskId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,191}$/.test(value)?value:null;

class EveApisClient {
  constructor({apiKey,fetchImpl=fetch,openVideo=openPublicVideo}) {
    if(typeof apiKey!=='string'||!apiKey||/\s/.test(apiKey))
      throw new Error('Save a valid EveAPIs API key first.');
    this.apiKey=apiKey;
    this.fetch=fetchImpl;
    this.openVideo=openVideo;
  }

  async request(path,{body,authorized=true,download=false}={}) {
    const response=await this.fetch(ORIGIN+path,{
      method:body===undefined?'GET':'POST',
      redirect:download?'manual':'error',
      signal:AbortSignal.timeout(download||body!==undefined?120000:20000),
      headers:{...(authorized?{Authorization:'Bearer '+this.apiKey}:{}),
        ...(body!==undefined?{'Content-Type':'application/json'}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{}),
    });
    if(download&&[301,302,303,307,308].includes(response.status))return response;
    if(!response.ok) {
      await response.body?.cancel().catch(()=>{});
      const providerStatus=response.status;
      throw Object.assign(new Error('Video service HTTP '+providerStatus),{providerStatus});
    }
    return response;
  }

  async json(path,options) {
    const response=await this.request(path,options);
    const reader=response.body.getReader();
    const chunks=[];
    let size=0;
    try {
      for(;;) {
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.length;
        if(size>4*1024*1024)throw new Error('Video service JSON exceeds the response limit.');
        chunks.push(Buffer.from(value));
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } finally { await reader.cancel().catch(()=>{}); }
  }

  async catalog() {
    const [account,pricing]=await Promise.all([
      this.json('/v1/models'),
      this.json('/api/pricing',{authorized:false}),
    ]);
    return modelRows(account,pricing,this.apiKey);
  }

  submit(payload) { return this.json('/v1/videos',{body:payload}); }

  status(id) { return this.json('/v1/videos/'+this.taskPath(id)); }

  taskPath(id) {
    if(!taskId(id))throw new Error('Invalid video task identifier.');
    return id;
  }

  async content(id,maxBytes,directUrl) {
    const path='/v1/videos/'+this.taskPath(id)+'/content';
    let response;
    try { response=await this.request(path,{download:true}); }
    catch(error) {
      // Official-source lines can return a public output URL on completion.
      if(typeof directUrl!=='string'||!directUrl||error.providerStatus===410)throw error;
      return this.openVideo(directUrl,{timeoutMs:120000,maxBytes,accept:'video/*,application/octet-stream'});
    }
    if(response.status===200) {
      return {body:response.body,contentLength:response.headers.get('content-length')};
    }
    const location=response.headers.get('location');
    await response.body?.cancel().catch(()=>{});
    if(!location)throw new Error('The video content is not ready.');
    // The gateway may redirect to storage. Never forward its Bearer key.
    const url=new URL(location,ORIGIN+path);
    return this.openVideo(url.href,{timeoutMs:120000,maxBytes,accept:'video/*,application/octet-stream'});
  }
}

module.exports={EveApisClient,taskId};
