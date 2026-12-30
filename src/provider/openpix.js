'use strict';
const {createHash}=require('node:crypto');
const {BASE_URL,VIDEO_GROUP,SEEDANCE_GROUP,DISCOUNT_GROUP,MUSE_GROUP,isMuse,mediaModels,buildMedia}=require('../openpix_catalog');
const {readBounded}=require('./vercel');
const {stageVideo}=require('../staged_video');
const {redact}=require('../activity_log');
const {backendPaymentFailure}=require('../provider_errors');
const images=require('../openpix_images');
const fingerprint=key=>createHash('sha256').update(key).digest('hex');
const safeId=id=>{if(!/^[a-zA-Z0-9_-]{1,191}$/.test(String(id)))throw Error('Invalid task ID');return id;};
// Recognize explicit prompt-length errors only; never expose raw provider text or secrets.
const PROMPT_LENGTH_MESSAGE='Generation failed: the prompt exceeds the selected model’s supported character limit. Shorten the prompt and try again. Credits were refunded.';
function promptLengthError(payload){
  const fields=[payload,payload?.error,payload?.data,payload?.data?.error,payload?.error?.data];
  const parts=fields.flatMap(v=>typeof v==='string'?[v]:v&&typeof v==='object'?[v.code,v.message,v.detail,v.reason,v.error_message,v.fail_reason,v.failure_reason,v.param]:[]).filter(v=>typeof v==='string');
  const message=parts.join(' ').slice(0,16000);
  return /(?:prompt|提示词|提示語|提示语)[\s_:-]*(?:too[_\s-]*long|length[_\s-]*(?:exceeded|limit|error)|max[_\s-]*(?:length|chars|characters)|超过|超出|过长|過長)|(?:prompt|提示词|提示語|提示语)[^\n]{0,120}(?:too long|exceeds?[^\n]{0,45}(?:length|limit|characters|tokens)|(?:maximum|at most|no more than|less than|up to)[^\n]{0,40}(?:characters|tokens|chars)|(?:长度|字数)[^\n]{0,25}(?:超|限制)|(?:超过|超出)[^\n]{0,30}(?:长度|字数|字符))|(?:maximum|exceed|too long|length limit)[^\n]{0,100}(?:prompt|提示词)/i.test(message);
}
function remoteTask(payload){
  const candidates=[payload?.remote_id,payload?.data?.remote_id,payload?.task_id,payload?.data?.task_id,
    payload?.error?.data?.task_id,payload?.error?.data?.remote_id];
  return candidates.find(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,191}$/.test(id))||null;
}

// Persist only error fields. Prompts, reference URLs and response bodies stay out
// of diagnostics, including when an upstream echoes them inside an error.
function receiptDiagnostic(payload,httpStatus=null){
  const error=payload?.error||payload?.data?.error;
  const text=value=>typeof value==='string'?redact(value).replace(/https?:\/\/[^\s"'<>]+/gi,'[URL removed]').slice(0,1000):null;
  const safeCode=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(value)?value:null;
  const receiptStatus=safeCode(payload?.receipt_status||payload?.data?.receipt_status);
  const rawState=safeCode(payload?.state||payload?.data?.state);
  const code=payload?.error_code||payload?.data?.error_code||error?.code||payload?.code||payload?.data?.code;
  return {
    stage:'provider_response',httpStatus,
    receiptState:rawState||(receiptStatus==='not_submitted'?'rejected':receiptStatus),
    receiptStatus,
    errorCode:safeCode(code),
    reasonCode:safeCode(payload?.reason_code||payload?.data?.reason_code),
    billingStatus:safeCode(payload?.billing_status||payload?.data?.billing_status),
    nextAction:safeCode(payload?.next_action||payload?.data?.next_action),
    providerMessage:text(typeof error==='string'?error:error?.message||payload?.message||payload?.data?.message),
    providerRequestId:text(payload?.request_id||payload?.data?.request_id),
  };
}


// The December receipt contract separates the rejection reason from billing.
// A final rejection can also be unrelated to payment (e.g. invalid_spec).
// Check both envelopes so a conflicting task or pending charge wins.
function finalVideoRejection(payload,requestId){
  if(!requestId||remoteTask(payload))return false;
  const d=receiptDiagnostic(payload);
  if(d.receiptState!=='rejected'||!['refunded','not_charged'].includes(d.billingStatus))return false;
  return [payload,payload?.data].every(part=>!part||(
    (!part.request_id||part.request_id===requestId)&&
    !part.task_id&&!part.remote_id&&
    (!part.state||part.state==='rejected')&&
    (!part.receipt_status||['rejected','not_submitted'].includes(part.receipt_status))&&
    (!part.billing_status||['refunded','not_charged'].includes(part.billing_status))&&
    (!part.next_action||part.next_action==='new_request')
  ));
}

// A precharge failure is a payment problem, not proof that the account was
// never charged. Only a final, explicit not_charged/refunded receipt can
// settle such a job automatically. A task ID always wins over an error.
function paymentReceiptRejected(payload,httpStatus=null){
  if(remoteTask(payload))return false;
  const d=receiptDiagnostic(payload,httpStatus);
  if(['accepted','unconfirmed','dispatching','unknown','queued','in_progress'].includes(d.receiptState)||d.nextAction==='check_task')return false;
  if(d.receiptStatus&&['accepted','unconfirmed','dispatching','unknown','queued','in_progress'].includes(d.receiptStatus))return false;
  const precharge=/^(?:precharge_failed|insufficient_quota)$/i.test(d.reasonCode||'')||
    /^precharge_failed$/i.test(d.errorCode||'')||/预扣额度失败|precharge (?:quota )?failed/i.test(d.providerMessage||'');
  const oldPayment=backendPaymentFailure({providerStatus:httpStatus,providerResponse:payload,code:d.errorCode,providerMessage:d.providerMessage})||
    backendPaymentFailure({providerResponse:payload?.data,code:payload?.data?.code});
  const hasModernFields=Boolean(d.receiptStatus||d.reasonCode||d.billingStatus||d.nextAction);
  if(precharge||hasModernFields)
    return (precharge||oldPayment)&&['not_charged','refunded'].includes(d.billingStatus)&&
      (d.receiptState==='rejected'||d.receiptStatus==='not_submitted')&&d.nextAction!=='check_receipt';
  // Preserve previously supported, explicit legacy payment rejections.
  return oldPayment;
}

class OpenPixClient{
  constructor(settings,{fetchImpl=fetch}={}){this.settings=settings;this.fetch=fetchImpl;this.keys={...settings.openpixImageKeys,[VIDEO_GROUP]:settings.openpixVideoKey,[SEEDANCE_GROUP]:settings.openpixSeedanceKey,[DISCOUNT_GROUP]:settings.openpixDiscountKey,[MUSE_GROUP]:settings.openpixMuseKey};}
  async request(path,key,body){
    const response=await this.fetch(BASE_URL+path,{redirect:'error',signal:AbortSignal.timeout(60000),method:body?'POST':'GET',headers:{...(key?{authorization:'Bearer '+key}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    if(!response.ok){
      let payload;
      if([400,401,402,403,404,408,409,413,415,422,429,500,502,503,504].includes(response.status)){
        try{payload=JSON.parse((await readBounded(response,64*1024)).toString('utf8'));}catch{}
      }else await response.body?.cancel?.();
      const retryHeader=response.headers.get('retry-after'),seconds=Number(retryHeader);
      const retryAfterMs=retryHeader?(Number.isFinite(seconds)?Math.max(0,seconds*1000):Math.max(0,Date.parse(retryHeader)-Date.now())||0):0;
      const rawTask=remoteTask(payload),remoteTaskId=typeof rawTask==='string'&&/^[a-zA-Z0-9_-]{1,191}$/.test(rawTask)?rawTask:null;
      const diagnostic=receiptDiagnostic(payload,response.status);
      const requestId=path.match(/^\/v2\/videos\/requests\/([\w-]+)$/)?.[1];
      const requestRejected=[400,402,403,422].includes(response.status)&&finalVideoRejection(payload,requestId);
      const paymentRejected=Boolean(body&&!remoteTaskId&&[400,402,403,422].includes(response.status)&&paymentReceiptRejected(payload,response.status));
      const rejectedPrompt=[400,422].includes(response.status)&&!!payload&&!remoteTask(payload)&&!['accepted','unconfirmed','dispatching','unknown'].includes(payload.state||payload.data?.state)&&promptLengthError(payload);
      throw Object.assign(Error(rejectedPrompt?PROMPT_LENGTH_MESSAGE:'Video service returned HTTP '+response.status),{...diagnostic,providerStatus:response.status,code:diagnostic.errorCode,promptLengthRejected:rejectedPrompt,retryAfterMs,remoteTaskId,paymentRejected,requestRejected});
    }
    return response;
  }
  async json(path,key,body){return JSON.parse((await readBounded(await this.request(path,key,body),8*1024*1024)).toString('utf8'));}
  async universalModels(pricing,image){
    const key=this.settings.openpixUniversalKey;
    if(!key)return [];
    const result=await this.json(image?'/v1/images/models':'/v1/models',key);
    if(!Array.isArray(result.data))throw Error('Invalid universal model catalog');
    const account={ids:new Set(result.data.map(m=>m.id)),fingerprint:fingerprint(key)};
    const groups=image?Object.values(images.groups):[VIDEO_GROUP,SEEDANCE_GROUP,DISCOUNT_GROUP];
    const accounts=Object.fromEntries(groups.map(group=>[group,account]));
    const usd=this.settings.openpixUsdPerCredit;
    return image?images.catalog(pricing,accounts,usd,{auto:true}):mediaModels(pricing,accounts,usd);
  }
  async imageModels(group,credential){
    const key=credential?this.key({group,credential}):this.keys[group];
    if(key&&key===this.settings.openpixUniversalKey)return this.universalModels(await this.json('/api/pricing'),true);
    if(!key||!Object.values(images.groups).includes(group))return [];
    const [pricing,result]=await Promise.all([this.json('/api/pricing'),this.json('/v1/images/models',key)]);
    return images.catalog(pricing,{[group]:{ids:new Set(result.data.map(m=>m.id)),fingerprint:fingerprint(key)}},this.settings.openpixUsdPerCredit);
  }
  async models({videoOnly=false}={}){
    const pricing=await this.json('/api/pricing'),accounts={};
    await Promise.all(Object.entries(this.keys).filter(([group,key])=>key&&group!==MUSE_GROUP).map(async([group,key])=>{
      let result;
      const image=Object.values(images.groups).includes(group);
      if(videoOnly&&image)return;
      try{result=await this.json(image?'/v1/images/models':'/v1/models',key);}catch(error){if((this.settings.openpixUniversalKey||image||group===DISCOUNT_GROUP)&&[401,403].includes(error.providerStatus))return;throw error;}
      if(!Array.isArray(result.data))throw Error('Invalid account model catalog');
      accounts[group]={ids:new Set(result.data.map(m=>m.id)),fingerprint:fingerprint(key)};
    }));
    const usd=this.settings.openpixUsdPerCredit;
    const videos=mediaModels(pricing,accounts,usd),photos=images.catalog(pricing,accounts,usd);
    if(!this.settings.openpixUniversalKey)return [...videos,...photos];
    const [autoVideos,autoImages]=await Promise.all([
      this.universalModels(pricing,false),videoOnly?[]:this.universalModels(pricing,true)
    ]);
    const merged=new Map([...autoVideos,...autoImages].map(m=>[m.publicModelId,m]));
    for(const row of [...videos,...photos]){
      if(row.options.openpix.accessible||row.mediaType==='image'||!merged.has(row.publicModelId))merged.set(row.publicModelId,row);
    }
    return [...merged.values()];
  }
  key(model){
    return [this.keys[model.group],this.settings.openpixUniversalKey].find(key=>key&&fingerprint(key)===model.credential)||null;
  }
  async submit(requestId,model,options,refs,key){
    if(isMuse(model.providerModelId))throw Error('This model has been retired. Credits were refunded.');
    const media=buildMedia(model,options.duration,refs);
    return this.json('/v2/videos/requests/'+safeId(requestId),key,{model:model.providerModelId,prompt:options.prompt,duration:options.duration,resolution:options.resolution,aspect_ratio:options.aspectRatio,...(media.length?{media}:{})});
  }
  receipt(id,key){return this.json('/v2/videos/requests/'+safeId(id),key);}
  status(id,key){return this.json('/v2/videos/'+safeId(id),key);}
  async download(id,key){const response=await this.request('/v2/videos/'+safeId(id)+'/content',key);return stageVideo(response.body,{contentLength:response.headers.get('content-length'),maxBytes:256*1024*1024});}
}
module.exports={OpenPixClient,finalVideoRejection,fingerprint,promptLengthError,remoteTask,receiptDiagnostic,paymentReceiptRejected,PROMPT_LENGTH_MESSAGE};
