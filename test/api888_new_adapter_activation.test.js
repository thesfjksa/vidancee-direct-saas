'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const db=require('../src/db.js');
const {api888MediaModels,quoteApi888,LISTED_API888_MODELS}=require('../src/api888_models.js');
const {Api888Client}=require('../src/provider/api888.js');

const retired=['wan30-720p','seedance2.0mini-720p-wool','gpt-image-2.6','W3-C1'];
const prices=[4,.4,6.3];
const expressions=['tier("base",(4))','tier("base",0.40)','tier("base",(6.30))'];
const catalog={data:[...LISTED_API888_MODELS,...retired].map(id=>({id})),pricing:{
 success:true,group_ratio:{default:1},data:LISTED_API888_MODELS.map((model_name,i)=>({
  model_name,model_price:prices[i],billing_expr:expressions[i],
  enable_groups:['default'],quota_type:1,billing_mode:'tiered_expr',
 })),
}};
function toRow(record,i){
 return {id:i+1,provider:'api888',provider_model_id:record.providerModelId,public_model_id:record.publicModelId,
  label:record.label,media_type:record.mediaType,options_json:record.options,enabled:1,available:1};
}

test('imports and exposes only the three selected 888API video IDs, including when old saved rows are still enabled',async t=>{
 const getPool=db.getPool,records=api888MediaModels(catalog),rows=records.map(toRow),writes=[];
 const conn={
  beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
  execute:async(sql,args)=>{writes.push({sql,args});return [{affectedRows:1}];},
 };
 db.getPool=()=>({
  getConnection:async()=>conn,query:async()=>[rows],
  execute:async(sql,args)=>{
   if(sql.startsWith('UPDATE')){
    assert.deepEqual(args.slice(3),LISTED_API888_MODELS);
    return [{affectedRows:0}];
   }
   return [rows.filter(row=>row.public_model_id===args[1]&&row.media_type===args[2])];
  },
 });
 delete require.cache[require.resolve('../src/provider_models.js')];
 t.after(()=>{db.getPool=getPool;delete require.cache[require.resolve('../src/provider_models.js')];});
 const {syncProviderModels,listProviderModels,publicProviderCatalog,getProviderModelByPublicId,setProviderModelEnabled}=require('../src/provider_models.js');
 await syncProviderModels('api888',records);
 assert.deepEqual(writes[0].args,['api888']);
 const inserts=writes.filter(x=>x.sql.startsWith('INSERT'));
 assert.deepEqual(inserts.map(x=>x.args[1]),LISTED_API888_MODELS);
 for(const {sql} of inserts)assert.doesNotMatch(sql.split('ON DUPLICATE KEY UPDATE')[1],/enabled\s*=/);
 assert.deepEqual((await listProviderModels('api888')).map(row=>row.providerModelId),LISTED_API888_MODELS);
 const publicCatalog=await publicProviderCatalog('api888');
 assert.deepEqual(publicCatalog.video.map(row=>row.id),records.slice(0,3).map(row=>row.publicModelId));
 assert.deepEqual(publicCatalog.image,[]);
 for(const record of records.slice(3)){
  assert.equal(await getProviderModelByPublicId('api888',record.publicModelId,record.mediaType),null);
 }
 await assert.rejects(setProviderModelEnabled('api888',rows[3].id,true),{statusCode:404});
 assert.equal((await getProviderModelByPublicId('api888','api888_w3_c1','video')).ready,true);
});

test('selected 888API models accept the actual published constant prices and Wan C1 sends the documented fields',async()=>{
 const client=new Api888Client();
 client.models=async()=>({data:[{id:'w3-c1'}]});
 client.pricing=async()=>catalog.pricing;
 assert.equal((await client.catalog()).pricing,catalog.pricing);
 for(const [i,record] of api888MediaModels(catalog).slice(0,3).entries()){
  const model={...record.options,providerModelId:record.providerModelId};
  assert.equal(model.adapterSupported,true);
  assert.equal(quoteApi888(model,{duration:5}).sourceCny,prices[i]);
  assert.equal(quoteApi888(model,{duration:15}).sourceCny,prices[i]);
  if(record.providerModelId!=='w3-c1')continue;
  assert.equal(model.defaultResolution,'1080p');
  assert.equal(model.durations[0],5);
  assert.equal(model.durations.at(-1),30);
  assert.deepEqual(model.aspectRatios,['16:9']);
  assert.deepEqual([model.referenceCapabilities.image.max,model.referenceCapabilities.video.max,model.referenceCapabilities.audio.max],[10,3,3]);
  const root='https://media.example.test/';
  const refs=[['image/png','ref.png'],['video/mp4','ref.mp4'],['audio/mpeg','ref.mp3']].map(([mimeType,file])=>({mimeType,url:root+file}));
  assert.deepEqual(client.videoBody(model,{duration:5,prompt:'A test'},refs),{
   model:'w3-c1',prompt:'A test',seconds:'5',resolution:'1080p',ratio:'16:9',size:'1920x1080',
   images:[root+'ref.png'],videos:[root+'ref.mp4'],audios:[root+'ref.mp3'],
  });
 }
});
