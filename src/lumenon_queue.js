'use strict';
const {VercelQueue,savedOptions}=require('./vercel_queue');
const {api,options,upload}=require('./lumenon');
const {stageVideo}=require('./staged_video');
const {failureMessage,providerFailureReason}=require('./provider_errors');
const images=require('./lumenon_images');
const {imageResult}=require('./image_result');
class LumenonQueue extends VercelQueue{
  constructor(){super({provider:'lumenon',clientFactory:({apiKey})=>apiKey});this.videoTimeoutMs=4*60*60*1000;}
  apiKey(s){return s.lumenonApiKey;}
  sourceEnabled(s){return s.lumenonEnabled&&s.lumenonUsdPerCredit>0;}
  queuedSql(){
    // Lumenon exposes live account options instead of imported provider_models rows.
    return `SELECT g.* FROM generations g JOIN users u ON u.id=g.user_id AND u.status='active'
      LEFT JOIN user_provider_access a ON a.user_id=g.user_id AND a.provider='lumenon'
      WHERE g.provider='lumenon' AND g.status='queued' AND COALESCE(a.enabled,1)>0
      ORDER BY g.queue_priority DESC,g.created_at LIMIT 20`;
  }
  maxInflight(){return 2;}
  pollMediaSql(){return "(media_type='video' OR (media_type='image' AND provider_job_id IS NOT NULL))";}
  pollFailureMessage(job){
    return job.media_type==='image'?'Waiting for the image service. Your generation will resume automatically.':super.pollFailureMessage(job);
  }
  async submitImage(db,job,key,s,o){
    const [files]=await db.execute('SELECT mime_type,image_data FROM generation_images WHERE generation_id=? ORDER BY position_index',[job.id]);
    await require('./object_storage').hydrateBlobs(files,'image_data');
    const refs=files.map(f=>({mimeType:f.mime_type,data:f.image_data}));
    const {model,quote}=await images.order({lumenon:true},s,{...o,model:job.model,images:refs},false,true);
    if(s.lumenonApiKey!==key||model.providerModelId!==o.model.providerModelId||!(quote.sourceUsd<=Number(o.sourceUsd)+1e-9))
      throw Error('Image availability or price changed. Refresh and try again.');
    const task=await images.start(key,model,{...quote,prompt:o.prompt},refs);
    if(typeof task.id!=='string'||!task.id)throw Error('Image task ID was not confirmed.');
    await db.execute("UPDATE generations SET status='submitted',provider_job_id=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='processing' AND provider_job_id IS NULL AND refunded_at IS NULL",[task.id,job.id]);
  }
  async submit(db,job,key){
    const o=savedOptions(job),s=await this.getSettings();
    if(job.media_type==='image')return this.submitImage(db,job,key,s,o);
    const offers=await options(key,o.referenceSeconds,true);
    const offer=offers.find(r=>r.model===o.model.providerModelId&&r.resolution===o.resolution&&r.duration===o.duration);
    if(!offer||!(s.lumenonUsdPerCredit>0)||offer.price*s.lumenonUsdPerCredit/100>Number(o.sourceUsd)+1e-9)throw Error('Lumenon availability or price changed. Refresh and try again.');
    const [files]=await db.execute('SELECT media_kind,media_role,mime_type,media_data FROM generation_media WHERE generation_id=? ORDER BY position_index',[job.id]);
    await require('./object_storage').hydrateBlobs(files,'media_data');
    const media=await upload(key,files);
    const task=await api(key,'videos',{model:offer.model,resolution:o.resolution,duration:o.duration,aspect_ratio:o.aspectRatio,prompt:o.prompt,...media});
    if(typeof task.id!=='string'||!task.id)throw Error('Lumenon did not confirm a task ID. Check provider history before retrying.');
    await db.execute("UPDATE generations SET status='submitted',provider_job_id=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND refunded_at IS NULL",[task.id,job.id]);
  }
  async pollJob(db,key,job){
    const image=job.media_type==='image',family=image?images.family(job.model):'dance';
    if(!family)throw Error('Unknown image model.');
    const task=await api(key,'tasks/'+encodeURIComponent(job.provider_job_id),undefined,family);
    if(task.status==='failed'){
      const reason=providerFailureReason(task);
      const message=failureMessage(image?'image':'video',reason,'The generation could not be completed. Please try again or contact support');
      return this.refund(job.id,'failed',message,null,{when:row=>['submitted','processing'].includes(row.status)&&!row.refunded_at,diagnostic:{reason:reason||'No failure reason supplied by the generation service',taskStatus:task.status}});
    }
    if(task.status!=='completed')return this.markProcessing(db,job);
    if(image){
      const items=task.file_urls?.map(url=>({url}));
      return this.complete(db,job,await imageResult({fetch},items,true));
    }
    const url=new URL(task.file_urls?.[0]);
    if(url.protocol!=='https:')throw Error('Invalid Lumenon output URL.');
    const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(180000)});
    if(!response.ok)throw Error('Lumenon output is unavailable.');
    const output=await stageVideo(response.body,{contentLength:response.headers.get('content-length'),maxBytes:256*1024*1024});
    try{return await this.complete(db,job,output);}finally{await output.cleanup();}
  }
}
module.exports={LumenonQueue};
