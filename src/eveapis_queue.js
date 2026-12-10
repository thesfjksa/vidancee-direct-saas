'use strict';

const {VercelQueue,savedOptions,videoSubmissionDiagnostic,VIDEO_SUBMISSION_REVIEW,VIDEO_SUBMISSION_REVIEW_MESSAGE}=require('./vercel_queue');
const {EveApisClient,taskId,videoReceipt}=require('./provider/eveapis');
const {MODELS,REFRESH_MS,freshEveModel,keyFingerprint,eveSourcePrice,evePayload,isEveFamily,eveFamilyContains}=require('./eveapis_models');
const {refreshEveModels}=require('./eveapis_setup');
const {getPool}=require('./db');
const {stageVideo}=require('./staged_video');
const {typedProviderMediaUrl}=require('./provider/assets');

const MAX_OUTPUT=256*1024*1024;
const REJECTED_STATUSES=new Set([400,401,403,404,413,415,422,429]);

class EveApisQueue extends VercelQueue {
  constructor(opts={}) {
    super({...opts,provider:'eveapis',clientFactory:opts.clientFactory||(args=>new EveApisClient(args))});
    this.refresh=opts.refresh||refreshEveModels;
    this.stage=opts.stage||stageVideo;
    this.refreshAfter=0;
    this.lastPoll=0;
    this.nextPaymentRecovery=0;
  }

  apiKey(settings) { return settings.eveapisApiKey||''; }
  sourceEnabled(settings) { return settings.eveapisEnabled===true; }
  timeoutFor() { return Infinity; }
  pollBatchSize() { return 2; }
  pollableSql() { return "AND NULLIF(provider_job_id,'') IS NOT NULL"; }
  isPollableStatus(status) { return status===VIDEO_SUBMISSION_REVIEW||super.isPollableStatus(status); }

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
    await this.refundRetiredQueuedJobs(db);
    return super.runOnce(db,current);
  }

  async refundRetiredQueuedJobs(db) {
    // Only unsent queued jobs on explicitly retired concrete routes. Never
    // touch an existing provider receipt or a possible paid dispatch.
    const allowed=MODELS.map(model=>model.publicId);
    const [rows]=await db.execute(`SELECT id FROM generations WHERE provider='eveapis'
      AND status='queued' AND refunded_at IS NULL AND provider_operation IS NULL
      AND NULLIF(provider_job_id,'') IS NULL
      AND (CASE WHEN LEFT(model,13)='final_family_' THEN JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(generation_options),generation_options,'{}'),'$.model.publicModelId')) ELSE model END)
        NOT IN (${allowed.map(()=>'?').join(',')}) LIMIT 20`,allowed);
    for(const {id} of rows)await this.refund(id,'failed','This EveAPIs route was retired. Credits were refunded.',0,
      {when:row=>row.status==='queued'&&!row.refunded_at&&!row.provider_operation&&!row.provider_job_id});
  }

  async recoverInterrupted(db) {
    await this.recoverVideoSubmissions(db,VIDEO_SUBMISSION_REVIEW_MESSAGE,{staleMinutes:5,review:true});
    await this.recoverVideoRejections(db);
    if(Date.now()<this.nextPaymentRecovery)return;
    this.nextPaymentRecovery=Date.now()+60000;
    await this.reviewMissingVideoReceipts(db);
    // Older workers mislabeled upstream payment rejection as an ambiguous
    // submission. Repair only rows with the matching recorded response.
    const [rejected]=await db.execute(`SELECT g.id FROM generations g WHERE g.provider='eveapis'
      AND g.media_type='video' AND g.status IN ('submitted','processing','submission_review')
      AND NULLIF(g.provider_job_id,'') IS NULL AND g.refunded_at IS NULL AND g.provider_operation IS NOT NULL
      AND EXISTS (SELECT 1 FROM activity_log a WHERE a.generation_id=g.id AND a.provider='eveapis'
        AND a.category='provider' AND a.event='submission.unconfirmed'
        AND JSON_UNQUOTE(JSON_EXTRACT(IF(JSON_VALID(a.details),a.details,'{}'),'$.httpStatus'))='402'
        AND JSON_EXTRACT(IF(JSON_VALID(a.details),a.details,'{}'),'$.stage') IS NULL)
      LIMIT 20`);
    for(const job of rejected)await this.exclusive(db,job,async fresh=>{
      if(!fresh.provider_job_id&&fresh.provider_operation)await this.refundRejectedPayment(fresh,402);
    });
  }

  async pollVideos(db,client) {
    if(Date.now()-this.lastPoll<15000)return;
    this.lastPoll=Date.now();
    return super.pollVideos(db,client);
  }

  async references(db,job) {
    const refs=await super.references(db,job);
    return refs.map(ref=>({...ref,url:typedProviderMediaUrl(ref.url,ref.mimeType)}));
  }

  async submit(db,job,client) {
    const options=savedOptions(job);
    const routeId=isEveFamily(job.model)?options.model?.publicModelId:job.model;
    if(isEveFamily(job.model)&&!eveFamilyContains(job.model,routeId))
      throw new Error('The saved model route is unavailable.');
    const model=await this.getModel('eveapis',routeId,'video');
    const settings=await this.getSettings();
    if(!settings.eveapisEnabled||
      settings.eveapisApiKey!==client.apiKey||!freshEveModel(model,client.apiKey)||
      model.providerModelId!==options.model?.providerModelId||model.eveapis.credential!==options.model?.eveapis?.credential)
      throw new Error('This model is unavailable. Please refresh and try again.');
    if(eveSourcePrice(model,options,options.referenceSeconds)!==Number(job.provider_cost))
      throw new Error('The model price changed. Please refresh and try again.');

    const payload=evePayload(model,options,await this.references(db,job));
    // Keep the dispatch marker and credential identity before the one paid
    // POST. The original task can be polled using only its receipt and key.
    const operation={model:model.providerModelId,credential:keyFingerprint(client.apiKey),idempotencyKey:job.id};
    const [reserved]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(operation),job.id]);
    if(!reserved.affectedRows)return;

    let id=null,submissionError=null,rejection=null;
    const dispatchStarted=Date.now();
    try { id=videoReceipt(await client.submit(payload,job.id)); }
    catch(error) {
      id=taskId(error.remoteTaskId);
      if(!id&&(error.paymentRejected??error.providerStatus===402)) {
        rejection={kind:'payment',httpStatus:error.providerStatus,details:{
          providerCode:error.providerCode||null,requestId:error.providerRequestId||null,model:model.providerModelId,
        }};
      } else if(!id&&!error.ambiguousReceipt&&REJECTED_STATUSES.has(error.providerStatus)) {
        const details={
          ...videoSubmissionDiagnostic(error),
          providerCode:error.providerCode||null,requestId:error.providerRequestId||null,
          reason:error.rejectionReason||null,model:model.providerModelId,
          duration:options.duration,resolution:options.resolution,aspectRatio:options.aspectRatio,
        };
        rejection={kind:'request',httpStatus:error.providerStatus,details};
        // Keep only structured, non-secret diagnostics. Never log raw prompts,
        // media URLs, tokens, or provider response bodies.
        this.log(job,'submission.request_rejected','EveAPIs rejected the original video request.',details,'warn');
      }
      submissionError=error;
    }

    if(!id&&!rejection)this.log(job,'submission.unconfirmed',VIDEO_SUBMISSION_REVIEW_MESSAGE,{
      ...videoSubmissionDiagnostic(submissionError),requestId:submissionError?.providerRequestId||null,providerCode:submissionError?.providerCode||null,elapsedMs:Date.now()-dispatchStarted,
      model:model.providerModelId,idempotencyKey:job.id,
    },'warn');
    await this.saveVideoReceipt(db,job,id,VIDEO_SUBMISSION_REVIEW_MESSAGE,{review:true,operation,rejection});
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
    if(videoReceipt(result)!==id)throw new Error('The status response did not match the original video.');
    const task=result?.data?.status?result.data:result;
    if(['failed','cancelled','canceled'].includes(task.status))
      return this.refund(job.id,'failed','Video generation failed. Credits were refunded.',0);
    if(['queued','in_progress','unknown'].includes(task.status))return this.markProcessing(db,job);
    if(task.status!=='completed')throw new Error('The video status was temporarily unavailable.');

    let response;
    try { response=await client.content(id,MAX_OUTPUT,task.video_url||task.url); }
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
