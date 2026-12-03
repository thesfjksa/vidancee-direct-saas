'use strict';
const MAX_FAVORITES=500;
function parseFavorites(value){
  try{
    const list=typeof value==='string'?JSON.parse(value):value;
    return Array.isArray(list)?[...new Set(list.filter(validModelId))].slice(0,MAX_FAVORITES):[];
  }catch{return [];}
}
function validModelId(id){return typeof id==='string'&&id.length>0&&id.length<=100&&id===id.trim()&&!/[\x00-\x1f\x7f]/.test(id);}
const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
async function getFavorites(db,userId){
  const [[row]]=await db.execute('SELECT video_model_favorites FROM users WHERE id=?',[userId]);
  if(!row)throw fail(404,'Account not found.');
  return parseFavorites(row.video_model_favorites);
}
async function setFavorite(db,userId,modelId,favorite){
  if(!validModelId(modelId)||typeof favorite!=='boolean')throw fail(400,'Invalid model favorite.');
  const conn=await db.getConnection();
  try{
    await conn.beginTransaction();
    const [[row]]=await conn.execute('SELECT video_model_favorites FROM users WHERE id=? FOR UPDATE',[userId]);
    if(!row)throw fail(404,'Account not found.');
    const ids=new Set(parseFavorites(row.video_model_favorites));
    if(favorite&&!ids.has(modelId)&&ids.size>=MAX_FAVORITES)throw fail(400,'Favorite model limit reached.');
    if(favorite)ids.add(modelId);else ids.delete(modelId);
    const favorites=[...ids];
    await conn.execute('UPDATE users SET video_model_favorites=? WHERE id=?',[JSON.stringify(favorites),userId]);
    await conn.commit();return favorites;
  }catch(error){await conn.rollback();throw error;}finally{conn.release();}
}
module.exports={getFavorites,setFavorite,parseFavorites};
