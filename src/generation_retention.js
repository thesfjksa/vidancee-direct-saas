'use strict';
const {deleteUserGeneration}=require('./generations');
const {deleteUserImageGeneration}=require('./image_generations');
const {deleteUserVoiceGeneration}=require('./voice_generations');
const {logActivity}=require('./activity_log');

const removers={video:deleteUserGeneration,image:deleteUserImageGeneration,audio:deleteUserVoiceGeneration};
const batchSize=25;
// Database UTC is authoritative. Legacy results without a completion timestamp
// get a full window after their last update. Never expire unsettled submissions.
const eligible=`media_type IN ('video','image','audio')
  AND (status IN ('completed','failed') OR (status='submit_error' AND refunded_at IS NOT NULL))
  AND COALESCE(completed_at,updated_at) < DATE_SUB(UTC_TIMESTAMP(),INTERVAL 48 HOUR)
  AND (refunded_at IS NULL OR refunded_at < DATE_SUB(UTC_TIMESTAMP(),INTERVAL 48 HOUR))`;

async function expireBatch(db,after='',remove=removers){
  const [rows]=await db.execute(`SELECT id,user_id,media_type FROM generations
    WHERE id>? AND ${eligible} ORDER BY id LIMIT ${batchSize}`,[after]);
  const result={deleted:0,skipped:0,errors:0,next:rows.length===batchSize?rows.at(-1).id:''};
  for(const row of rows){
    // Each media remover locks the owned row before verification and keeps
    // the lock through credit attribution, child cleanup and parent deletion.
    async function verify(conn,id){
      const [[current]]=await conn.execute(`SELECT id FROM generations
        WHERE id=? AND user_id=? AND media_type=? AND ${eligible} FOR UPDATE`,
        [id,row.user_id,row.media_type]);
      if(!current)throw Object.assign(Error('Generation no longer expired.'),{statusCode:409});
    }
    try{
      await remove[row.media_type](row.user_id,row.id,{verify});
      result.deleted++;
    }catch(error){
      if([404,409].includes(error.statusCode))result.skipped++;
      else result.errors++;
    }
  }
  return result;
}

function startGenerationRetention(db){
  const health={hours:48,lastBatchAt:null,lastSweepAt:null,errors:0};
  let cursor='';
  async function run(){
    let delay=60000;
    try{
      const {next,deleted,skipped,errors}=await expireBatch(db,cursor);
      cursor=next;
      health.lastBatchAt=new Date().toISOString();
      if(!next)health.lastSweepAt=health.lastBatchAt;
      health.errors+=errors;
      if(deleted||skipped||errors)logActivity({category:'system',event:'generations.retention',
        level:errors?'warn':'info',message:'48-hour generation cleanup',details:{deleted,skipped,errors}});
      // Advance past failed rows and retry them on the next sweep.
      if(next&&!errors)delay=5000;
    }catch(error){
      health.errors++;
      logActivity({category:'system',event:'generations.retention_failed',level:'error',
        message:'Generation cleanup will retry in one minute.',details:{code:error.code}});
    }finally{
      setTimeout(run,delay).unref();
    }
  }
  run();
  return health;
}
module.exports={expireBatch,startGenerationRetention};
