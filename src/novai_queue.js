'use strict';
const {VercelQueue,savedOptions,VIDEO_SUBMISSION_REVIEW_MESSAGE}=require('./vercel_queue');
const {api,payload,verifyEstimate,modelFor,publicIdForUpstream,id:sv28Id}=require('./novai');
const {stageVideo}=require('./staged_video');
const {checkOutputUrl}=require('./provider/vercel');
const {openPublicVideo}=require('./remote_image');
const {failureMessage,providerFailureReason}=require('./provider_errors');
class NovaiQueue extends VercelQueue{
  constructor(options={}){super({...options,provider:'novai',clientFactory:({apiKey})=>apiKey});this.videoTimeoutMs=4*60*60*1000;}
  apiKey(s){return s.novaiApiKey;}
  sourceEnabled(s){return s.novaiEnabled&&s.novaiUsdPerCredit>0;}
  maxInflight(){return 2;}
  queuedSql(){return `SELECT g.* FROM generations g JOIN users u ON u.id=g.user_id AND u.status='active'
    LEFT JOIN user_provider_access a ON a.user_id=g.user_id AND a.provider='novai'
    WHERE g.provider='novai' AND g.status='queued' AND COALESCE(a.enabled,1)>0
    ORDER BY g.queue_priority DESC,g.created_at LIMIT 20`;}
  async recoverInterrupted(db){await this.recoverVideoSubmissions(db,VIDEO_SUBMISSION_REVIEW_MESSAGE,{review:true});await this.recoverVideoRejections(db);}
  async submit(db,job,key){
    const o=savedOptions(job),s=await this.getSettings(),selected=publicIdForUpstream(o.model.providerModelId);
    if(!selected||job.model&&job.model!==selected)throw Error('Refresh the video quote.');
    const model=modelFor(s,selected);
    const minimum=selected===sv28Id?model.pricing.video_duration_pricing[0].cost_per_second*o.duration:0;
    if(key!==s.novaiApiKey||!model.durations.includes(o.duration)||!model.aspectRatios.includes(o.aspectRatio)||!model.resolutions.includes(o.resolution)||!Number.isFinite(Number(o.sourceUsd))||Number(o.sourceUsd)<=0||o.sourceUsd<minimum-1e-9)throw Error('Refresh the video quote.');
    const body=payload(o,await this.references(db,job));
    // The reservation records the server-verified source USD price. Never
    // dispatch above it, even when NOV changes pricing after the quote.
    const verifiedCost=await verifyEstimate(key,body,o.sourceUsd/Number(s.novaiUsdPerCredit));
    const operation={model:body.model,server:body.server};
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,provider_cost=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(operation),verifiedCost*s.novaiUsdPerCredit,job.id]);
    if(!result.affectedRows)return;
    let id=null,rejection=null,diagnostic=null;
    try{const task=await api(key,'generations',body,job.id);if(typeof task.id==='string'&&/^[a-zA-Z0-9_-]{1,255}$/.test(task.id))id=task.id;}
    catch(error){const status=error.providerStatus;diagnostic={httpStatus:status||null,stage:'submission',...(error.providerCode?{code:error.providerCode}:{})};if([400,401,402,403,404,413,422,429].includes(status)||(status===409&&['server_maintenance','server_mismatch','ambiguous_package'].includes(error.providerCode)))rejection={kind:status===402?'payment':'request',httpStatus:status};}
    await this.saveVideoReceipt(db,job,id,null,{review:true,operation,rejection,diagnostic});
  }
  async pollJob(db,key,job){
    const task=await api(key,'generations/'+encodeURIComponent(job.provider_job_id));
    if(['failed','cancelled','canceled'].includes(task.status))return this.refund(job.id,'failed',failureMessage('video',providerFailureReason(task),'The video could not be completed. Please try again or contact support'),null,{when:row=>['submitted','processing'].includes(row.status)&&!row.refunded_at});
    if(task.status!=='succeeded')return this.markProcessing(db,job);
    const url=task.output?.files?.find(f=>f.type==='video')?.url;
    if(!url)throw Error('Missing video result.');
    const safeUrl=checkOutputUrl(url);
    if(new URL(safeUrl).hostname!=='nov.ai.vn')throw Error('Unexpected video download host.');
    // NOV returns a same-origin download link that may redirect to its storage CDN.
    // The public-media reader validates HTTPS and the connected IP at every hop,
    // never forwards API credentials, and bounds redirects, time and response size.
    const maxBytes=256*1024*1024;
    const res=await openPublicVideo(safeUrl,{timeoutMs:180000,maxBytes,accept:'video/*, application/octet-stream'});
    const output=await stageVideo(res.body,{contentLength:res.contentLength,maxBytes});
    try{return await this.complete(db,job,output);}finally{await output.cleanup();}
  }
}
module.exports={NovaiQueue};
