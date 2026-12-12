'use strict';
const {VercelQueue,savedOptions,videoSubmissionDiagnostic,VIDEO_SUBMISSION_REVIEW,VIDEO_SUBMISSION_REVIEW_MESSAGE}=require('./vercel_queue');
const {OpenPixClient,promptLengthError,remoteTask,receiptDiagnostic,PROMPT_LENGTH_MESSAGE}=require('./provider/openpix');
const {errorDetails}=require('./activity_log');
const {backendPaymentFailure}=require('./provider_errors');
const {syncProviderModels}=require('./provider_models');
const {quoteGateway}=require('./vercel_models');
const {getPool}=require('./db');
const {RETIRED_LINE_D,RETIRED_LINE_D_PUBLIC_ID,MINI_LINE_E,publicId}=require('./openpix_catalog');
const {createHash}=require('node:crypto');
const WAIT_RECEIPT='Checking whether the original video request was accepted.';
const paymentReceiptRejected=receipt=>backendPaymentFailure({providerResponse:receipt})||
  backendPaymentFailure({providerResponse:receipt.data,code:receipt.data?.code||receipt.code});
class OpenPixQueue extends VercelQueue{
  constructor(opts={}){
    super({...opts,provider:'openpix'});
    const configured=Number(opts.maxConcurrency??process.env.OPENPIX_MAX_INFLIGHT??100);
    this.concurrencyCeiling=Number.isSafeInteger(configured)&&configured>0?configured:100;
    this.concurrency=Math.min(10,this.concurrencyCeiling);
    this.cooldownUntil=0;this.nextIncreaseAt=0;this.catalogRead=null;
  }
  apiKey(s){return s.openpixVideoKey||s.openpixSeedanceKey||s.openpixDiscountKey?createHash('sha256').update(JSON.stringify([s.openpixVideoKey,s.openpixSeedanceKey,s.openpixDiscountKey,s.openpixUsdPerCredit])).digest('hex'):'';}
  sourceEnabled(s){return !!(s.openpixEnabled&&s.openpixUsdPerCredit>0);}
  // Grow with accepted traffic; back off on real provider throttling. The
  // ceiling is an operator setting, not a published upstream limit.
  maxInflight(){return Date.now()<this.cooldownUntil?0:this.concurrency;}
  pollBatchSize(){return Date.now()<this.cooldownUntil?0:Math.max(0,3-this.pollTasks.size);}
  throttled(error){
    if(error?.providerStatus!==429)return;
    const now=Date.now();
    if(now>=this.cooldownUntil)this.concurrency=Math.max(1,Math.floor(this.concurrency/2));
    this.cooldownUntil=Math.max(this.cooldownUntil,now+Math.max(30000,error.retryAfterMs||0));
    this.nextIncreaseAt=this.cooldownUntil+60000;
  }
  accepted(){
    const now=Date.now();
    if(now>=this.cooldownUntil&&now>=this.nextIncreaseAt){
      this.concurrency=Math.min(this.concurrencyCeiling,this.concurrency+1);this.nextIncreaseAt=now+60000;
    }
  }
  health(){return {...super.health(),concurrency:this.concurrency,concurrencyCeiling:this.concurrencyCeiling,cooldownUntil:this.cooldownUntil?new Date(this.cooldownUntil).toISOString():null};}
  models(client){
    if(this.catalogRead?.client===client)return this.catalogRead.promise;
    const promise=client.models().catch(error=>{this.throttled(error);throw error;}).finally(()=>{if(this.catalogRead?.promise===promise)this.catalogRead=null;});
    this.catalogRead={client,promise};return promise;
  }
  timeoutFor(){return Infinity;}
  async runOnce(db=getPool(),settings=null){
    const s=settings||await this.getSettings(),signature=this.apiKey(s);
    if(signature!==this.fingerprint){this.fingerprint=signature;this.client=signature?new OpenPixClient(s):null;this.refreshAfter=0;}
    if(this.client&&this.sourceEnabled(s)&&!this.refreshTask&&Date.now()>=(this.refreshAfter||0)){
      const client=this.client;this.refreshAfter=Date.now()+600000;
      this.refreshTask=this.models(client).then(rows=>{if(signature===this.fingerprint)return syncProviderModels('openpix',rows);}).catch(()=>{}).finally(()=>this.refreshTask=null);
    }
    await this.refundRetiredLineD(db);
    await this.refundRetiredLineD(db,publicId(MINI_LINE_E));
    return super.runOnce(db,s);
  }
  async refundRetiredLineD(db,retiredId=RETIRED_LINE_D_PUBLIC_ID){
    // Only cancel unsent jobs. Accepted or ambiguous provider operations must
    // stay with OpenPix, using the original receipt and original credential.
    const [rows]=await db.execute("SELECT id FROM generations WHERE provider='openpix' AND model=? AND status='queued' AND refunded_at IS NULL AND provider_operation IS NULL AND NULLIF(provider_job_id,'') IS NULL LIMIT 20",[retiredId]);
    for(const {id} of rows)await this.refund(id,'failed','This OpenPix route was retired. Credits were refunded.',0,
      {when:row=>row.provider==='openpix'&&row.model===retiredId&&row.status==='queued'&&!row.refunded_at&&!row.provider_operation&&!row.provider_job_id});
  }
  async recoverInterrupted(db){
    await this.recoverVideoSubmissions(db,WAIT_RECEIPT,{includeQueued:true});
    await this.recoverVideoRejections(db);
    if(Date.now()>=(this.nextReceiptReview||0)){
      this.nextReceiptReview=Date.now()+30000;
      await this.reviewMissingVideoReceipts(db);
    }
  }
  pollStatusesSql(){
    return "(" + super.pollStatusesSql() + " OR (status='submission_review' AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 1 MINUTE) AND "+
      "JSON_EXTRACT(IF(JSON_VALID(provider_operation),provider_operation,'{}'),'$.submissionRejection') IS NULL))";
  }
  isPollableStatus(status){return status===VIDEO_SUBMISSION_REVIEW||super.isPollableStatus(status);}
  pollFailureMessage(job,error){
    if(job.status===VIDEO_SUBMISSION_REVIEW)return VIDEO_SUBMISSION_REVIEW_MESSAGE;
    return !job.provider_job_id?WAIT_RECEIPT:super.pollFailureMessage(job,error);
  }
  async deferUnsent(db,job){
    await db.execute("UPDATE generations SET status='queued',updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[job.id]);
  }
  async submit(db,job,client){
    if([RETIRED_LINE_D_PUBLIC_ID,publicId(MINI_LINE_E)].includes(job.model))throw Error('This OpenPix route was retired.');
    const options=savedOptions(job),saved=await this.getModel('openpix',job.model,'video',{allowRetired:true});
    if([RETIRED_LINE_D,MINI_LINE_E].includes(saved?.providerModelId))throw Error('This OpenPix route was retired.');
    if(!saved?.ready||!client.key(saved.openpix)||saved.openpix.credential!==options.model.openpix.credential)throw Error('Model access changed. Try again.');
    let rows;
    try{rows=await this.models(client);}catch(error){if(error.providerStatus===429)return this.deferUnsent(db,job);throw error;}
    const row=rows.find(m=>m.providerModelId===saved.providerModelId);
    if(!row?.options.adapterSupported)throw Error('Model is no longer available.');
    const model={...row.options,provider:'openpix',providerModelId:row.providerModelId,mediaType:'video'};
    if(quoteGateway(model,options).sourceUsd>Number(job.provider_cost)+1e-6)throw Error('Price changed. Refresh and try again.');
    const key=client.key(model.openpix),refs=await this.references(db,job);
    // Validate before the durable paid receipt is written.
    require('./openpix_catalog').buildMedia(model,options.duration,refs);
    if(Date.now()<this.cooldownUntil)return this.deferUnsent(db,job);
    const op={requestId:job.id,group:model.openpix.group,credential:model.openpix.credential};
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(op),job.id]);
    if(!result.affectedRows)return;
    // Once the durable receipt is recorded, no retry may submit a second job.
    let taskId=null,submissionError=null,rejection=null,diagnostic=null,review=false;
    try{
      const receipt=await client.submit(job.id,model,options,refs,key);
      taskId=remoteTask(receipt)||null;
      if(!taskId){diagnostic=receiptDiagnostic(receipt);review=['rejected','unknown'].includes(diagnostic.receiptState);}
      if(taskId)this.accepted();
      else if((receipt.state||receipt.data?.state)==='rejected'){
        if(paymentReceiptRejected(receipt))rejection={kind:'payment',httpStatus:null};
        else if(promptLengthError(receipt))rejection={kind:'prompt'};
      }
    }catch(error){
      this.throttled(error);taskId=error.remoteTaskId||null;submissionError=error;
      if(!taskId&&error.paymentRejected){
        rejection={kind:'payment',httpStatus:error.providerStatus,details:{requestId:op.requestId}};
      }else if(!taskId&&error.promptLengthRejected){
        rejection={kind:'prompt'};
      }
      // Receipt lookup is authoritative after ambiguous submission.
    }
    if(submissionError){
      review=['rejected','unknown'].includes(submissionError.receiptState);
      diagnostic={...videoSubmissionDiagnostic(submissionError),
      receiptState:submissionError.receiptState||null,
      ...errorDetails(submissionError)};
    }
    if(diagnostic)op.submissionFailure=diagnostic;
    if(!taskId&&!rejection)this.log(job,'submission.receipt_pending',WAIT_RECEIPT,
      {requestId:op.requestId,...(diagnostic||videoSubmissionDiagnostic(submissionError))},'warn');
    await this.saveVideoReceipt(db,job,taskId,WAIT_RECEIPT,{operation:op,rejection,review,diagnostic});
  }
  async pollJob(db,client,job){
    const op=JSON.parse(job.provider_operation||'{}');
    if(op.submissionRejection)return;
    if(!job.provider_job_id&&!op.requestId)throw Error('The original provider request ID is unavailable.');
    const key=client.key(op);
    if(!key)throw Error('Original provider key is unavailable.');
    try{return await this.pollOriginal(db,client,job,op,key);}catch(error){this.throttled(error);throw error;}
  }
  async pollOriginal(db,client,job,op,key){
    let id=job.provider_job_id;
    if(!id){
      const receipt=await client.receipt(op.requestId,key);
      id=remoteTask(receipt);
      if(!id){
        const state=receipt.state||receipt.data?.state;
        if(state==='rejected'&&paymentReceiptRejected(receipt))
          return this.refundRejectedPayment(job,null);
        if(state==='rejected'&&promptLengthError(receipt))return this.settleVideoRejection(job,{kind:'prompt'});
        // Unknown/rejected receipts must be reconciled against upstream history
        // and billing, not automatically refunded or resubmitted.
        if(['unknown','rejected'].includes(state)){
          const diagnostic=receiptDiagnostic(receipt);
          const [write]=await db.execute("UPDATE generations SET status='submission_review',error_message=?,provider_operation=JSON_SET(provider_operation,'$.submissionFailure',JSON_EXTRACT(?,'$')),updated_at=UTC_TIMESTAMP() WHERE id=? AND status IN ('submitted','processing','submission_review') AND NULLIF(provider_job_id,'') IS NULL AND refunded_at IS NULL",
            [VIDEO_SUBMISSION_REVIEW_MESSAGE,JSON.stringify(diagnostic),job.id]);
          if(write.affectedRows)this.log(job,'submission.receipt_rejected','Original video receipt requires reconciliation.',diagnostic,'warn');
          return;
        }
        await db.execute("UPDATE generations SET updated_at=UTC_TIMESTAMP() WHERE id=? AND status IN ('submitted','processing','submission_review') AND refunded_at IS NULL",[job.id]);
        return;
      }
      this.accepted();
      const [write]=await db.execute("UPDATE generations SET provider_job_id=?,status='submitted',updated_at=UTC_TIMESTAMP(),error_message=NULL WHERE id=? AND status IN ('submitted','processing','submission_review') AND NULLIF(provider_job_id,'') IS NULL AND refunded_at IS NULL",[id,job.id]);
      if(!write.affectedRows)return;
    }
    let task;try{task=await client.status(id,key);}catch(error){error.recoveryStage=error.recoveryStage||'video.status';throw error;}
    const status=task.status||task.data?.status;
    if(status==='failed')return this.refund(job.id,'failed',promptLengthError(task)?PROMPT_LENGTH_MESSAGE:'Video generation failed. Credits were refunded.',null);
    if(status==='completed'){
      let video;try{video=await client.download(id,key);}catch(error){error.recoveryStage=error.recoveryStage||'video.download';throw error;}
      try{return await this.complete(db,job,video);}catch(error){error.recoveryStage=error.recoveryStage||'video.storage';throw error;}finally{await video.cleanup();}
    }
    return this.markProcessing(db,job);
  }
}

const recoveryError=(message,statusCode=409)=>Object.assign(new Error(message),{statusCode});
function openpixRecoveryEligible(job){
  if(!job||job.provider!=='openpix'||job.media_type!=='video'||!['submitted','processing',VIDEO_SUBMISSION_REVIEW].includes(job.status)||job.refunded_at)return false;
  try{
    const op=typeof job.provider_operation==='string'?JSON.parse(job.provider_operation):job.provider_operation;
    return !!(op&&!op.submissionRejection&&op.requestId===job.id&&/^[a-f0-9]{64}$/.test(op.credential||'')&&typeof op.group==='string');
  }catch{return false;}
}
const validTask=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,191}$/.test(id);
async function inspectOriginalOpenPix(job,client){
  const op=typeof job.provider_operation==='string'?JSON.parse(job.provider_operation):job.provider_operation;
  const key=client.key(op);
  if(!key)throw recoveryError('Original OpenPix credential is unavailable. Restore its access or contact provider support.');
  let taskId=job.provider_job_id||null,state=taskId?'linked':'unknown';
  if(!taskId){
    let receipt;
    try{receipt=await client.receipt(op.requestId,key);}catch(error){
      if(error.providerStatus===404)return {requestId:op.requestId,receiptState:'not_found',taskId:null,taskStatus:null};
      throw recoveryError('OpenPix receipt lookup unavailable. Do not refund or resubmit while its outcome is unknown.',503);
    }
    const rawState=receipt?.state||receipt?.data?.state;
    state=['accepted','unconfirmed','dispatching','unknown','rejected'].includes(rawState)?rawState:'unrecognized';
    taskId=remoteTask(receipt)||null;
  }
  if(!taskId)return {requestId:op.requestId,receiptState:state,taskId:null,taskStatus:null};
  if(!validTask(taskId))throw recoveryError('Invalid original task ID returned by provider.');
  let task;
  try{task=await client.status(taskId,key);}catch(error){
    throw recoveryError('Original task '+taskId+' could not be checked. Keep the original request and retry lookup.',503);
  }
  const raw=task?.status||task?.data?.status;
  return {requestId:op.requestId,receiptState:state,taskId,taskStatus:['queued','in_progress','completed','failed'].includes(raw)?raw:'unrecognized'};
}
// The same per-job lock is used by the worker. Never POST a paid generation
// from these admin actions. Unknown receipts require final account reconciliation.
async function manageOpenPixRecovery(db,id,action,input={},deps={}){
  if(!['check','recover','reconcile'].includes(action))throw recoveryError('Invalid recovery action.',400);
  if(action==='reconcile'&&(input.confirmedNoAcceptedTask!==true||input.confirmedNoCharge!==true||input.confirmedFinalSettlement!==true))
    throw recoveryError('Confirm final provider reconciliation, no accepted task and no outstanding charge.',400);
  const conn=await db.getConnection(),name='cmm_job_'+id;
  let locked=false;
  try{
    const [[lock]]=await conn.query('SELECT GET_LOCK(?,0) AS acquired',[name]);
    locked=Number(lock?.acquired)===1;
    if(!locked)throw recoveryError('Generation is busy. Try checking it again.');
    const [[job]]=await conn.query('SELECT * FROM generations WHERE id=?',[id]);
    if(!openpixRecoveryEligible(job))throw recoveryError('Only active OpenPix jobs with an original receipt can be managed.');
    const client=deps.client||new OpenPixClient(await (deps.getSettings||require('./settings').getProviderSettings)());
    const result=await inspectOriginalOpenPix(job,client);
    if(action==='check')return result;
    if(action==='recover'){
      if(!result.taskId)throw recoveryError('No verified original task ID. Check provider history or contact support with the receipt ID.');
      const [write]=await conn.execute("UPDATE generations SET provider_job_id=?,status='submitted',error_message=NULL,updated_at=UTC_TIMESTAMP() WHERE id=? AND provider='openpix' AND status IN ('submitted','processing','submission_review') AND (NULLIF(provider_job_id,'') IS NULL OR provider_job_id=?) AND refunded_at IS NULL",[result.taskId,id,result.taskId]);
      if(!write.affectedRows)throw recoveryError('Generation state changed. Refresh and check again.');
      return {...result,collectionQueued:true};
    }
    if(result.taskId||!['unknown','rejected','not_found'].includes(result.receiptState))
      throw recoveryError('Provider still has an accepted or unresolved task. Recover or finish reconciliation before refunding.');
    const refund=deps.refund||require('./generations').refundGeneration;
    if(!await refund(id,'submit_error','Admin confirmed no accepted provider task and no outstanding charge. Credits were refunded.',0,
      {when:row=>!row.provider_job_id&&openpixRecoveryEligible(row)}))
      throw recoveryError('Generation no longer exists.');
    return {...result,reconciled:true,creditsRefunded:Number(job.credits_cost)};
  }finally{
    if(locked)await conn.query('SELECT RELEASE_LOCK(?)',[name]).catch(()=>{});
    conn.release();
  }
}
module.exports={OpenPixQueue,openpixRecoveryEligible,inspectOriginalOpenPix,manageOpenPixRecovery};

