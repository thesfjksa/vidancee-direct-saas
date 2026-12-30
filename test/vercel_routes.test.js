const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {mediaModels}=require('../src/vercel_models.js');
const source=require('../src/provider/vercel_catalog.json');
const {describeFalImageModel}=require('../src/fal_images.js');

test('Only OpenPix images can be listed, quoted and reserved, while historical playback remains available',async t=>{
  process.env.PORT='0';process.env.HOST='127.0.0.1';process.env.WORKER_ENABLED='false';process.env.ADMIN_TOKEN='admin-test-only';process.env.WORKER_WAKE_URL='';
  process.env.APP_URL='https://studio.example.com';
  const users=new Map([1,2].map(id=>[id,{id,email:'user'+id+'@example.com',credits:50000,status:'active',plan_code:'pro',role:'user'}]));
  const values=new Map(),jobs=new Map(),outputs=new Map(),access=new Map(),transactions=[],references=[];
  const chosen=['google/gemini-nano-banana-2.1','google/veo-3.0-fast-generate-001','openai/gpt-image-2'];
  const modelRows=mediaModels(source).filter(m=>chosen.includes(m.providerModelId)).map((m,i)=>({id:i+1,provider:'vercel',provider_model_id:m.providerModelId,public_model_id:m.publicModelId,label:m.label,media_type:m.mediaType,options_json:JSON.stringify(m.options),enabled:1,available:1}));
  const editSchema={required:['prompt'],properties:{
    prompt:{type:'string'},aspect_ratio:{enum:['1:1','16:9']},image_urls:{type:'array',items:{type:'string'}},
  }};
  const falEdit=describeFalImageModel({
    endpoint_id:'fal-ai/nano-banana-2/edit',metadata:{display_name:'Nano Banana 2'},
    openapi:{paths:{'/':{post:{requestBody:{content:{'application/json':{schema:editSchema}}}}}}},
  },{unit_price:0.08,unit:'image',currency:'USD'});
  modelRows.push({id:4,provider:'falimg',provider_model_id:falEdit.providerModelId,public_model_id:falEdit.publicModelId,
    label:falEdit.label,media_type:'image',options_json:JSON.stringify(falEdit.options),enabled:1,available:1});
  const gptId='openai/gpt-image-2',gptEditId=gptId+'/edit';
  const gptProps={prompt:{type:'string'},image_size:{enum:['square_hd']},quality:{enum:['low','medium','high']}};
  const gptEntry=(endpoint_id,properties,required)=>({endpoint_id,openapi:{
    paths:{'/':{post:{requestBody:{content:{'application/json':{schema:{properties,required}}}}}}},
  }});
  const falGpt=describeFalImageModel(gptEntry(gptId,gptProps,['prompt']),null,
    gptEntry(gptEditId,{...gptProps,image_urls:{type:'array',items:{type:'string'}}},['prompt','image_urls']));
  modelRows.push({id:5,provider:'falimg',provider_model_id:falGpt.providerModelId,public_model_id:falGpt.publicModelId,
    label:falGpt.label,media_type:'image',options_json:JSON.stringify(falGpt.options),enabled:1,available:1});
  async function execute(sql,args=[]){
    sql=sql.replace(/ = \?/g,'=?').replace(/credits = credits - \?/g,'credits=credits-?');
    if(sql.startsWith('CREATE'))return [[]];
    if(sql.includes('GET_LOCK'))return [[{acquired:1}]];if(sql.includes('RELEASE_LOCK'))return [[]];
    if(sql.includes('COUNT(*)'))return [[{total:sql.includes('provider_models')?3:0}]];
    if(sql.includes('SELECT setting_key'))return [[...values.values()]];
    if(sql.includes('INSERT INTO app_settings')){values.set(args[0],{setting_key:args[0],setting_value:args[1],is_secret:args[2]});return [{affectedRows:1}];}
    if(sql.includes('DELETE FROM app_settings')){values.delete(args[0]);return [{affectedRows:1}];}
    if(sql.includes('FROM users WHERE id='))return [[users.get(Number(args[0]))].filter(Boolean)];
    if(sql.startsWith('SELECT provider,enabled'))return [access.get(args[0])||[]];
    if(sql.includes('FROM provider_models')){
      let rows=modelRows.filter(r=>r.provider===args[sql.includes('WHERE id=?')?1:0]||sql.includes("provider='vercel'"));
      if(sql.includes('public_model_id=?'))rows=rows.filter(r=>r.public_model_id===args[1]&&r.media_type===args[2]);
      if(sql.includes('WHERE id=?'))rows=rows.filter(r=>r.id===Number(args[0]));
      if(sql.includes('enabled=1'))rows=rows.filter(r=>r.enabled);if(sql.includes('available=1'))rows=rows.filter(r=>r.available);
      return [rows];
    }
    if(sql.startsWith('UPDATE provider_models SET price_override')){modelRows.find(r=>r.id===args[1]).price_override=args[0];return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE provider_models SET enabled')){const row=modelRows.find(r=>r.id===args[1]&&r.provider===args[2]);if(row)row.enabled=args[0];return [{affectedRows:row?1:0}];}
    if(sql.includes('INSERT INTO generations')){
      let row;
      if(sql.includes("'image'")){
        const [id,user_id,provider,queue_priority,mode,model,aspect_ratio,prompt,credits_cost,provider_cost,provider_cost_unit,image_quality,generation_options]=args;
        row={id,user_id,provider,queue_priority,mode,model,aspect_ratio,prompt,credits_cost,provider_cost,provider_cost_unit,image_quality,generation_options,media_type:'image'};
      }else{
        const [id,user_id,provider,queue_priority,mode,model,duration,resolution,aspect_ratio,prompt,credits_cost,provider_cost,provider_cost_unit,generation_options]=args;
        row={id,user_id,provider,queue_priority,mode,model,duration,resolution,aspect_ratio,prompt,credits_cost,provider_cost,provider_cost_unit,generation_options,media_type:'video'};
      }
      row.status='queued';jobs.set(row.id,row);return [{affectedRows:1}];
    }
    if(sql.includes('INSERT INTO credit_transactions')){transactions.push(args);return [{affectedRows:1}];}
    if(sql.startsWith('UPDATE users SET credits=credits-')){users.get(args[1]).credits-=args[0];return [{affectedRows:1}];}
    if(sql.includes('FROM generations WHERE id=')){const row=jobs.get(args[0]);return [[row].filter(r=>r&&(args.length<2||r.user_id===args[1]))];}
    if(sql.includes('FROM generation_video_outputs'))return [[outputs.get(args[0])].filter(Boolean)];
    if(sql.includes('FROM generation_video_chunks'))return [[{video_data:outputs.get(args[0]).bytes}]];
    if(sql.includes('INSERT INTO generation_images')){
      const [generation_id,position_index,filename,mime_type,image_data]=args;
      references.push({generation_id,position_index,filename,mime_type,image_data});return [{affectedRows:1}];
    }
    if(sql.includes('FROM generation_images'))return [references.filter(r=>r.generation_id===args[0]&&(args.length<2||r.position_index===args[1]))];
    throw new Error('Unexpected test SQL: '+sql);
  }
  const db={execute,query:execute,getConnection:async()=>({execute,query:execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}})};
  const dbModule=require('../src/db.js'),originalDb={...dbModule};
  Object.assign(dbModule,{getPool:()=>db,dbConfigured:()=>true,initDb:async()=>true});
  const auth=require('../src/auth.js'),originalAuth={...auth};
  auth.userFromRequest=async req=>users.get(Number(req.headers['x-test-user']));
  auth.requireUser=async req=>{const user=await auth.userFromRequest(req);if(!user)throw Object.assign(new Error('Authentication required.'),{statusCode:401});return user;};
  const provider=require('../src/provider/vercel.js');const originalCredits=provider.VercelGatewayClient.prototype.credits;
  provider.VercelGatewayClient.prototype.credits=async()=>({balance:'12.00',totalUsed:'3.00'});
  const server=require('../server.js');
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));Object.assign(dbModule,originalDb);Object.assign(auth,originalAuth);provider.VercelGatewayClient.prototype.credits=originalCredits;});
  if(!server.listening)await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  async function request(path,{admin=false,user=1,method='GET',body}={}){
    const r=await fetch(origin+path,{method,headers:{...(user?{'x-test-user':String(user)}:{}),...(admin?{'x-admin-token':'admin-test-only'}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:r.status,data:await r.json()};
  }
  assert.equal((await request('/admin/vercel/check',{method:'POST'})).status,401);
  assert.equal((await request('/api/model-cost',{method:'POST',user:null,body:{model:modelRows[0].public_model_id}})).status,401);
  values.set('vercel_api_key',{setting_key:'vercel_api_key',setting_value:'old-gateway-key',is_secret:0});
  values.set('vercel_enabled',{setting_key:'vercel_enabled',setting_value:'true',is_secret:0});
  access.set(1,[{provider:'vercel',enabled:2}]);
  const saved=await request('/admin/provider-settings',{admin:true,method:'POST',body:{vercelApiKey:'gateway-secret-only',vercelEnabled:true,vercelCustomerCreditsPerUsd:1000,allowProviderCharges:true}});
  assert.equal(saved.status,200);assert.equal(saved.data.settings.vercel,undefined);
  assert.doesNotMatch(JSON.stringify(saved),/gateway-secret-only|old-gateway-key/);
  assert.equal(values.get('vercel_api_key').setting_value,'old-gateway-key');
  const config=await request('/api/config');
  assert.equal(config.data.imagePricing.some(m=>m.id.startsWith('studio_gw_')),false);
  assert.equal(config.data.pricing.some(m=>m.id.startsWith('studio_gw_')),false);
  const nano=modelRows.find(m=>m.provider_model_id==='google/gemini-nano-banana-2.1');
  const input={model:nano.public_model_id,prompt:'A flower',aspectRatio:'4:5',imageSize:'2K'};
  assert.ok([400,403,404,503].includes((await request('/api/model-cost',{method:'POST',body:{...input,mediaType:'image'}})).status));
  assert.ok([400,403,503].includes((await request('/api/image-generations',{method:'POST',body:input})).status));
  const veo=modelRows.find(m=>m.provider_model_id==='google/veo-3.0-fast-generate-001');
  assert.ok([400,403,404,503].includes((await request('/api/generations',{method:'POST',body:{model:veo.public_model_id,prompt:'A sunrise',duration:8,resolution:'720p',aspectRatio:'16:9'}})).status));
  assert.equal(transactions.length,0);assert.equal(jobs.size,0);
  // A gateway video made before the change still plays.
  const videoId='6f9619ff-8b86-4011-b42d-00c04fc964ff';
  jobs.set(videoId,{id:videoId,user_id:1,provider:'vercel',model:veo.public_model_id,media_type:'video',status:'completed',output_url:'db:video',duration:8,aspect_ratio:'16:9',prompt:'A sunrise',credits_cost:1200});
  const bytes=Buffer.from('000000186674797069736f6d0000020069736f6d69736f32','hex');
  outputs.set(videoId,{byte_length:bytes.length,mime_type:'video/mp4',bytes});
  const mediaPath='/api/generations/'+videoId+'/media';
  const playback=await fetch(origin+mediaPath,{headers:{'x-test-user':'1',range:'bytes=4-7'}});assert.equal(playback.status,206);assert.deepEqual(Buffer.from(await playback.arrayBuffer()),bytes.subarray(4,8));
  assert.equal((await request(mediaPath,{user:2})).status,404);
  const gpt=modelRows.find(m=>m.provider_model_id==='openai/gpt-image-2');
  assert.equal((await request('/admin/vercel/models/'+gpt.id+'/price',{admin:true,method:'POST',body:{price:{low:0.01}}})).status,410);
  assert.equal((await request('/admin/provider-models/'+gpt.id,{admin:true,method:'POST',body:{provider:'vercel',enabled:true}})).status,410);
  assert.equal((await request('/admin/vercel/check',{admin:true,method:'POST'})).status,410);
  assert.equal((await request('/admin/users/1/providers',{admin:true,method:'POST',body:{providers:{vercel:true}}})).status,400);
  assert.equal(transactions.length,0);
  const falSettings=await request('/admin/provider-settings',{admin:true,method:'POST',body:{falApiKey:'fal-test-only',falEnabled:true}});
  assert.equal(falSettings.status,200);
  assert.deepEqual((await request('/api/config')).data.imagePricing,[]);
  assert.equal((await request('/admin/fal/images/sync',{method:'POST',admin:true,body:{background:true}})).status,410);
  for(const model of [falEdit.publicModelId,falGpt.publicModelId,'api888_gpt_image_2_1k','gpt_image_2_studio']){
    const body={model,prompt:'A mountain',aspectRatio:'1:1',mediaType:'image'};
    assert.equal((await request('/api/model-cost',{method:'POST',body})).status,403);
    assert.equal((await request('/api/image-generations',{method:'POST',body})).status,503);
  }
  assert.equal(transactions.length,0);
  const {groups,catalog}=require('../src/openpix_images');
  const key='mock-image-key',group=groups.gpt,id='gpt-image-2';
  const [r]=catalog({success:true,data:[{model_name:id,enable_groups:[group],group_model_prices:{[group]:0.008}}],
    image_routing:{[id]:{[group]:[{qualities:['high']}]}}},
    {[group]:{ids:new Set([id]),fingerprint:require('node:crypto').createHash('sha256').update(key).digest('hex')}},0.14);
  modelRows.push({id:6,provider:'openpix',provider_model_id:id,public_model_id:r.publicModelId,
    label:r.label,media_type:'image',options_json:JSON.stringify(r.options),enabled:1,available:1});
  const universal=await request('/admin/provider-settings',{admin:true,method:'POST',body:{
    openpixEnabled:true,openpixUniversalKey:key,openpixUsdPerCredit:0.14}});
  assert.equal(universal.data.settings.openpix.universalKeyConfigured,true);
  assert.deepEqual(universal.data.settings.openpix.configuredGroups,[]);
  assert.doesNotMatch(JSON.stringify(universal),/mock-image-key/);
  assert.deepEqual((await request('/api/config')).data.imagePricing.map(m=>m.id),[r.publicModelId]);
  const savedKeys=await request('/admin/provider-settings',{admin:true,method:'POST',body:{
    openpixEnabled:true,openpixImageKeys:{gpt:key},openpixUsdPerCredit:0.14}});
  assert.equal(savedKeys.status,200);
  assert.doesNotMatch(JSON.stringify(savedKeys),/mock-image-key/);
  // Keep Lumenon enabled for video and existing image receipts; never expose it for new image orders.
  const original=global.fetch;
  t.mock.method(global,'fetch',(url,opts)=>String(url).startsWith('https://lumenon.ai/')?Response.json({options:[]}):original(url,opts));
  const enabled=await request('/admin/provider-settings',{admin:true,method:'POST',body:{
    lumenonEnabled:true,lumenonApiKey:'mock-lumenon-key',lumenonUsdPerCredit:0.03}});
  assert.equal(enabled.status,200);
  const legacyRows=await require('../src/lumenon_images').catalog({lumenonEnabled:true,lumenonApiKey:'mock-lumenon-key',lumenonUsdPerCredit:0.03});
  assert.ok(legacyRows.length>0);
  const legacy={model:legacyRows[0].id,mediaType:'image',prompt:'Legacy',aspectRatio:'1:1'};
  assert.equal((await request('/api/model-cost',{method:'POST',body:legacy})).status,403);
  assert.equal((await request('/api/image-generations',{method:'POST',body:legacy})).status,503);
  assert.equal(transactions.length,0);
  const studio=(await request('/api/config')).data;
  assert.deepEqual(studio.imagePricing.map(m=>m.id),[r.publicModelId]);
  assert.deepEqual(studio.imagePricing[0].qualities,['high']);
  const editInput={model:r.publicModelId,prompt:'Change the background',aspectRatio:'16:9',quality:'low'};
  const editQuote=await request('/api/model-cost',{method:'POST',body:{...editInput,mediaType:'image'}});
  assert.equal(editQuote.status,200);
  const form=new FormData();
  for(const [key,value] of Object.entries(editInput))form.append(key,value);
  const refBytes=Buffer.from('89504e470d0a1a0a','hex');
  form.append('images',new Blob([refBytes],{type:'image/png'}),'reference.png');
  const editResponse=await fetch(origin+'/api/image-generations',{method:'POST',headers:{'x-test-user':'1'},body:form});
  assert.equal(editResponse.status,201);
  const savedEdit=(await editResponse.json()).generation;
  assert.equal(savedEdit.mode,'reference-to-image');
  assert.equal(savedEdit.credits_cost,editQuote.data.cost);
  assert.equal(transactions.length,1);
  assert.equal(jobs.get(savedEdit.id).provider,'openpix');
  assert.equal(jobs.get(savedEdit.id).image_quality,'high');
  const {OpenPixQueue}=require('../src/openpix_queue.js');
  const [reference]=await new OpenPixQueue().references(db,jobs.get(savedEdit.id));
  const url=new URL(reference.url);
  const refResponse=await fetch(origin+url.pathname+url.search);
  assert.equal(refResponse.status,200);
  assert.deepEqual(Buffer.from(await refResponse.arrayBuffer()),refBytes);
});
