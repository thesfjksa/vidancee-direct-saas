'use strict';
const {VercelQueue,savedOptions}=require('./vercel_queue');
const {OmniBiuClient,keyFingerprint}=require('./provider/omnibiu');
const {modelFor,buildPayload}=require('./omnibiu_catalog');
const {mediaModel,liveModels,fresh,points,checkRefs}=require('./omnibiu_live');
const {syncProviderModels}=require('./provider_models');
const {quoteGateway}=require('./vercel_models');
const {stageVideo}=require('./staged_video');
const {getPool}=require('./db');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const taskId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,191}$/.test(v)?v:null;
class OmniBiuQueue extends VercelQueue{
 constructor(opts={}){super({...opts,provider:'omnibiu',clientFactory:opts.clientFactory||((o)=>new OmniBiuClient(o))});this.sync=opts.sync||((rows)=>syncProviderModels('omnibiu',rows));this.stage=opts.stage||stageVideo;this.sleep=opts.sleep||sleep;this.refreshAfter=0;this.lastPoll=0;}
 apiKey(s){return s.omnibiuApiKey||'';}
 sourceEnabled(s){return s.omnibiuEnabled===true;}
 maxInflight(s){return s.omnibiuMaxInflight||2;}
 timeoutFor(){return Infinity;}
 pollBatchSize(){return 2;}
 async runOnce(db=getPool(),settings=null){
  const s=settings||await this.getSettings(),key=this.apiKey(s);
  if(key!==this.catalogKey){this.catalogKey=key;this.refreshAfter=0;}
  if(key&&this.sourceEnabled(s)&&!this.refreshing&&Date.now()>=this.refreshAfter){
   this.refreshAfter=Date.now()+600000;
   this.refreshing=Promise.resolve().then(async()=>{const rows=await liveModels(this.clientFactory({apiKey:key}));if(this.catalogKey===key)await this.sync(rows);}).catch(e=>this.log(null,'catalog.failed','Video catalog refresh failed.',null,'warn')).finally(()=>{this.refreshing=null;});
  }
  // A durable operation is never eligible for the generic interrupted-job refund.
  await db.execute("UPDATE generations SET status='submitted',updated_at=UTC_TIMESTAMP() WHERE provider='omnibiu' AND status='submitting' AND provider_operation IS NOT NULL AND refunded_at IS NULL AND updated_at<DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE)");
  return super.runOnce(db,s);
 }
 async pollVideos(db,client){if(Date.now()-this.lastPoll<15000)return;this.lastPoll=Date.now();return super.pollVideos(db,client);}
 async material(client,id,ref,key){
  const imported=await client.importReference(id,ref,key);
  const mid=taskId(imported?.material_id);if(!mid)throw Error('Reference import did not return an ID.');
  // Query the SAME material until ready. Never upload it again in a poll.
  let state=imported.status;
  for(let i=0;i<16&&state!=='ready';i++){
   if(state==='failed'||state==='rejected')throw Error('Reference import failed.');
   if(i)await this.sleep(5000);
   const data=await client.material(id,mid);state=data?.status;
  }
  if(state!=='ready')throw Error('Reference was not ready. No generation submitted.');
  return {...ref,id:mid,status:'ready'};
 }
 async submit(db,job,client){
  const options=savedOptions(job),saved=await this.getModel('omnibiu',job.model,'video');
  if(!fresh(saved,client.apiKey))throw Error('This model is unavailable. Please try again.');
  const spec=modelFor(job.model),row=mediaModel(spec,await client.capabilities(spec.id),client.apiKey);
  const live={...row.options,provider:'omnibiu',providerModelId:spec.id,mediaType:'video'};
  const quote=quoteGateway(live,options);
  if(Math.abs(quote.sourceUsd*require('./billing').CNY_PER_USD-Number(job.provider_cost))>1e-6)throw Error('Model price changed. Refresh and try again.');
  const refs=(await this.references(db,job)).map(r=>({...r,kind:String(r.mimeType||'').split('/')[0]}));
  checkRefs(live,refs);
  const materials=[];
  for(let i=0;i<refs.length;i++)materials.push(await this.material(client,spec.id,refs[i],'cmm-'+job.id+'-ref-'+i));
  const payload=buildPayload(spec.id,{...options,...quote},materials);
  payload.max_points=points(live,quote);
  if(!live.omnibiu.modes.includes(payload.mode))throw Error('Unsupported generation mode.');
  const op={model:spec.id,key:'cmm-'+job.id,credential:keyFingerprint(client.apiKey),payload};
  const [write]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(op),job.id]);
  if(!write.affectedRows)return;
  // From this point a failed response is not proof the provider rejected the
  // request. Persist original key/body and hold for reconciliation, never replay.
  let remote=null;
  try{
   const result=await client.submit(spec.id,payload,op.key);
   remote=taskId(result?.id);
  }catch(e){
   if(e.providerStatus===422){
    try{await this.refund(job.id,'failed','The generation service rejected the request. Credits were refunded.',0);return;}catch{}
   }
   this.log(job,'submission.unconfirmed','Original submission requires reconciliation.',{httpStatus:e.providerStatus||null},'warn');
  }
  try{
   await db.execute("UPDATE generations SET status='submitted',provider_job_id=?,started_at=COALESCE(started_at,UTC_TIMESTAMP()),updated_at=UTC_TIMESTAMP(),error_message=? WHERE id=? AND status='submitting' AND refunded_at IS NULL",[remote,remote?null:'Waiting for confirmation of the original video submission.',job.id]);
  }catch(e){this.log(job,'submission.receipt_save_failed','Original receipt could not be saved.',{taskId:remote},'error');}
 }
 // A successful status read must remove an earlier transient poll warning.
 async markProcessing(db,job){
  await db.execute("UPDATE generations SET status='processing',updated_at=UTC_TIMESTAMP(),error_message=NULL WHERE id=? AND status IN ('submitted','processing') AND refunded_at IS NULL",[job.id]);
 }
 async pollJob(db,client,job){
  let stage='original_operation';
  try{
   const op=typeof job.provider_operation==='string'?JSON.parse(job.provider_operation):job.provider_operation;
   if(!op||op.credential!==keyFingerprint(client.apiKey)||op.model!==modelFor(job.model).id)throw Error('Original video credential or operation unavailable.');
   const id=taskId(job.provider_job_id);
   if(!id)throw Error('Original submission requires manual reconciliation. No additional request sent.');
   stage='task_status';
   const result=await client.task(op.model,id);
   if(result?.id!==id)throw Error('Unexpected task response: missing or mismatched original ID.');
   const status=typeof result.status==='string'&&/^[a-zA-Z0-9_-]{1,50}$/.test(result.status)?result.status:'unknown';
   if(!this.lastTaskStates)this.lastTaskStates=new Map();
   if(this.lastTaskStates.get(job.id)!==status){
    if(this.lastTaskStates.size>=500)this.lastTaskStates.clear();
    this.lastTaskStates.set(job.id,status);
    this.log(job,'job.provider_state','Original video task status: '+status,{taskId:id,status});
   }
   if(status==='failed'){
    stage='confirmed_failure_refund';
    const code=typeof result.error_code==='string'&&/^[a-zA-Z0-9_.-]{1,100}$/.test(result.error_code)?result.error_code:null;
    this.log(job,'job.provider_failed','Provider confirmed generation failure.',{taskId:id,errorCode:code},'warn');
    const refunded=await this.refund(job.id,'failed','Video generation failed. Credits were refunded.',0);
    this.lastTaskStates.delete(job.id);return refunded;
   }
   if(status==='succeeded'){
    stage='result_download';
    const response=await client.result(op.model,id);
    stage='result_validation';
    const output=await this.stage(response.body,{contentLength:response.headers.get('content-length'),maxBytes:256*1024*1024});
    try{
     stage='result_storage';
     const completed=await this.complete(db,job,output);
     this.lastTaskStates.delete(job.id);return completed;
    }finally{await output.cleanup();}
   }
   if(['queued','processing','running','pending'].includes(status)){stage='local_status_update';return await this.markProcessing(db,job);}
   throw Object.assign(Error('Unrecognized original video task status: '+status),{detail:status});
  }catch(error){
   // Parent queue retries reads, not paid submissions. Include the precise
   // failed stage and HTTP/network code in Admin Activity.
   error.recoveryStage=stage;
   throw error;
  }
 }

}
module.exports={OmniBiuQueue};
