'use strict';

// Permanently retired provider keys. Preserve historical receipts, output and
// credentials for collection/reconciliation; never restore new paid work.
const RETIRED_PROVIDERS=Object.freeze(["aivid","argolink","higgsfield","wxksai","puream","huiqu","omnibiu","sluice","longai","vercel","smartaipi"]);
const ACTIVE_PROVIDERS=Object.freeze(["api888","vidancee","openpix","oairegbox","novai","lumenon","eveapis","vgenv","vibi","fal"]);
const isRetiredProvider=provider=>RETIRED_PROVIDERS.includes(String(provider||'').toLowerCase());
function activeAdminSettings(settings){
  return Object.fromEntries(Object.entries(settings).filter(([key])=>!isRetiredProvider(key)));
}
function activeProviderPatch(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return input;
  const prefix=/^(?:clear)?(?:aivid|argo(?:link)?|higgsfield|wxksai|dope|puream|huiqu|omnibiu|sluice|longai|vercel|smartaipi)/i;
  return Object.fromEntries(Object.entries(input).filter(([key])=>!prefix.test(key)));
}
function retiredAdminRoute(path){
  const key=/^\/admin\/([^/]+)(?:\/|$)/.exec(path)?.[1];
  if(!isRetiredProvider(key))return false;
  // Recovery for existing generations remains available to authorized admins.
  if(/^\/admin\/(?:aivid|huiqu)\/generations\/[0-9a-f-]{36}\/(?:reconcile|deliver-video|cancel|delete)$/i.test(path))return false;
  return true;
}
function retiredPublicRoute(path){
  return /^\/(?:aivid-(?:interactive|live|native|windows)-studio|rdp-studio)(?:\/|$)/.test(path)||
    /^\/api\/(?:aivid-native|aivid-tab-share|aivid-live-studio|windows-studio|rdp-studio)(?:\/|$)/.test(path);
}
function safelyUnsent(row){
  return Boolean(row&&(isRetiredProvider(row.provider)||(row.provider==='novai'&&!['exclusive_video_sv47','cinema_video_sv4'].includes(row.model)))&&row.status==='queued'&&!row.refunded_at&&!row.provider_operation&&!row.provider_job_id);
}
async function refundRetiredQueued(db,refund){
  const [rows]=await db.execute(`SELECT id FROM generations WHERE (provider IN (${RETIRED_PROVIDERS.map(()=>'?').join(',')}) OR (provider='novai' AND model NOT IN ('exclusive_video_sv47','cinema_video_sv4')))
    AND status='queued' AND refunded_at IS NULL AND provider_operation IS NULL AND NULLIF(provider_job_id,'') IS NULL LIMIT 50`,RETIRED_PROVIDERS);
  for(const row of rows)await refund(row.id,'failed','This generation source was retired. Credits were refunded.',null,{when:safelyUnsent});
}
module.exports={RETIRED_PROVIDERS,ACTIVE_PROVIDERS,isRetiredProvider,activeAdminSettings,activeProviderPatch,retiredAdminRoute,retiredPublicRoute,safelyUnsent,refundRetiredQueued};
