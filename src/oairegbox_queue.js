'use strict';
const {VercelQueue,savedOptions,VIDEO_SUBMISSION_REVIEW_MESSAGE}=require('./vercel_queue');
const {check,model}=require('./oairegbox');
const {stageVideo}=require('./staged_video');
const {failureMessage,providerFailureReason}=require('./provider_errors');
const {readBounded,checkOutputUrl}=require('./provider/vercel');

async function request(key,path,body){

  const res=await fetch('https://api.oairegbox.cc/v1/videos'+path,{
    method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(45000)
  });
  if(!res.ok){
    await res.body?.cancel().catch(()=>{});
    throw Object.assign(Error('Video service returned HTTP '+res.status),{providerStatus:res.status});
  }
  return JSON.parse((await readBounded(res,1024*1024)).toString('utf8'));
}
function resultLinks(task){
  return [task?.video_url,task?.url,task?.data?.[0]?.url,task?.result?.video_url,
    task?.result?.url,task?.proxy_url,task?.share_url].filter(url=>typeof url==='string'&&url);
}
async function download(url,key){
  const signal=AbortSignal.timeout(180000);
  for(let hop=0;hop<5;hop++){
    // Only the initial, internally constructed content endpoint gets the bearer.
    const res=await fetch(checkOutputUrl(url),{method:'GET',redirect:'manual',signal,
      headers:hop===0&&key?{Authorization:'Bearer '+key}:{}});
    if(res.status>=300&&res.status<400&&res.headers.has('location')){
      await res.body?.cancel();
      url=new URL(res.headers.get('location'),url).href;
      continue;
    }
    if(!res.ok){
      await res.body?.cancel();
      throw Error('Video download returned HTTP '+res.status);
    }
    if(res.headers.get('content-type')?.includes('json')){
      const info=JSON.parse((await readBounded(res,1024*1024)).toString('utf8'));
      url=resultLinks(info)[0]||resultLinks(info.data)[0];
      if(!url)throw Error('No video link returned.');
      continue;
    }
    return stageVideo(res.body,{contentLength:res.headers.get('content-length'),maxBytes:256*1024*1024});
  }
  throw Error('Too many video redirects.');
}
async function retrieve(key,path,task){
  const content='https://api.oairegbox.cc/v1/videos'+path+'/content';
  for(const url of [...new Set([...resultLinks(task),...resultLinks(task.data)])].slice(0,3)){
    if(url===content)continue;
    try{return await download(url);}catch{/* Refresh expired links through the original receipt. */}
  }
  return download(content,key);
}
function payload(o,refs){
  const body={model:model.providerModelId,prompt:o.prompt,seconds:String(o.duration),aspect_ratio:o.aspectRatio};
  for(const {role,url,mimeType} of refs){
    if(role==='start_image')body.first_frame=url;
    else if(role==='end_image')body.last_frame=url;
    else{
      const field={image:'reference_images',video:'reference_videos',audio:'reference_audios'}[mimeType.split('/')[0]];
      if(!field)throw Error('Unsupported reference type.');
      (body[field]??=[]).push(url);
    }
  }
  return body;
}
class OairegboxQueue extends VercelQueue{
  constructor(){super({provider:'oairegbox',clientFactory:({apiKey})=>apiKey});this.videoTimeoutMs=4*60*60*1000;}
  apiKey(s){return s.oairegboxApiKey;}
  sourceEnabled(s){return s.oairegboxEnabled;}
  maxInflight(){return 2;}
  queuedSql(){
    return `SELECT g.* FROM generations g JOIN users u ON u.id=g.user_id AND u.status='active'
      LEFT JOIN user_provider_access a ON a.user_id=g.user_id AND a.provider='oairegbox'
      WHERE g.provider='oairegbox' AND g.status='queued' AND COALESCE(a.enabled,1)>0
      ORDER BY g.queue_priority DESC,g.created_at LIMIT 20`;
  }
  isPollableStatus(status){return status==="submission_review"||super.isPollableStatus(status);}
  async recoverInterrupted(db){
    await this.recoverVideoSubmissions(db,VIDEO_SUBMISSION_REVIEW_MESSAGE,{review:true});
    await this.recoverVideoRejections(db);
  }
  async submit(db,job,key){
    const o=savedOptions(job);
    if(o.model.providerModelId!==model.providerModelId||!model.durations.includes(o.duration)||
       !model.aspectRatios.includes(o.aspectRatio)||o.resolution!=='720p'||
       !(o.sourceUsd>=model.pricing.video_duration_pricing[0].cost_per_second*o.duration-1e-9))throw Error('Refresh the Muse 2 quote.');
    const body=payload(o,await this.references(db,job));
    await check(true);
    // An interrupted POST may be billable. Persist dispatch before sending and never replay it.
    const operation={model:body.model};
    const [result]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(operation),job.id]);
    if(!result.affectedRows)return;
    let id=null,rejection=null,diagnostic=null;
    try{
      const task=await request(key,'',body);
      const receipt=task.task_id||task.id||task.data?.task_id||task.data?.id;
      if(typeof receipt==='string'&&/^[a-zA-Z0-9_.:-]{1,255}$/.test(receipt)&&!['.','..'].includes(receipt))id=receipt;
    }catch(error){
      const httpStatus=error.providerStatus;
      diagnostic={httpStatus:httpStatus||null,stage:'submission'};
      if([400,401,402,403,404,413,422,429].includes(httpStatus))rejection={kind:httpStatus===402?'payment':'request',httpStatus};
    }
    await this.saveVideoReceipt(db,job,id,null,{review:true,operation,rejection,diagnostic});
  }
  async pollJob(db,key,job){
    const path='/'+encodeURIComponent(job.provider_job_id);
    const task=await request(key,path);
    const status=String(task.data?.status||task.status||'').trim().toLowerCase();
    if(['failed','cancelled','canceled'].includes(status)){
      const message=failureMessage('video',providerFailureReason(task),'The video could not be completed. Please try again or contact support');
      return this.refund(job.id,'failed',message,null,{when:row=>['submitted','processing'].includes(row.status)&&!row.refunded_at});
    }
    if(!['completed','success','succeeded'].includes(status))return this.markProcessing(db,job);
    const output=await retrieve(key,path,task);
    try{return await this.complete(db,job,output);}finally{await output.cleanup();}
  }
}
module.exports={OairegboxQueue,payload};
