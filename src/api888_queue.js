'use strict';
const {VercelQueue,savedOptions}=require('./vercel_queue.js');
const {Api888Client}=require('./provider/api888.js');
const {errorDetails}=require('./activity_log.js');
const {failureMessage,modelUnavailable}=require('./provider_errors.js');
const {markApi888ModelDown}=require('./api888_health.js');
const {isMiniWool}=require('./api888_mini_wool.js');
const referencePosition=ref=>Number(ref.url.match(/\/provider-media\/[0-9a-f-]{36}\/(\d+)/i)?.[1]);
class Api888Queue extends VercelQueue{
  constructor(options={}){super({...options,provider:'api888',clientFactory:options.clientFactory||((o)=>new Api888Client(o))});this.videoTimeoutMs=3*60*60*1000;this.readyTimeoutMs=24*60*60*1000;}
  // 888API charges for a video once it is finished. When only our download of
  // it fails (their file server timing out, 28 Oct 2026), keep retrying for a
  // day instead of refunding the customer at 3 hours and paying for nothing.
  timeoutFor(job){
    let op={};try{op=JSON.parse(job.provider_operation||'{}');}catch{}
    return op.outputReadyAt?this.readyTimeoutMs:this.videoTimeoutMs;
  }
  apiKey(s){return s.api888ApiKey||'';}
  sourceEnabled(s){return Boolean(s.api888Enabled);}
  maxInflight(s){return s.api888MaxInflight||6;}
  // Reference files kept in cloud storage are handed to 888API as 24-hour
  // presigned links: downloading large videos through the web host was too
  // slow, and 888API then rendered without the reference.
  async references(db,job,{client,model}={}){
    const refs=await super.references(db,job);
    if(job.media_type==='image'||!refs.length)return refs;
    const {blobRefKey,configuredStorage,hydrateBlobs}=require('./object_storage.js');
    const uploaded=new Set();
    if(isMiniWool(model?.providerModelId)){
      const counts={videoReferenceCount:0,audioReferenceCount:0};
      for(const ref of refs){
        const kind=ref.mimeType?.split('/')[0];
        if(kind!=='audio'&&kind!=='video')continue;
        try{
          const [[row]]=await db.execute('SELECT media_data FROM generation_media WHERE generation_id=? AND position_index=? LIMIT 1',[job.id,referencePosition(ref)]);
          if(!row)throw new Error('Saved reference media is missing.');
          await hydrateBlobs(row,'media_data');
          ref.url=await client.uploadReferenceMedia(row.media_data,ref.mimeType);
          uploaded.add(ref);
          counts[kind+'ReferenceCount']++;
        }catch(error){
          throw Object.assign(new Error('Could not stage the '+kind+' reference at 888API.'),{
            recoveryStage:'video.reference_upload',providerStatus:error.providerStatus,
          });
        }
      }
      if(uploaded.size)this.log(job,'api888.reference_uploaded','888API accepted the reference uploads',counts);
    }
    if(uploaded.size===refs.length)return refs;
    const [rows]=await db.execute('SELECT position_index,media_data FROM generation_media WHERE generation_id=? AND LENGTH(media_data)<512 ORDER BY position_index',[job.id]);
    const keys=new Map(rows.map(r=>[Number(r.position_index),blobRefKey(r.media_data)]).filter(([,k])=>k));
    if(!keys.size)return refs;
    const store=await configuredStorage({requireEnabled:false});
    if(!store)return refs;
    return refs.map(ref=>{
      if(uploaded.has(ref))return ref;
      const key=keys.get(referencePosition(ref));
      return key?{...ref,url:store.presign(key,{expires:86400,contentType:ref.mimeType})}:ref;
    });
  }
  // Customers never read 888API's own wording (e.g. "Request failed (HTTP
  // 400) 请改用其他模型"); Activity keeps it (job.submit_failed).
  submitFailureMessage(error,job){
    if(error.recoveryStage==='video.reference_upload')return 'A video or audio reference could not be uploaded. Credits were refunded.';
    return failureMessage(job.media_type==='image'?'image':'video',error.providerMessage||error.message);
  }
  // "Please use another model" and similar answers hide the model from
  // customers for a while, instead of letting the next customer fail too.
  async noteModelDown(job,providerModelId,reason){
    if(!providerModelId||!modelUnavailable(reason))return;
    await markApi888ModelDown(providerModelId).catch(()=>{});
    this.log(job,'api888.model_down','888API says this model is unavailable; hidden from customers for 30 minutes',
      {model:providerModelId,reason:String(reason).slice(0,300)},'warn');
  }
  async submit(db,job,client){
    const options=savedOptions(job),model=await this.getModel('api888',job.model,job.media_type);
    if(!model?.ready)throw new Error('888API model cannot currently accept generation.');
    try{return await this.send(db,job,client,model,options);}
    catch(error){await this.noteModelDown(job,model.providerModelId,error.providerMessage||error.message);throw error;}
  }
  async send(db,job,client,model,options){
    const refs=await this.references(db,job,{client,model});
    if(job.media_type==='image'){
      const result=await client.generateImage(model,options,refs);
      return this.complete(db,job,result);
    }
    // Log metadata, never customer prompts, signed reference links or credentials.
    this.log(job,'job.request_prepared','888API video parameters checked',{
      model:model.providerModelId,duration:options.duration,resolution:options.resolution,
      billedTimeField:model.api888?.secondsField==='seconds'?'seconds':'duration',
      imageReferenceCount:refs.filter(r=>r.mimeType?.startsWith('image/')).length,
      videoReferenceCount:refs.filter(r=>r.mimeType?.startsWith('video/')).length,
      audioReferenceCount:refs.filter(r=>r.mimeType?.startsWith('audio/')).length,
    });
    const id=await client.startVideo(model,options,refs);
    if(client.lastTrace)this.log(job,'api888.request','888API accepted the video request',client.lastTrace);
    await db.execute("UPDATE generations SET status='submitted',provider_operation=?,provider_job_id=?,started_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND refunded_at IS NULL",
      [JSON.stringify({requestId:id}),id.slice(0,191),job.id]);
  }
  // A successful status check removes any previous transient polling warning.
  // This does not clear real failures, completed jobs or refunded jobs.
  async markProcessing(db,job){
    await db.execute("UPDATE generations SET status='processing',error_message=NULL,updated_at=UTC_TIMESTAMP() WHERE id=? AND status IN ('submitted','processing') AND refunded_at IS NULL",[job.id]);
  }
  // Recent 888API videos saved incomplete (before downloads were checked) are
  // fetched again from 888API's finished task, a free GET, and replaced.
  async repairIncompleteVideos(db,{days=3,limit=30,log=this.log.bind(this)}={}){
    const settings=await this.getSettings();
    const apiKey=this.apiKey(settings);
    if(!apiKey)return 0;
    const {configuredStorage,keyFromMarker}=require('./object_storage.js');
    const {isCompleteMp4}=require('./mp4_trim.js');
    const store=await configuredStorage({requireEnabled:false});
    if(!store)return 0;
    const client=this.clientFactory({apiKey});
    const [rows]=await db.query("SELECT id,user_id,provider_operation,output_url FROM generations WHERE provider='api888' AND media_type='video' AND status='completed' AND output_url LIKE 'r2:%' AND completed_at>UTC_TIMESTAMP()-INTERVAL ? DAY ORDER BY completed_at DESC LIMIT ?",[days,limit]);
    let repaired=0;
    for(const row of rows){
      const key=keyFromMarker(row.output_url);
      try{
        const data=Buffer.from(await (await store.get(key)).arrayBuffer());
        if(isCompleteMp4(data))continue;
        let op={};try{op=JSON.parse(row.provider_operation||'{}');}catch{}
        if(!op.requestId)continue;
        const video=await client.videoContent(op.requestId,null);
        await store.put(key,video.data,'video/mp4');
        repaired++;
        log({id:row.id,user_id:row.user_id},'job.video_repaired','Replaced an incomplete saved video with the full file from 888API',{before:data.length,after:video.data.length});
      }catch(error){
        log({id:row.id,user_id:row.user_id},'job.video_repair_failed','Could not repair an incomplete saved video',errorDetails(error),'warn');
      }
    }
    return repaired;
  }
  async pollJob(db,client,job){
    let op={};
    try{op=JSON.parse(job.provider_operation||'{}');}catch{}
    if(!op||typeof op!=='object'||Array.isArray(op))op={};
    if(!op.requestId&&/^[A-Za-z0-9_-]{5,191}$/.test(String(job.provider_job_id||''))){
      // Older/interrupted rows can retain the original task ID without the
      // operation JSON. Reconstruct it from this job only; never submit again.
      op.requestId=String(job.provider_job_id);
      await db.execute("UPDATE generations SET provider_operation=? WHERE id=? AND status IN ('submitted','processing') AND refunded_at IS NULL",[JSON.stringify(op),job.id]);
    }
    if(!op.requestId)throw Object.assign(new Error('888API operation ID missing.'),{recoveryStage:'video.receipt'});
    let result;
    try{result=await client.videoStatus(op.requestId);}
    catch(error){error.recoveryStage=error.recoveryStage||'video.status';throw error;}
    if(result.status==='pending')return this.markProcessing(db,job);
    if(result.status==='failed'){
      // 888API's own reason goes to Activity; the customer gets it in plain
      // English (its Chinese safety messages are translated).
      const reason=result.error&&result.error!=='888API reported generation failure.'?String(result.error).trim().slice(0,300):'';
      this.log(job,'job.provider_failed','888API reported the video as failed'+(reason?': '+reason:''),
        {providerJobId:op.requestId,providerStatus:result.providerStatus,progress:result.progress,reason:reason||null},'error');
      let providerModelId='';try{providerModelId=savedOptions(job).model.providerModelId;}catch{}
      await this.noteModelDown(job,providerModelId,reason);
      return this.refund(job.id,'failed',failureMessage('video',reason),null);
    }
    let video;
    try{video=await client.videoContent(op.requestId,result.url);}
    catch(error){
      if(error.unretrievableOutput===true){
        this.log(job,'job.video_output_unavailable',
          '888API completed video was not accessible via safe downloads; generation refunded.',
          errorDetails(error),'error');
        return this.refund(job.id,'failed',
          'The video finished, but it could not be downloaded safely. Credits were refunded.',
          null);
      }
      // Remember that 888API finished it, so the longer timeout applies.
      if(!op.outputReadyAt){
        op.outputReadyAt=new Date().toISOString();
        try{await db.execute("UPDATE generations SET provider_operation=? WHERE id=? AND refunded_at IS NULL",[JSON.stringify(op),job.id]);}catch{}
      }
      error.recoveryStage=error.recoveryStage||'video.download';throw error;
    }
    try{return await this.complete(db,job,video);}
    catch(error){error.recoveryStage=error.recoveryStage||'video.storage';throw error;}
  }
}
module.exports={Api888Queue};
