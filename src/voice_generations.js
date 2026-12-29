'use strict';
const { hideVendors } = require('./vendor_names.js');

const crypto=require('node:crypto');
const {getPool}=require('./db.js');
const {getPlanProfile}=require('./plans.js');
const {roundCredits,applyPriceRate,priceRate,voiceCreditsPerPkr,vibiToCustomerCredits,VIBI_CREDITS_PER_PKR}=require('./billing.js');

function serializeVoiceGeneration(row){
  let params={};try{params=JSON.parse(row.provider_meta||'{}');}catch{}
  return {
    id:row.id,
    media_type:'audio',
    mode:row.mode,
    model:row.model,
    prompt:row.prompt,
    status:row.status,
    credits_cost:Number(row.credits_cost),
    error_message:hideVendors(row.error_message),
    created_at:row.created_at,
    submitted_at:row.submitted_at,
    started_at:row.started_at,
    completed_at:row.completed_at,
    refunded_at:row.refunded_at,
    has_audio:Boolean(row.output_url),
    audio_url:row.output_url?'/api/voice-generations/'+row.id+'/media':null,
    output_kind:params.outputKind==='video'?'video':'audio',
  };
}

async function createVoiceGenerationForUser(userId,input,options={}){
  const text=String(input.text||input.prompt||'').trim();
  if(!text){
    const error=new Error('Text is required.');error.statusCode=400;throw error;
  }
  if(text.length>50000){
    const error=new Error('Text is too long.');error.statusCode=400;throw error;
  }

  let cost=roundCredits(Number(options.costOverride));
  if(!Number.isFinite(cost)||cost<0){
    const error=new Error('Voice generation cost is unavailable.');error.statusCode=502;throw error;
  }

  const provider=String(options.provider||'aitoolsflow').slice(0,40);
  const model=String(options.model||input.model||'voice_multilingual').slice(0,80);
  const params={...(options.providerParams||{})};
  const providerCost=Number(options.providerCost);
  const providerCostValue=Number.isFinite(providerCost)&&providerCost>=0?providerCost:null;
  const providerCostUnit=providerCostValue==null?null:String(options.providerCostUnit||'credits').slice(0,20);
  const id=crypto.randomUUID();

  const db=getPool();
  const conn=await db.getConnection();
  try{
    await conn.beginTransaction();
    const [users]=await conn.execute(
      'SELECT id,credits,status,plan_code,price_rate FROM users WHERE id=? FOR UPDATE',
      [userId]
    );
    const user=users[0];
    if(!user||user.status!=='active'){
      const error=new Error('User account is unavailable.');error.statusCode=403;throw error;
    }
    if(options.studioRequest){
      const replay=await require('./voice_studio_store').findReplay(conn,userId,options.studioRequest);
      if(replay){await conn.commit();return serializeVoiceGeneration(replay);}
    }
    const replay=await require('./customer_api_store.js').beginRequest(conn,userId,options.apiRequest);
    if(replay){await conn.commit();return serializeVoiceGeneration(replay);}
    if(provider==='vibi'){
      if(providerCostValue===null)throw Object.assign(new Error('Voice source pricing is unavailable.'),{statusCode:503});
      const basis=voiceCreditsPerPkr(user);
      cost=vibiToCustomerCredits(providerCostValue,basis);
      params.billingPolicy='vibi-at-cost-v1';params.sourceCreditsPerPkr=VIBI_CREDITS_PER_PKR;params.customerCreditsPerPkr=basis;
    }else cost=applyPriceRate(cost,priceRate(user));
    if(options.expectedCost!==undefined&&(!Number.isFinite(Number(options.expectedCost))||Math.abs(Number(options.expectedCost)-cost)>.01))throw Object.assign(new Error('The voice price has changed. Start generation again.'),{statusCode:409});
    params.billingRate=provider==='vibi'?1:priceRate(user);
    if(Number(user.credits)<cost){
      const error=new Error('Not enough credits.');error.statusCode=402;throw error;
    }

    const planProfile=getPlanProfile(user.plan_code);
    const [[activeRow]]=await conn.execute(
      "SELECT COUNT(*) AS total FROM generations WHERE user_id=? AND status IN ('queued','submitting','submitted','processing')",
      [userId]
    );
    if(Number(activeRow?.total||0)>=planProfile.concurrency){
      const error=new Error(
        planProfile.code
          ? planProfile.name+' allows up to '+planProfile.concurrency+' simultaneous generations.'
          : 'Choose a plan to run more than one generation at a time.'
      );
      error.statusCode=429;throw error;
    }

    await conn.execute(
      `INSERT INTO generations
       (id,user_id,provider,media_type,queue_priority,mode,model,duration,resolution,aspect_ratio,prompt,status,credits_cost,provider_cost,provider_cost_unit,provider_meta)
       VALUES (?,?,?,'audio',?,?,?,0,NULL,'audio',?,'queued',?,?,?,?)`,
      [id,userId,provider,planProfile.queuePriority,options.mode||'text-to-speech',model,text,cost,providerCostValue,providerCostUnit,JSON.stringify(params)]
    );
    if(options.inputFile){
      for(let offset=0,index=0;offset<options.inputFile.data.length;offset+=1024*1024,index++)await conn.execute('INSERT INTO voice_input_chunks (generation_id,position_index,input_data) VALUES (?,?,?)',[id,index,options.inputFile.data.subarray(offset,offset+1024*1024)]);
    }

    await conn.execute('UPDATE users SET credits=credits-? WHERE id=?',[cost,userId]);
    await conn.execute(
      `INSERT INTO credit_transactions (user_id,generation_id,amount,type,note,generation_provider,generation_model,generation_media_type)
       VALUES (?, ?, ?, 'generation_debit', ?, ?, ?, 'audio')`,
      [userId,id,-cost,'Reserved for voice generation',provider,model]
    );
    await require('./customer_api_store.js').completeRequest(conn,userId,options.apiRequest,id);
    if(options.studioRequest)await require('./voice_studio_store').saveRequest(conn,userId,options.studioRequest,{generationId:id});
    await conn.commit();
  }catch(error){
    await conn.rollback();throw error;
  }finally{
    conn.release();
  }

  const [rows]=await db.execute('SELECT * FROM generations WHERE id=?',[id]);
  return serializeVoiceGeneration(rows[0]);
}

async function listUserVoiceGenerations(userId,limit=60){
  const db=getPool();
  const safeLimit=Math.min(100,Math.max(1,Number(limit)||60));
  const [rows]=await db.query(
    "SELECT * FROM generations WHERE user_id=? AND media_type='audio' ORDER BY created_at DESC LIMIT "+safeLimit,
    [userId]
  );
  return rows.map(serializeVoiceGeneration);
}

async function getUserVoiceGeneration(userId,id){
  const db=getPool();
  const [rows]=await db.execute(
    "SELECT * FROM generations WHERE id=? AND user_id=? AND media_type='audio' LIMIT 1",
    [id,userId]
  );
  return rows[0]||null;
}

async function deleteUserVoiceGeneration(userId, generationId, { verify } = {}) {
  const db=getPool();
  const conn=await db.getConnection();
  try{
    await conn.beginTransaction();
    const [rows]=await conn.execute(
      "SELECT id,status,refunded_at FROM generations WHERE id=? AND user_id=? AND media_type='audio' FOR UPDATE",
      [generationId,userId]
    );
    const row=rows[0];
    if(!row){
      const error=new Error('Voice generation not found.');error.statusCode=404;throw error;
    }
    if(!['completed','failed','submit_error'].includes(String(row.status))){
      const error=new Error('This voice generation is still in progress and cannot be deleted yet.');
      error.statusCode=409;throw error;
    }
    if(row.status==='submit_error'&&!row.refunded_at){const error=new Error('This unconfirmed voice submission needs support review before it can be deleted.');error.statusCode=409;throw error;}
    if (verify) await verify(conn, generationId);

    await require('./credit_attribution.js').detachGenerationCredits(conn,generationId,userId);
    await conn.execute(
      "DELETE FROM generations WHERE id=? AND user_id=? AND media_type='audio'",
      [generationId,userId]
    );
    await conn.commit();
    return true;
  }catch(error){
    await conn.rollback();throw error;
  }finally{
    conn.release();
  }
}

module.exports={
  serializeVoiceGeneration,
  createVoiceGenerationForUser,
  listUserVoiceGenerations,
  getUserVoiceGeneration,
  deleteUserVoiceGeneration,
};

