'use strict';

const {openPublicVideo}=require('../remote_image');
const {readBounded}=require('./vercel');
const {backendPaymentFailure}=require('../provider_errors');
const {modelRows}=require('../eveapis_models');

const ORIGIN='https://api.eveapis.com';
// Wait for the original submission receipt through a slow upstream start.
const SUBMIT_TIMEOUT_MS=240000;
const taskId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,191}$/.test(value)?value:null;

function videoReceipt(result) {
  const ids=new Set([result?.id,result?.task_id,result?.data?.id,result?.data?.task_id].map(taskId).filter(Boolean));
  return ids.size===1?[...ids][0]:null;
}

// Convert provider error text to a small set of diagnostic categories. The
// original response may contain signed URLs or user content; never retain it.
function requestRejectionReason(payload) {
  const fields=[payload,payload?.error,payload?.data,payload?.data?.error,payload?.error?.data];
  const text=fields.flatMap(value=>typeof value==='string'?[value]:
    value&&typeof value==='object'?[value.code,value.message,value.detail,value.reason,value.param]:[])
    .filter(value=>typeof value==='string').join(' ').slice(0,16000);
  if(/file extension|unsupported (?:upload )?media type|不支持的文件类型|文件扩展名/i.test(text))return 'reference_media_type';
  if(/(?:reference|entity|素材|实体)[^\n]{0,80}(?:not found|does not exist|out of range|不存在|越界)|(?:invalid|unknown|missing) (?:reference|entity)/i.test(text))return 'reference_missing';
  if(/(?:download|fetch|read)[^\n]{0,80}(?:failed|unreachable|timed out)|(?:failed|unable) to (?:download|fetch|read)|下载失败|无法下载/i.test(text))return 'reference_fetch_failed';
  if(/(?:prompt|提示词|提示语)[^\n]{0,80}(?:too long|length limit|exceeds|过长|超长|超过)/i.test(text))return 'prompt_length';
  if(/(?:content policy|content moderation|safety policy|sensitive content|内容审核|内容违规)/i.test(text))return 'content_policy';
  if(/(?:unsupported|invalid) (?:duration|seconds|resolution|aspect.ratio)|(?:时长|分辨率|宽高比)[^\n]{0,30}(?:不支持|无效)/i.test(text))return 'invalid_settings';
  return null;
}

class EveApisClient {
  constructor({apiKey,fetchImpl=fetch,openVideo=openPublicVideo}) {
    if(typeof apiKey!=='string'||!apiKey||/\s/.test(apiKey))
      throw new Error('Save a valid EveAPIs API key first.');
    this.apiKey=apiKey;
    this.fetch=fetchImpl;
    this.openVideo=openVideo;
  }

  async request(path,{body,authorized=true,download=false,idempotencyKey}={}) {
    const response=await this.fetch(ORIGIN+path,{
      method:body===undefined?'GET':'POST',
      redirect:download?'manual':'error',
      signal:AbortSignal.timeout(body!==undefined?SUBMIT_TIMEOUT_MS:download?120000:20000),
      headers:{...(authorized?{Authorization:'Bearer '+this.apiKey}:{}),
        ...(body!==undefined?{'Content-Type':'application/json'}:{}),
        ...(idempotencyKey?{'Idempotency-Key':idempotencyKey}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{}),
    });
    if(download&&[301,302,303,307,308].includes(response.status))return response;
    if(!response.ok) {
      const providerStatus=response.status;
      const providerRequestId=taskId(response.headers.get('x-oneapi-request-id')||response.headers.get('x-request-id')||response.headers.get('x-new-api-request-id'));
      let payload=null;
      if(idempotencyKey){
        try{payload=JSON.parse((await readBounded(response,64*1024)).toString('utf8'));}catch{}
      }else await response.body?.cancel().catch(()=>{});
      const errorTaskIds=new Set([
        payload?.task_id,payload?.data?.task_id,payload?.error?.data?.task_id,
        payload?.object==='video'?payload.id:null,payload?.data?.object==='video'?payload.data.id:null,
      ].map(taskId).filter(Boolean));
      const remoteTaskId=errorTaskIds.size===1?[...errorTaskIds][0]:null;
      const state=payload?.state||payload?.data?.state||payload?.status||payload?.data?.status;
      const ambiguousReceipt=errorTaskIds.size>1||['accepted','unconfirmed','dispatching','unknown','queued','in_progress'].includes(state);
      const providerCode=taskId(payload?.error?.code||payload?.code);
      const paymentRejected=Boolean(idempotencyKey&&!remoteTaskId&&!ambiguousReceipt&&[400,402,403,422].includes(providerStatus)&&
        backendPaymentFailure({providerStatus,providerResponse:payload}));
      throw Object.assign(new Error('Video service HTTP '+providerStatus),
        {providerStatus,providerRequestId,providerCode,remoteTaskId,paymentRejected,ambiguousReceipt,rejectionReason:requestRejectionReason(payload)});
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
    } catch(error){
      error.receiptStage='response_body';
      error.providerRequestId=taskId(response.headers.get('x-oneapi-request-id')||response.headers.get('x-request-id')||response.headers.get('x-new-api-request-id'));
      throw error;
    } finally { await reader.cancel().catch(()=>{}); }
  }

  async tokenQuota() {
    const result=await this.json('/api/usage/token/');
    if(result?.code!==true||result.data?.unit!=='points')throw new Error('The video service returned an unexpected quota response.');
    const data=result.data;
    const amount=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
    return {keyAvailable:amount(data.total_available),keyUsed:amount(data.total_used),unlimitedKey:data.unlimited_quota===true,
      accountAvailable:amount(data.user_quota?.total_available)};
  }

  async catalog({onDiagnostic}={}) {
    const [account,pricing]=await Promise.all([
      this.json('/v1/models'),
      this.json('/api/pricing',{authorized:false}),
    ]);
    return modelRows(account,pricing,this.apiKey,Date.now(),onDiagnostic);
  }

  submit(payload,idempotencyKey) {
    if(idempotencyKey&&(!taskId(idempotencyKey)||idempotencyKey.length>128))throw new Error('Invalid video request identifier.');
    return this.json('/v1/videos',{body:payload,idempotencyKey});
  }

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

module.exports={EveApisClient,taskId,videoReceipt};
