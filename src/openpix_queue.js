'use strict';
const {VercelQueue,savedOptions}=require('./vercel_queue');
const {OpenPixClient,promptLengthError,remoteTask,PROMPT_LENGTH_MESSAGE}=require('./provider/openpix');
const {syncProviderModels}=require('./provider_models');
const {quoteGateway}=require('./vercel_models');
const {getPool}=require('./db');
const {createHash}=require('node:crypto');
class OpenPixQueue extends VercelQueue{
  constructor(opts={}){super({...opts,provider:'openpix'});}
  apiKey(s){return s.openpixVideoKey||s.openpixSeedanceKey?createHash('sha256').update(JSON.stringify([s.openpixVideoKey,s.openpixSeedanceKey,s.openpixUsdPerCredit])).digest('hex'):'';}
  sourceEnabled(s){return !!(s.openpixEnabled&&s.openpixUsdPerCredit>0);}
  // A single stalled receipt must not block every other customer. This is a
  // conservative local limit, not a claim about upstream concurrency.
  maxInflight(){return 2;}
  timeoutFor(){return Infinity;}
  async runOnce(db=getPool(),settings=null){
    const s=settings||await this.getSettings(),signature=this.apiKey(s);
    if(signature!==this.fingerprint){this.fingerprint=signature;this.client=signature?new OpenPixClient(s):null;this.refreshAfter=0;}
    if(this.client&&this.sourceEnabled(s)&&!this.refreshTask&&Date.now()>=(this.refreshAfter||0)){
      const client=this.client;this.refreshAfter=Date.now()+600000;
      this.refreshTask=client.models().then(rows=>{if(signature===this.fingerprint)return syncProviderModels('openpix',rows);}).catch(()=>{}).finally(()=>this.refreshTask=null);
    }
    await db.execute("UPDATE generations SET status='submitted',updated_at=UTC_TIMESTAMP() WHERE provider='openpix' AND status='submitting' AND provider_operation IS NOT NULL AND refunded_at IS NULL AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE)");
    return super.runOnce(db,s);
  }
  async submit(db,job,client){
    const options=savedOptions(job),saved=await this.getModel('openpix',job.model,'video');
    if(!saved?.ready||!client.key(saved.openpix)||saved.openpix.credential!==options.model.openpix.credential)throw Error('Model access changed. Try again.');
    const row=(await client.models()).find(m=>m.providerModelId===saved.providerModelId);
    if(!row?.options.adapterSupported)throw Error('Model is no longer available.');
    const model={...row.options,provider:'openpix',providerModelId:row.providerModelId,mediaType:'video'};
    if(quoteGateway(model,options).sourceUsd>Number(job.provider_cost)+1e-6)throw Error('Price changed. Refresh and try again.');
    const key=client.key(model.openpix),refs=await this.references(db,job);
    require('./openpix_catalog').validateMode(model,options.duration,refs.length);
    const op={requestId:job.id,group:model.openpix.group,credential:model.openpix.credential};
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND refunded_at IS NULL",[JSON.stringify(op),job.id]);
    if(!result.affectedRows)return;
    // Once the durable receipt is recorded, no retry may submit a second job.
    let taskId=null;
    try{
      const receipt=await client.submit(job.id,model,options,refs,key);
      taskId=remoteTask(receipt)||null;
      if((receipt.state||receipt.data?.state)==='rejected'&&!remoteTask(receipt)&&promptLengthError(receipt))
        return this.refund(job.id,'failed',PROMPT_LENGTH_MESSAGE,null);
    }catch(error){
      if(error.promptLengthRejected)return this.refund(job.id,'failed',PROMPT_LENGTH_MESSAGE,null);
      // Receipt lookup is authoritative after ambiguous submission.
    }
    await db.execute("UPDATE generations SET status='submitted',provider_job_id=COALESCE(?,provider_job_id),started_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND refunded_at IS NULL",[taskId?String(taskId).slice(0,191):null,job.id]).catch(()=>{});
  }
  async pollJob(db,client,job){
    const op=JSON.parse(job.provider_operation||'{}'),key=client.key(op);
    if(!key)throw Error('Original provider key is unavailable.');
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
        return;
      }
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
