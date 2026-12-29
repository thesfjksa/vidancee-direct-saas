'use strict';
const {remoteTask}=require('./provider/openpix');
const {checkOutputUrl,readBounded,imageMime}=require('./provider/vercel');
const {quote,payload}=require('./openpix_images');
const {savedOptions}=require('./vercel_queue');
const path=id=>'/v1/images/requests/'+encodeURIComponent(id);
const when=row=>!row.refunded_at&&['submitted','processing'].includes(row.status);
async function fail(queue,job,task){
  const {providerMessage,errorCode,reasonCode,billingStatus}=require('./provider/openpix').receiptDiagnostic(task);
  const busy=/当前系统过载|当前模型暂时不可用|system overloaded|model temporarily unavailable/i.test(providerMessage||'')||
    ['model_overloaded','model_temporarily_unavailable','server_overloaded'].includes(errorCode);
  if(busy){
    queue.pauseImageModel(job.model);
    return queue.refund(job.id,'failed','This image model is temporarily busy. Credits were refunded. Try again in a minute or choose another model.',null,
      {when,diagnostic:{stage:'image_task',category:'temporarily_unavailable',errorCode,reasonCode,billingStatus}});
  }
  return queue.refund(job.id,'failed','Image generation failed. Credits were refunded.',null,{when});
}
async function saveReceipt(queue,db,job,response){
  const id=remoteTask(response);
  if(!id){
    if(['rejected','failed'].includes(response?.state||response?.data?.state))return fail(queue,job);
    return queue.markProcessing(db,job);
  }
  await db.execute("UPDATE generations SET provider_job_id=?,status='submitted',updated_at=UTC_TIMESTAMP() WHERE id=? AND provider_job_id IS NULL AND status='processing' AND refunded_at IS NULL",[id,job.id]);
}
async function submit(queue,db,job,client){
  const o=savedOptions(job),saved=await queue.getModel('openpix',job.model,'image');
  if(!saved?.ready||!client.key(saved.openpix)||saved.openpix.credential!==o.model.openpix.credential)throw Error('Image model access changed.');
  const row=(await client.imageModels(saved.openpix.group,saved.openpix.credential)).find(m=>m.publicModelId===job.model);
  if(!row||row.providerModelId!==o.model.providerModelId)throw Error('Image model unavailable.');
  const model={...row.options,provider:'openpix',providerModelId:row.providerModelId,mediaType:'image'};
  const refs=await queue.references(db,job);
  const current=quote(model,o,refs.length);
  // provider_cost is DECIMAL(12,4). Use the original server quote when it
  // agrees with that column, so rounding cannot reject an unchanged price.
  const stored=Number(job.provider_cost);
  const exact=o.sourceUsd;
  const limit=Number.isFinite(exact)&&exact>0&&Math.abs(exact-stored)<=0.00005+Number.EPSILON
    ?exact:stored;
  if(!(current.sourceUsd<=limit+1e-6))throw Error('Image price changed. Refresh the quote.');
  const body=payload(model,o,refs),op={...model.openpix,requestId:job.id};
  const [claim]=await db.execute("UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='processing' AND provider_operation IS NULL AND refunded_at IS NULL",[JSON.stringify(op),job.id]);
  if(!claim.affectedRows)return;
  // After dispatch, recover by GET on the same receipt, even if storing the response fails.
  try{
    const receipt=await client.json(path(job.id),client.key(op),body);
    await saveReceipt(queue,db,job,receipt);
  }catch(error){
    queue.throttled(error);
    if(error.remoteTaskId)await saveReceipt(queue,db,job,{task_id:error.remoteTaskId}).catch(()=>{});
    else if(error.paymentRejected||error.promptLengthRejected||[400,401,403,413,415,422,429].includes(error.providerStatus))
      await fail(queue,job).catch(()=>{});
    else queue.recordPollError(job,error);
  }
}
async function download(client,raw){
  let url=checkOutputUrl(raw);
  for(let i=0;i<4;i++){
    const r=await client.fetch(url,{redirect:'manual',signal:AbortSignal.timeout(60000)});
    if(r.status>=300&&r.status<400&&r.headers.get('location')){
      await r.body?.cancel();
      url=checkOutputUrl(new URL(r.headers.get('location'),url).href);
      continue;
    }
    if(!r.ok)throw Error('Image download failed.');
    const data=await readBounded(r,48*1024*1024);
    return {data,mimeType:imageMime(data)};
  }
  throw Error('Too many image redirects.');
}
async function output(client,items,type){
  if(!Array.isArray(items)||!items.length)throw Error('Image result unavailable.');
  if(type!=='mj'||items.length===1)return download(client,items[0].url);
  // Image Studio stores one file. Assemble the four individual MJ results at
  // native resolution, omitting the optional duplicate contact sheet.
  const sharp=require('sharp'),tiles=[];
  let width=0,height=0;
  for(const item of items.filter(i=>!i.is_grid&&i.type!=='grid').slice(0,4)){
    const {data}=await download(client,item.url);
    const meta=await sharp(data,{limitInputPixels:16000000}).metadata();
    width=Math.max(width,meta.width);height=Math.max(height,meta.height);
    tiles.push(data);
  }
  if(!tiles.length||width*height>16000000)throw Error('Invalid image dimensions.');
  const data=await sharp({create:{width:width*2,height:height*Math.ceil(tiles.length/2),channels:3,background:'white'}})
    .composite(tiles.map((input,i)=>({input,left:(i%2)*width,top:Math.floor(i/2)*height}))).png().toBuffer();
  return {data,mimeType:'image/png'};
}
async function poll(queue,db,client,job){
  const op=JSON.parse(job.provider_operation),key=client.key(op);
  if(!key)throw Error('Original image key unavailable.');
  if(!job.provider_job_id)return saveReceipt(queue,db,job,await client.json(path(op.requestId),key));
  const task=await client.json('/v1/images/tasks/'+encodeURIComponent(job.provider_job_id),key);
  const status=task.status||task.state||task.provider_status;
  if(['failed','cancelled','canceled','expired','rejected'].includes(status))return fail(queue,job,task);
  if(!['completed','succeeded'].includes(status))return queue.markProcessing(db,job);
  const result=await output(client,task.result?.data||task.data,op.type);
  return queue.complete(db,job,result);
}
// Read only the existing task under its original key. Never re-submit a failed job.
async function inspectFailure(job,client){
  if(job?.provider!=='openpix'||job.media_type!=='image'||job.status!=='failed'||
    !/^[a-zA-Z0-9_-]{1,191}$/.test(job.provider_job_id||''))return null;
  const op=typeof job.provider_operation==='string'?JSON.parse(job.provider_operation):job.provider_operation;
  if(!op||op.requestId!==job.id||!op.credential)return null;
  const key=client.key(op);
  if(!key)return null;
  const task=await client.json('/v1/images/tasks/'+job.provider_job_id,key);
  const {errorCode,reasonCode,billingStatus,providerMessage}=require('./provider/openpix').receiptDiagnostic(task);
  const state=task.status||task.state||task.provider_status;
  const status=/^[a-z_]{1,32}$/.test(state||'')?state:'unknown';
  return {status,errorCode,reasonCode,billingStatus,uncertain:task.submission_uncertain===true,
    message:providerMessage?.split(key).join('[redacted]')||null};
}
module.exports={submit,poll,output,inspectFailure};
