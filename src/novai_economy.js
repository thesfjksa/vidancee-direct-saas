'use strict';

// Only the documented low-price packages in the owner's screenshot.
// Never use NOV's server:auto because it may select a higher-price package.
const ID='muse_video_2_auto',UPSTREAM='muse-economy-auto';
const ROUTES=Object.freeze([
  {id:'sv28',model:'muse-video-2.0-3-30s-per-second',packageId:'muse-video-2-0-3-30s-per-second',server:'sv28',kind:'classic'},
  {id:'sv59',model:'muse-video',packageId:'muse-video-8',server:'sv59',kind:'seconds'},
  {id:'sv58',model:'muse-video',packageId:'muse-video-7',server:'sv58',kind:'ordinary'},
  {id:'sv62',model:'muse-video',packageId:'muse-video-9',server:'sv62',kind:'tiered'},
  {id:'sv62-pro',model:'muse-pro',packageId:'muse-pro',server:'sv62',kind:'tiered'},
]);
const TIERED_SECONDS=[5,8,10,15,20,25,30];
const unavailable=()=>Object.assign(Error('This model is temporarily unavailable. No eligible low-price channel is available.'),{statusCode:409,code:'economy_unavailable'});
function routePayload(route,o,refs=[]){
  const n=Number(o.duration),kind=route.kind;
  if(o.resolution!=='720p'||!Number.isInteger(n)||n<3||n>30||!['16:9','9:16','1:1','4:3','3:4','21:9'].includes(o.aspectRatio))return null;
  if(kind==='ordinary'&&n<4||kind==='tiered'&&!TIERED_SECONDS.includes(n))return null;
  const images=refs.filter(r=>r.mimeType.startsWith('image/')),videos=refs.filter(r=>r.mimeType.startsWith('video/')),audio=refs.filter(r=>r.mimeType.startsWith('audio/'));
  if(images.length+videos.length+audio.length!==refs.length||refs.length>10||images.length>10||videos.length>3||audio.length>3)return null;
  const frames=images.filter(r=>['start_image','end_image'].includes(r.role));
  if(frames.length&&(frames.length!==refs.length||frames.filter(r=>r.role==='start_image').length!==1||frames.length>2))return null;
  if(kind==='ordinary'&&frames.length||kind==='classic'&&frames.length>1||kind==='tiered'&&(videos.length||audio.length)&&n>10)return null;
  if(typeof o.prompt!=='string'||o.prompt.length>(['classic','ordinary'].includes(kind)?20000:8000))return null;
  const body={model:route.model,server:route.server,prompt:o.prompt,aspect_ratio:o.aspectRatio,duration:kind==='ordinary'?n:String(n)};
  if(kind==='classic')Object.assign(body,{mode:frames.length?'i2v':refs.length?'ref':'t2v',audio:'sound',upscale4k:'goc'});
  else if(kind==='tiered')body.resolution='720p';
  else body.upscale4k='goc';
  for(const r of refs){
    const media=r.mimeType.split('/')[0];
    if(r.role==='start_image'||r.role==='end_image'){
      if(media!=='image')return null;
      body[r.role==='start_image'?'image_url':'last_frame_url']=r.url;
    }else{
      if(r.role!==media+'_references')return null;
      const field=media==='image'?'image_urls':kind==='classic'?'ref_'+media+'_urls':media+'_urls';
      (body[field]??=[]).push(r.url);
    }
  }
  return body;
}
function healthyRoute(route,result){
  return Array.isArray(result?.servers)&&result.servers.some(s=>s.server_id===route.server&&s.model_id===route.packageId&&s.enabled===true&&s.status==='active'&&s.server_status==='healthy'&&s.maintenance!==true);
}
function estimateCost(route,estimate){
  const cost=typeof estimate?.cost==='number'||typeof estimate?.cost==='string'&&estimate.cost.trim()?Number(estimate.cost):NaN;
  if(!Number.isFinite(cost)||cost<=0||cost>10000||!['VND','CREDIT','CREDITS'].includes(String(estimate.currency).toUpperCase())||estimate.server_id!==route.server)return null;
  if(![route.model,route.packageId].includes(estimate.canonical_model||estimate.model))return null;
  // If a package ID is returned, verify it as well.
  if(estimate.model&&![route.model,route.packageId].includes(estimate.model))return null;
  return cost;
}
async function candidates(api,key,o,refs,excluded=[],cap=Infinity){
  const health=new Map();
  const results=await Promise.all(ROUTES.map(async route=>{
    if(excluded.includes(route.id))return null;
    const body=routePayload(route,o,refs);
    if(!body)return null;
    try{
      if(!health.has(route.model))health.set(route.model,api(key,'models/'+encodeURIComponent(route.model)+'/servers'));
      const state=await health.get(route.model);
      if(!healthyRoute(route,state))return null;
      if(state.servers.find(s=>s.server_id===route.server&&s.model_id===route.packageId)?.requires_exact_model_id===true)body.model=route.packageId;
      const cost=estimateCost(route,await api(key,'generations/estimate',body));
      return cost&&cost<=cap+1e-8?{route,body,cost}:null;
    }catch{return null;}
  }));
  return results.filter(Boolean).sort((a,b)=>a.cost-b.cost||a.route.id.localeCompare(b.route.id));
}
function definitiveFailover(error){
  return error?.providerStatus===429||error?.providerStatus===409&&['server_maintenance','server_mismatch','ambiguous_package'].includes(error.providerCode);
}
function refundedFailure(task,reason=''){
  // Do not bypass validation/moderation or retry customer/provider cancellation.
  return task?.status==='failed'&&task.refunded===true&&(!reason.trim()||/maintenance|temporar|timeout|timed out|internal|capacity|overload|unavailable|network|server error|queue|retry|超时|系统异常|服务异常|维护|繁忙|lỗi hệ thống|quá tải|bảo trì/i.test(reason))&&!/moderation|safety|policy|nsfw|real person|invalid|validation|forbidden|content filter|审核|违规|真人|安全/i.test(reason);
}
module.exports={ID,UPSTREAM,ROUTES,routePayload,healthyRoute,estimateCost,candidates,definitiveFailover,refundedFailure,unavailable};
