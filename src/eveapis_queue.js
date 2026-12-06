'use strict';

const {VercelQueue,savedOptions}=require('./vercel_queue');
const {EveApisClient,taskId}=require('./provider/eveapis');
const {REFRESH_MS,freshEveModel,keyFingerprint,eveSourcePrice,evePayload,isEveFamily,eveFamilyContains}=require('./eveapis_models');
const {refreshEveModels}=require('./eveapis_setup');
const {getPool}=require('./db');
const {stageVideo}=require('./staged_video');

const MAX_OUTPUT=256*1024*1024;
const HOLD='Waiting for confirmation of the original video submission.';
const REJECTED_STATUSES=new Set([400,401,403,404,413,415,422,429]);

class EveApisQueue extends VercelQueue {
  constructor(opts={}) {
    super({...opts,provider:'eveapis',clientFactory:opts.clientFactory||(args=>new EveApisClient(args))});
    this.refresh=opts.refresh||refreshEveModels;
    this.stage=opts.stage||stageVideo;
    this.refreshAfter=0;
    this.lastPoll=0;
  }

  apiKey(settings) { return settings.eveapisApiKey||''; }
  sourceEnabled(settings) { return settings.eveapisEnabled===true&&settings.providerModelVisibility?.eveapis!==false; }
  timeoutFor() { return Infinity; }
  pollBatchSize() { return 2; }
  pollableSql() { return 'AND provider_job_id IS NOT NULL'; }

  async runOnce(db=getPool(),settings=null) {
    const current=settings||await this.getSettings();
    if(current.eveapisEnabled&&current.eveapisApiKey&&
      (!this.refreshAfter||this.fingerprint!==current.eveapisApiKey||Date.now()>=this.refreshAfter)&&!this.refreshing) {
      const client=this.clientFactory({apiKey:current.eveapisApiKey});
      this.refreshAfter=Date.now()+REFRESH_MS;
      this.refreshing=Promise.resolve().then(()=>this.refresh(db,client))
        .catch(error=>this.log(null,'catalog.failed','Video catalog refresh failed.',{httpStatus:error.providerStatus||null},'warn'))
        .finally(()=>{this.refreshing=null;});
    }
    if(!current.eveapisApiKey&&!this.fingerprint)return;
    return super.runOnce(db,current);
  }

  async recoverInterrupted(db) {
    const [jobs]=await db.query(`SELECT id,provider_operation FROM generations WHERE provider='eveapis'
      AND status='submitting' AND refunded_at IS NULL
      AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE) LIMIT 20`);
    for(const job of jobs) {
      if(this.tasks.has(job.id))continue;
      if(job.provider_operation) {
        await db.execute("UPDATE generations SET status='submitted',updated_at=UTC_TIMESTAMP(),error_message=? WHERE id=? AND status='submitting' AND provider_operation IS NOT NULL AND refunded_at IS NULL",[HOLD,job.id]);
      } else {
        await this.refund(job.id,'submit_error','Generation was interrupted. Credits were refunded.',null,
          {when:row=>row.status==='submitting'&&!row.refunded_at&&!row.provider_operation});
      }
    }
  }

  async pollVideos(db,client) {
    if(Date.now()-this.lastPoll<15000)return;
    this.lastPoll=Date.now();
    return super.pollVideos(db,client);
  }

  async submit(db,job,client) {
    const options=savedOptions(job);
    const routeId=isEveFamily(job.model)?options.model?.publicModelId:job.model;
    if(isEveFamily(job.model)&&!eveFamilyContains(job.model,routeId))
      throw new Error('The saved model route is unavailable.');
    const model=await this.getModel('eveapis',routeId,'video');
    const settings=await this.getSettings();
    if(!settings.eveapisEnabled||settings.providerModelVisibility?.eveapis===false||
      settings.eveapisApiKey!==client.apiKey||!freshEveModel(model,client.apiKey)||
      model.providerModelId!==options.model?.providerModelId||model.eveapis.credential!==options.model?.eveapis?.credential)
      throw new Error('This model is unavailable. Please refresh and try again.');
    if(eveSourcePrice(model,options,options.referenceSeconds)!==Number(job.provider_cost))
      throw new Error('The model price changed. Please refresh and try again.');

    const payload=evePayload(model,options,await this.references(db,job));
    // Keep the dispatch marker and credential identity before the one paid
    // POST. The original task can be polled using only its receipt and key.
    const operation=JSON.stringify({model:model.providerModelId,credential:keyFingerprint(client.apiKey)});
    const [reserved]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[operation,job.id]);
    if(!reserved.affectedRows)return;

    let id=null;
    try { id=taskId((await client.submit(payload))?.id); }
    catch(error) {
      if(REJECTED_STATUSES.has(error.providerStatus)) {
        try {
          await this.refund(job.id,'failed','The video service rejected the request. Credits were refunded.',0);
          return;
        } catch(refundError) {
          this.log(job,'submission.refund_failed','The rejected request needs credit reconciliation.',null,'error');
        }
      }
      this.log(job,'submission.unconfirmed',HOLD,{httpStatus:error.providerStatus||null},'warn');
    }

    for(let attempt=0;attempt<2;attempt++){
      try {
        await db.execute("UPDATE generations SET status='submitted',provider_job_id=?,started_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP(),error_message=? WHERE id=? AND status='submitting' AND refunded_at IS NULL",[id,id?null:HOLD,job.id]);
        return;
      } catch(error) {
        if(attempt===1)this.log(job,'submission.receipt_save_failed','Original receipt could not be saved.',{taskId:id},'error');
      }
    }
  }

  async pollJob(db,client,job) {
    const id=taskId(job.provider_job_id);
    const op=typeof job.provider_operation==='string'?JSON.parse(job.provider_operation):job.provider_operation;
    if(!id||op?.credential!==keyFingerprint(client.apiKey))
      throw new Error('The original video receipt or credential is unavailable.');

    let result;
    try { result=await client.status(id); }
    catch(error) {
      if(error.providerStatus===410)
        return this.refund(job.id,'failed','The original video has expired. Credits were refunded.',null);
      throw error;
    }
    if(result?.id!==id)throw new Error('The status response did not match the original video.');
    if(['failed','cancelled','canceled'].includes(result.status))
      return this.refund(job.id,'failed','Video generation failed. Credits were refunded.',0);
    if(['queued','in_progress','unknown'].includes(result.status))return this.markProcessing(db,job);
    if(result.status!=='completed')throw new Error('The video status was temporarily unavailable.');

    let response;
    try { response=await client.content(id,MAX_OUTPUT,result.video_url); }
    catch(error) {
      if(error.providerStatus===410)
        return this.refund(job.id,'failed','The original video has expired. Credits were refunded.',null);
      throw error;
    }
    const output=await this.stage(response.body,{contentLength:response.contentLength,maxBytes:MAX_OUTPUT});
    try { return await this.complete(db,job,output); }
    finally { await output.cleanup(); }
  }
}

module.exports={EveApisQueue};
