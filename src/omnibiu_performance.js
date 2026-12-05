'use strict';
// Use completed/definitively failed CMMTools jobs accepted by the provider,
// not HTTP reachability or guessed upstream statistics. Pending/unknown tasks
// and pre-submission local errors do not count as provider outcomes.
const {MODELS}=require('./omnibiu_catalog');
const PUBLIC_IDS=new Set(MODELS.map(m=>m.publicId));
async function omniBiuPerformance(db,{visibleIds=PUBLIC_IDS}={}){
 const ids=[...new Set(visibleIds)].filter(id=>PUBLIC_IDS.has(id));
 const models={};
 if(ids.length){
  const [rows]=await db.query(
   "SELECT model, COUNT(*) AS samples, SUM(status='completed') AS successes, "+
   "AVG(CASE WHEN status='completed' AND completed_at>=submitted_at "+
   "THEN TIMESTAMPDIFF(MICROSECOND,submitted_at,completed_at)/1000 END) AS averageLatencyMs "+
   "FROM generations WHERE provider=? AND media_type='video' AND submitted_at>=UTC_TIMESTAMP()-INTERVAL 1 DAY "+
   "AND provider_job_id IS NOT NULL AND provider_job_id<>'' "+
   "AND status IN ('completed','failed','submit_error') AND model IN (?) GROUP BY model",
   ['omnibiu',ids]);
  for(const row of rows){
   if(!ids.includes(row.model))continue;
   const samples=Number(row.samples),successes=Number(row.successes);
   if(!Number.isSafeInteger(samples)||samples<=0||!Number.isSafeInteger(successes)||successes<0||successes>samples)continue;
   const ms=row.averageLatencyMs==null?null:Number(row.averageLatencyMs);
   models[row.model]={successRate:100*successes/samples,averageLatencyMs:successes>0&&ms!==null&&Number.isFinite(ms)&&ms>=0?ms:null,samples,source:'local'};
  }
 }
 return {updatedAt:new Date().toISOString(),stale:false,models};
}
module.exports={omniBiuPerformance};
