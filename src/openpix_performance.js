'use strict';
const {BASE_URL,VIDEO_GROUP,SEEDANCE_GROUP,publicId}=require('./openpix_catalog');
const {readBounded}=require('./provider/vercel');
function parsePerformance(body){
  if(body?.schema_version!==2||!Array.isArray(body.groups))throw Error('Invalid status feed');
  const models={};
  for(const group of body.groups){
    if(![VIDEO_GROUP,SEEDANCE_GROUP].includes(group.group))continue;
    for(const row of group.models||[]){
      if(typeof row.model!=='string')continue;
      const w=row.windows?.['24h'];
      if(!w)continue;
      const successRate=Number.isFinite(w.success_rate)&&w.success_rate>=0&&w.success_rate<=100?w.success_rate:null;
      const p95LatencyMs=Number.isFinite(w.p95_latency_s)&&w.p95_latency_s>0?w.p95_latency_s*1000:null;
      if(successRate!==null||p95LatencyMs!==null)models[publicId(row.model)]={successRate,p95LatencyMs,source:'provider'};
    }
  }
  if(!Number.isFinite(body.generated_at))throw Error('Invalid status timestamp');
  return {updatedAt:new Date(body.generated_at*1000).toISOString(),models};
}
function createOpenPixPerformance({fetchImpl=fetch,now=Date.now}={}){
  let snapshot={updatedAt:null,stale:true,models:{}},next=0,pending;
  return ()=>{
    if(pending)return pending;
    if(now()<next)return Promise.resolve(snapshot);
    next=now()+60000;
    pending=(async()=>{
      try{
        const res=await fetchImpl(BASE_URL+'/model-status/status.json',{redirect:'error',signal:AbortSignal.timeout(8000),headers:{accept:'application/json'}});
        if(!res.ok)throw Error('Status unavailable');
        const parsed=parsePerformance(JSON.parse((await readBounded(res,8*1024*1024)).toString('utf8')));
        snapshot={...parsed,stale:now()-Date.parse(parsed.updatedAt)>10*60000};
      }catch{snapshot={...snapshot,stale:true};}
      return snapshot;
    })().finally(()=>pending=null);
    return pending;
  };
}
module.exports={parsePerformance,createOpenPixPerformance,openPixPerformance:createOpenPixPerformance()};
