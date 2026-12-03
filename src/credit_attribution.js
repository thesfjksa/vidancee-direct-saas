'use strict';

// Store only accounting metadata; no prompt, files or user-visible provider data.
const columns={generation_provider:'VARCHAR(40)',generation_model:'VARCHAR(80)',generation_media_type:'VARCHAR(20)'};
async function ensureCreditAttribution(db){
  for(const [name,type] of Object.entries(columns)){
    const [found]=await db.query('SHOW COLUMNS FROM credit_transactions LIKE ?',[name]);
    if(!found.length){
      try{await db.query('ALTER TABLE credit_transactions ADD COLUMN '+name+' '+type+' NULL');}
      catch(error){if(error.code!=='ER_DUP_FIELDNAME')throw error;}
    }
  }
  // Only linked rows can be recovered reliably. Safe to rerun after a deploy.
  await db.execute(`UPDATE credit_transactions t JOIN generations g ON g.id=t.generation_id AND g.user_id=t.user_id
    SET t.generation_provider=g.provider,t.generation_model=g.model,t.generation_media_type=g.media_type
    WHERE t.type IN ('generation_debit','generation_refund')
      AND (t.generation_provider IS NULL OR t.generation_model IS NULL OR t.generation_media_type IS NULL)`);
}

// Called inside the existing deletion transaction, while the generation is locked.
// Snapshot the final provider/model (including failovers) and detach in one statement.
async function detachGenerationCredits(conn,generationId,userId){
  await conn.execute(`UPDATE credit_transactions t JOIN generations g ON g.id=t.generation_id AND g.user_id=t.user_id
    SET t.generation_provider=g.provider,t.generation_model=g.model,t.generation_media_type=g.media_type,t.generation_id=NULL
    WHERE t.generation_id=? AND t.user_id=?`,[generationId,userId]);
}
module.exports={ensureCreditAttribution,detachGenerationCredits};
