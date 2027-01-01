'use strict';
const {VercelQueue,savedOptions,VIDEO_SUBMISSION_REVIEW_MESSAGE}=require('./vercel_queue');
const {api,payload,verifyEstimate,modelFor,publicIdForUpstream,id:sv28Id,exclusiveId}=require('./novai');
const economy=require('./novai_economy');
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
    WHERE g.provider='novai' AND g.model IN ('exclusive_video_sv47','cinema_video_sv4') AND g.status='queued' AND COALESCE(a.enabled,1)>0
    ORDER BY g.queue_priority DESC,g.created_at LIMIT 20`;}
  async recoverInterrupted(db){await this.recoverVideoSubmissions(db,VIDEO_SUBMISSION_REVIEW_MESSAGE,{review:true});await this.recoverVideoRejections(db);}
  async submit(db,job,key){
    const o=savedOptions(job),s=await this.getSettings(),selected=publicIdForUpstream(o.model.providerModelId);
    if(selected===economy.ID)return this.submitEconomy(db,job,key,o,s);
    if(!selected||job.model&&job.model!==selected)throw Error('Refresh the video quote.');
    const model=modelFor(s,selected);
    const minimum=selected===sv28Id?model.pricing.video_duration_pricing[0].cost_per_second*o.duration:0;
    if(key!==s.novaiApiKey||!model.durations.includes(o.duration)||!model.aspectRatios.includes(o.aspectRatio)||!model.resolutions.includes(o.resolution)||!Number.isFinite(Number(o.sourceUsd))||Number(o.sourceUsd)<=0||o.sourceUsd<minimum-1e-9)throw Error('Refresh the video quote.');
    const body=payload(o,await this.references(db,job));
    // The reservation records the server-verified source USD price. Never
    // dispatch above it, even when NOV changes pricing after the quote.
    const verifiedCost=await verifyEstimate(key,body,o.sourceUsd/Number(s.novaiUsdPerCredit));
    const operation={model:body.model,server:body.server};
    if(selected===exclusiveId&&o.resolution==='1080p'){
      const baseCost=await verifyEstimate(key,{...body,upscale4k:'goc'},verifiedCost);
      Object.assign(operation,{targetResolution:'1080p',baseUsd:baseCost*Number(s.novaiUsdPerCredit),usdPerCredit:Number(s.novaiUsdPerCredit)});
    }
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,provider_cost=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(operation),verifiedCost*s.novaiUsdPerCredit,job.id]);
    if(!result.affectedRows)return;
    let id=null,rejection=null,diagnostic=null;
    try{const task=await api(key,'generations',body,job.id);if(typeof task.id==='string'&&/^[a-zA-Z0-9_-]{1,255}$/.test(task.id))id=task.id;}
    catch(error){const status=error.providerStatus;diagnostic={httpStatus:status||null,stage:'submission',...(error.providerCode?{code:error.providerCode}:{})};if([400,401,402,403,404,413,422,429].includes(status)||(status===409&&['server_maintenance','server_mismatch','ambiguous_package'].includes(error.providerCode)))rejection={kind:status===402?'payment':'request',httpStatus:status};}
    await this.saveVideoReceipt(db,job,id,null,{review:true,operation,rejection,diagnostic});
  }
  async submitEconomy(db,job,key,o,s){
    const model=modelFor(s,economy.ID);
    if(job.model!==economy.ID||key!==s.novaiApiKey||!s.allowProviderCharges||!Number.isFinite(o.sourceUsd)||o.sourceUsd<=0||!model.durations.includes(o.duration)||!model.aspectRatios.includes(o.aspectRatio)||!model.resolutions.includes(o.resolution))throw Error('Refresh the video quote.');
    const tried=Array.isArray(o.novTried)?o.novTried:[];
    const routes=await economy.candidates(api,key,o,await this.references(db,job),tried,o.sourceUsd/Number(s.novaiUsdPerCredit));
    if(!routes.length)throw Object.assign(economy.unavailable(),{message:'No compatible low-price video channel is available. Credits were refunded.'});
    const {route,body,cost}=routes[0];
    const operation={model:body.model,server:body.server,route:route.id,usdPerCredit:Number(s.novaiUsdPerCredit)};
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,provider_cost=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(operation),cost*s.novaiUsdPerCredit,job.id]);
    if(!result.affectedRows)return;
    let receipt=null,rejection=null,diagnostic=null;
    try{
      const task=await api(key,'generations',body,job.id+'-'+route.id);
      if(typeof task.id==='string'&&/^[a-zA-Z0-9_-]{1,255}$/.test(task.id))receipt=task.id;
    }catch(error){
      const status=error.providerStatus;
      if(economy.definitiveFailover(error)){
        // The upstream explicitly rejected this attempt before accepting work.
        // Persist the exclusion and requeue atomically; never clear an uncertain receipt.
        await this.requeueEconomy(db,job,o,operation,null);
        return;
      }
      diagnostic={httpStatus:status||null,stage:'submission',...(error.providerCode?{code:error.providerCode}:{})};
      if([400,401,402,403,404,413,422].includes(status))rejection={kind:status===402?'payment':'request',httpStatus:status};
    }
    await this.saveVideoReceipt(db,job,receipt,null,{review:true,operation,rejection,diagnostic});
  }
  async requeueEconomy(db,job,o,operation,receipt){
    const tried=[...new Set([...(Array.isArray(o.novTried)?o.novTried:[]),operation.route])];
    const options=JSON.parse(job.generation_options);
    options.novTried=tried;
    const [result]=await db.execute(`UPDATE generations SET status='queued',generation_options=?,provider_job_id=NULL,provider_operation=NULL,
      submitted_at=NULL,started_at=NULL,updated_at=UTC_TIMESTAMP(),error_message=NULL
      WHERE id=? AND provider='novai' AND model=? AND refunded_at IS NULL
      AND provider_operation=? AND ${receipt?"status IN ('submitted','processing') AND provider_job_id=?":"status='submitting' AND NULLIF(provider_job_id,'') IS NULL"}`,
      [JSON.stringify(options),job.id,economy.ID,receipt?job.provider_operation:JSON.stringify(operation),...(receipt?[receipt]:[])]);
    return Boolean(result.affectedRows);
  }
  async pollJob(db,key,job){
    const task=await api(key,'generations/'+encodeURIComponent(job.provider_job_id));
    if(job.model===economy.ID&&economy.refundedFailure(task,providerFailureReason(task))){
      const operation=JSON.parse(job.provider_operation||'{}');
      if(economy.ROUTES.some(r=>r.id===operation.route)){
        const s=await this.getSettings();
        if(s.allowProviderCharges&&this.sourceEnabled(s)&&key===s.novaiApiKey){
          await this.requeueEconomy(db,job,savedOptions(job),operation,job.provider_job_id);
          return;
        }
      }
    }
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
    try{
      let finalJob=job;
      if(job.model===economy.ID){
        const operation=JSON.parse(job.provider_operation||'{}'),route=economy.ROUTES.find(r=>r.id===operation.route);
        const cost=route&&economy.estimateCost(route,task);
        if(cost&&Number.isFinite(operation.usdPerCredit)&&operation.usdPerCredit>0)finalJob={...job,novFinalUsd:cost*operation.usdPerCredit};
      }
      if(job.model===exclusiveId){
        const operation=JSON.parse(job.provider_operation||'{}');
        if(operation.targetResolution==='1080p'&&Number.isFinite(operation.baseUsd)&&operation.baseUsd>0){
          const dimensions=await stagedDimensions(output);
          const enhanced=dimensions&&Math.min(dimensions.width,dimensions.height)>=1080*.98;
          const actual=Number(task.cost);
          const trustedCost=task.server_id==='sv47'&&(task.canonical_model||task.model)==='muse-video-v3'&&['CREDIT','CREDITS'].includes(String(task.currency).toUpperCase())&&Number.isFinite(actual)&&actual>0&&Number.isFinite(operation.usdPerCredit)&&operation.usdPerCredit>0?actual*operation.usdPerCredit:null;
          // NOV may return its native render if enhancement failed. Never label
          // it 1080p or keep the enhancement premium when dimensions are lower.
          finalJob={...job,novEnhanced:Boolean(enhanced),novFinalUsd:Math.min(Number(job.provider_cost),trustedCost??Infinity,enhanced?Infinity:operation.baseUsd)};
        }
      }
      return await this.complete(db,finalJob,output);
    }finally{await output.cleanup();}
  }
  async complete(db,job,output){
    if(job.model!==economy.ID&&!(job.model===exclusiveId&&typeof job.novEnhanced==='boolean'))return super.complete(db,job,output);
    const conn=await db.getConnection();
    try{
      await conn.beginTransaction();
      const [[row]]=await conn.execute('SELECT status,refunded_at,user_id,credits_cost,provider_cost,provider_job_id,generation_options FROM generations WHERE id=? FOR UPDATE',[job.id]);
      if(!row||row.refunded_at||!['submitted','processing'].includes(row.status)||row.provider_job_id!==job.provider_job_id){await conn.rollback();return;}
      const usd=Number(job.novFinalUsd??row.provider_cost);
      const reserved=Number(row.credits_cost);
      if(!Number.isFinite(usd)||usd<=0||!Number.isFinite(reserved)||reserved<=0)throw Error('Cannot verify video settlement.');
      const {CREDITS_PER_USD,applyPriceRate,roundCredits}=require('./billing');
      const rate=Number(JSON.parse(row.generation_options||'{}').novPriceRate);
      if(!Number.isFinite(rate)||rate<=0)throw Error('Cannot verify the reserved customer price multiplier.');
      const raw=usd*CREDITS_PER_USD;
      const actual=Math.min(reserved,applyPriceRate(Math.ceil(raw-Number.EPSILON*Math.abs(raw)*4),rate));
      const difference=roundCredits(reserved-actual);
      const storage=await require('./video_outputs').saveVideoOutput(conn,job.id,output);
      if(difference>0){
        await conn.execute('UPDATE users SET credits=credits+? WHERE id=?',[difference,row.user_id]);
        await conn.execute(`INSERT INTO credit_transactions (user_id,generation_id,amount,type,note,generation_provider,generation_model,generation_media_type)
          VALUES (?,?,?,'generation_refund',?,'novai',?,'video')`,[row.user_id,job.id,difference,job.model===exclusiveId?'Unused video enhancement reservation':'Unused video fallback reservation',job.model]);
      }
      if(job.model===exclusiveId&&!job.novEnhanced){
        await conn.execute("UPDATE generations SET status='completed',credits_cost=?,provider_cost=?,output_url=?,resolution='720p',completed_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP(),error_message=? WHERE id=?",[actual,usd,storage,'1080p enhancement did not complete; the original video is available in 720p. Unused credits were returned.',job.id]);
      }else await conn.execute("UPDATE generations SET status='completed',credits_cost=?,provider_cost=?,output_url=?,completed_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP(),error_message=NULL WHERE id=?",[actual,usd,storage,job.id]);
      await conn.commit();
      this.log(job,'job.completed','Completed',{reservedCredits:reserved,chargedCredits:actual,unusedCredits:difference});
    }catch(error){await conn.rollback();throw error;}finally{conn.release();}
  }
}
// Read only the bounded moov box from the already validated staged MP4.
async function stagedDimensions(output){
  let offset=0;
  for(let i=0;i<16384&&offset<output.size;i++){
    const header=await output.readChunk(offset,Math.min(16,output.size-offset));
    if(header.length<8)return null;
    let length=header.readUInt32BE(0);
    if(length===1){if(header.length<16)return null;length=Number(header.readBigUInt64BE(8));}
    else if(length===0)length=output.size-offset;
    if(!Number.isSafeInteger(length)||length<8||length>output.size-offset)return null;
    if(header.toString('latin1',4,8)==='moov'){
      if(length>16*1024*1024)return null;
      return require('./enhance').mp4Dimensions(await output.readChunk(offset,length));
    }
    offset+=length;
  }
  return null;
}
module.exports={NovaiQueue,stagedDimensions};
