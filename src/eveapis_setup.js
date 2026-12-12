'use strict';

const {getPool}=require('./db');
const {getProviderSettings,setSettingValue}=require('./settings');
const {listProviderModels,syncProviderModels}=require('./provider_models');
const {EveApisClient}=require('./provider/eveapis');
const {MODELS,freshEveModel}=require('./eveapis_models');

function httpError(statusCode,message) {
  return Object.assign(new Error(message),{statusCode});
}

async function setupView(db=getPool(),diagnostics=[]) {
  const settings=await getProviderSettings(db);
  const models=await listProviderModels('eveapis',{db});
  return {
    configured:Boolean(settings.eveapisApiKey),enabled:settings.eveapisEnabled,
    models:MODELS.map(spec=>{
      const model=models.find(row=>row.providerModelId===spec.id);
      const ready=freshEveModel(model,settings.eveapisApiKey);
      return {id:spec.id,label:spec.label,ready,rates:ready?Object.fromEntries(Object.entries(model.eveapis.rates).filter(([name])=>!name.endsWith('-input'))):{},referenceRates:ready&&spec.happywanFixedRates?Object.fromEntries(spec.resolutions.map(r=>[r,model.eveapis.rates[r+'-input']])):{},billing:spec.billing,diagnostic:diagnostics.find(d=>d.id===spec.id)||null};
    }),
  };
}

async function updateEveSetup(input,{db=getPool(),clientFactory=args=>new EveApisClient(args)}={}) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw httpError(400,'Enter valid EveAPIs settings.');
  const initial=await getProviderSettings(db);
  if(input.apiKey!==undefined&&(typeof input.apiKey!=='string'||input.apiKey.length>512||/\s/.test(input.apiKey.trim())))
    throw httpError(400,'Enter a valid EveAPIs API key.');
  if(input.enabled!==undefined&&typeof input.enabled!=='boolean')
    throw httpError(400,'Choose whether to enable the models.');
  const key=input.clearKey===true?'':input.apiKey?.trim()||initial.eveapisApiKey;
  const changed=key!==initial.eveapisApiKey;
  const enabled=input.clearKey===true?false:input.enabled??(!changed&&initial.eveapisEnabled);
  if(enabled&&!key)throw httpError(400,'Save a default-group EveAPIs API key first.');

  let rows=null;
  const diagnostics=[];
  const disabling=initial.eveapisEnabled&&!enabled;
  if(key&&(enabled||changed||(!disabling&&input.refresh===true))) {
    try { rows=await clientFactory({apiKey:key}).catalog({onDiagnostic:d=>diagnostics.push(d)}); }
    catch(error) { throw httpError(502,'EveAPIs catalog check failed'+(error.providerStatus?' (HTTP '+error.providerStatus+')':'')+'.'); }
    if(enabled&&rows.length===0)throw httpError(409,'This key has no Seedance or Wan routes with a supported price.');
  }

  await withCatalogLock(db,async conn=>{
    const current=await getProviderSettings(conn);
    if(current.eveapisApiKey!==initial.eveapisApiKey||current.eveapisEnabled!==initial.eveapisEnabled)
      throw httpError(409,'EveAPIs settings changed. Reload and try again.');
    if(changed) {
      const [[active]]=await conn.execute("SELECT 1 AS active FROM generations WHERE provider='eveapis' AND status IN ('queued','submitting','submitted','processing') AND refunded_at IS NULL LIMIT 1");
      if(active)throw httpError(409,'Keep the current key until its active EveAPIs jobs are resolved.');
      await setSettingValue('eveapis_api_key',key,{secret:true,db:conn});
    }
    if(rows)await syncProviderModels('eveapis',rows,conn);
    await setSettingValue('eveapis_enabled',String(enabled),{db:conn});
  });
  return setupView(db,diagnostics);
}

async function refreshEveModels(db,client) {
  const rows=await client.catalog();
  await withCatalogLock(db,async conn=>{
    const settings=await getProviderSettings(conn);
    if(settings.eveapisEnabled&&settings.eveapisApiKey===client.apiKey)
      await syncProviderModels('eveapis',rows,conn);
  });
}

async function withCatalogLock(db,callback) {
  const conn=await db.getConnection();
  let locked=false;
  try {
    const [[lock]]=await conn.query("SELECT GET_LOCK('cmm_eveapis_queue',5) AS acquired");
    locked=Number(lock?.acquired)===1;
    if(!locked)throw httpError(503,'The catalog is busy. Try again.');
    await conn.beginTransaction();
    try { await callback(conn);await conn.commit(); }
    catch(error) { await conn.rollback();throw error; }
  } finally {
    try { if(locked)await conn.query("SELECT RELEASE_LOCK('cmm_eveapis_queue')"); }
    finally { conn.release(); }
  }
}

module.exports={setupView,updateEveSetup,refreshEveModels};
