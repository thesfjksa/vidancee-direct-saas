'use strict';

const {createHash}=require('node:crypto');
const {EveApisClient,taskId,videoReceipt}=require('./provider/eveapis');
const {keyFingerprint}=require('./eveapis_models');
const {getProviderSettings}=require('./settings');
const {refundGeneration}=require('./generations');
const {VIDEO_SUBMISSION_REVIEW}=require('./vercel_queue');

const recoveryError=(message,statusCode=409)=>Object.assign(new Error(message),{statusCode});
const TASK_STATES=new Set(['queued','in_progress','unknown','completed','failed','cancelled','canceled']);
const isWaiting=job=>job?.provider==='eveapis'&&job.media_type==='video'&&
  ['submitted','processing',VIDEO_SUBMISSION_REVIEW].includes(job.status)&&!job.provider_job_id&&!job.refunded_at;

function eveRecoveryOperation(job) {
  if(!isWaiting(job))return null;
  try {
    const op=typeof job.provider_operation==='string'?JSON.parse(job.provider_operation):job.provider_operation;
    return typeof op?.model==='string'&&!op.submissionRejection&&/^[a-f0-9]{64}$/.test(op.credential||'')?op:null;
  } catch { return null; }
}

async function manageEveRecovery(db,id,action,input={},deps={}) {
  if(!['recover','reconcile'].includes(action))throw recoveryError('Unknown recovery action.',400);
  const remoteId=taskId(input?.taskId);
  if(action==='recover'&&(!remoteId||input.confirmedOriginalTask!==true))
    throw recoveryError('Enter the original task ID and verify it against the EveAPIs task log.',400);
  if(action==='reconcile'&&(!input||input.confirmedNoAcceptedTask!==true||input.confirmedNoCharge!==true||input.confirmedFinalSettlement!==true))
    throw recoveryError('Confirm final settlement, no accepted provider task and no outstanding charge.',400);

  const conn=await db.getConnection();
  const heldLocks=[];
  async function lock(name) {
    const [[row]]=await conn.query('SELECT GET_LOCK(?,0) AS acquired',[name]);
    if(Number(row?.acquired)!==1)throw recoveryError('This video or task is busy. Try again.');
    heldLocks.push(name);
  }
  try {
    await lock('cmm_job_'+id);
    const [[job]]=await conn.execute('SELECT * FROM generations WHERE id=?',[id]);
    const op=eveRecoveryOperation(job);
    if(!op)throw recoveryError('Only an EveAPIs video waiting for its original receipt can be managed here.');
    if(action==='reconcile') {
      const refund=deps.refund||refundGeneration;
      if(!await refund(id,'submit_error','Admin confirmed no accepted provider task and no outstanding charge. Credits were refunded.',0,
        {when:row=>Boolean(eveRecoveryOperation(row))}))
        throw recoveryError('Generation state changed. Refresh and check again.');
      return {reconciled:true,creditsRefunded:Number(job.credits_cost)};
    }

    const key=deps.client?.apiKey||(await (deps.getSettings||getProviderSettings)()).eveapisApiKey;
    if(!key||keyFingerprint(key)!==op.credential)
      throw recoveryError('The original EveAPIs key is unavailable.');
    const client=deps.client||new EveApisClient({apiKey:key});
    let result;
    try{result=await client.status(remoteId);}
    catch{throw recoveryError('EveAPIs could not verify that task ID with the original key.',503);}
    const taskStatus=result?.status||result?.data?.status;
    const remoteModel=result?.model||result?.data?.model;
    const duration=Number(result?.seconds??result?.data?.seconds);
    const resolution=result?.resolution||result?.data?.resolution;
    if(videoReceipt(result)!==remoteId||!TASK_STATES.has(taskStatus)||(remoteModel&&remoteModel!==op.model)||
      (duration>0&&duration!==Number(job.duration))||(typeof resolution==='string'&&resolution.toLowerCase()!==job.resolution?.toLowerCase()))
      throw recoveryError('The provider task does not match the original generation.');

    await lock('cmm_eve_task_'+createHash('sha256').update(remoteId).digest('hex').slice(0,40));
    const [[linked]]=await conn.execute("SELECT id FROM generations WHERE provider='eveapis' AND provider_job_id=? AND id<>? LIMIT 1",[remoteId,id]);
    if(linked)throw recoveryError('That task ID is already linked to another generation.');
    const [write]=await conn.execute(`UPDATE generations SET provider_job_id=?,status='submitted',error_message=NULL,updated_at=UTC_TIMESTAMP()
      WHERE id=? AND provider='eveapis' AND status IN ('submitted','processing','submission_review') AND NULLIF(provider_job_id,'') IS NULL AND refunded_at IS NULL`,[remoteId,id]);
    if(!write.affectedRows)throw recoveryError('Generation state changed. Refresh and check again.');
    return {collectionQueued:true,taskId:remoteId,taskStatus};
  } finally {
    for(const name of heldLocks.reverse())await conn.query('SELECT RELEASE_LOCK(?)',[name]).catch(()=>{});
    conn.release();
  }
}

module.exports={eveRecoveryOperation,manageEveRecovery};
