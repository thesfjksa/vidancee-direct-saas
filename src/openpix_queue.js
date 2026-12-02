'use strict';
const {VercelQueue,savedOptions}=require('./vercel_queue');
const {OpenPixClient,promptLengthError,remoteTask,PROMPT_LENGTH_MESSAGE}=require('./provider/openpix');
const {syncProviderModels}=require('./provider_models');
const {quoteGateway}=require('./vercel_models');
const {getPool}=require('./db');
const {createHash}=require('node:crypto');
class OpenPixQueue extends VercelQueue{
  constructor(opts={}){
    super({...opts,provider:'openpix'});
    const configured=Number(opts.maxConcurrency??process.env.OPENPIX_MAX_INFLIGHT??100);
    this.concurrencyCeiling=Number.isSafeInteger(configured)&&configured>0?configured:100;
    this.concurrency=Math.min(10,this.concurrencyCeiling);
    this.cooldownUntil=0;this.nextIncreaseAt=0;this.catalogRead=null;
  }
  apiKey(s){return s.openpixVideoKey||s.openpixSeedanceKey?createHash('sha256').update(JSON.stringify([s.openpixVideoKey,s.openpixSeedanceKey,s.openpixUsdPerCredit])).digest('hex'):'';}
  sourceEnabled(s){return !!(s.openpixEnabled&&s.openpixUsdPerCredit>0);}
  // Grow with accepted traffic; back off on real provider throttling. The
  // ceiling is an operator setting, not a published upstream limit.
  maxInflight(){return Date.now()<this.cooldownUntil?0:this.concurrency;}
  pollBatchSize(){return Date.now()<this.cooldownUntil?0:Math.max(0,3-this.tasks.size);}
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
    await db.execute("UPDATE generations SET status='submitted',updated_at=UTC_TIMESTAMP() WHERE provider='openpix' AND provider_operation IS NOT NULL AND refunded_at IS NULL AND (status='queued' OR (status='submitting' AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE)))");
    return super.runOnce(db,s);
  }
  async deferUnsent(db,job){
    await db.execute("UPDATE generations SET status='queued',updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[job.id]);
  }
  async submit(db,job,client){
    const options=savedOptions(job),saved=await this.getModel('openpix',job.model,'video');
    if(!saved?.ready||!client.key(saved.openpix)||saved.openpix.credential!==options.model.openpix.credential)throw Error('Model access changed. Try again.');
    let rows;
    try{rows=await this.models(client);}catch(error){if(error.providerStatus===429)return this.deferUnsent(db,job);throw error;}
    const row=rows.find(m=>m.providerModelId===saved.providerModelId);
    if(!row?.options.adapterSupported)throw Error('Model is no longer available.');
    const model={...row.options,provider:'openpix',providerModelId:row.providerModelId,mediaType:'video'};
    if(quoteGateway(model,options).sourceUsd>Number(job.provider_cost)+1e-6)throw Error('Price changed. Refresh and try again.');
    const key=client.key(model.openpix),refs=await this.references(db,job);
    require('./openpix_catalog').validateMode(model,options.duration,refs.length);
    if(Date.now()<this.cooldownUntil)return this.deferUnsent(db,job);
    const op={requestId:job.id,group:model.openpix.group,credential:model.openpix.credential};
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(op),job.id]);
    if(!result.affectedRows)return;
    // Once the durable receipt is recorded, no retry may submit a second job.
    let taskId=null;
    try{
      const receipt=await client.submit(job.id,model,options,refs,key);
      taskId=remoteTask(receipt)||null;
      if(taskId)this.accepted();
      if((receipt.state||receipt.data?.state)==='rejected'&&!remoteTask(receipt)&&promptLengthError(receipt))
        return this.refund(job.id,'failed',PROMPT_LENGTH_MESSAGE,null);
    }catch(error){
      this.throttled(error);taskId=error.remoteTaskId||null;
      if(error.promptLengthRejected)return this.refund(job.id,'failed',PROMPT_LENGTH_MESSAGE,null);
      // Receipt lookup is authoritative after ambiguous submission.
    }
    await db.execute("UPDATE generations SET status='submitted',provider_job_id=COALESCE(?,provider_job_id),started_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND refunded_at IS NULL",[taskId?String(taskId).slice(0,191):null,job.id]).catch(()=>{});
  }
  async pollJob(db,client,job){
    const op=JSON.parse(job.provider_operation||'{}'),key=client.key(op);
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
        if(state==='rejected'&&promptLengthError(receipt))return this.refund(job.id,'failed',PROMPT_LENGTH_MESSAGE,null);
        // Unknown/rejected receipts must be reconciled against upstream history
        // and billing, not automatically refunded or resubmitted.
        if(['unknown','rejected'].includes(state))throw Error('Original video submission requires provider receipt reconciliation.');
        await db.execute("UPDATE generations SET updated_at=UTC_TIMESTAMP() WHERE id=? AND status IN ('submitted','processing') AND refunded_at IS NULL",[job.id]);
        return;
      }
      this.accepted();
      await db.execute("UPDATE generations SET provider_job_id=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status IN ('submitted','processing') AND refunded_at IS NULL",[String(id).slice(0,191),job.id]);
    }
    const task=await client.status(id,key),status=task.status||task.data?.status;
    if(status==='failed')return this.refund(job.id,'failed',promptLengthError(task)?PROMPT_LENGTH_MESSAGE:'Video generation failed. Credits were refunded.',null);
    if(status==='completed'){
      const video=await client.download(id,key);
      try{return await this.complete(db,job,video);}finally{await video.cleanup();}
    }
    return this.markProcessing(db,job);
  }
}
module.exports={OpenPixQueue};
