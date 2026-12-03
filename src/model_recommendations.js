'use strict';
const SETTING='recommended_video_models';
const valid=id=>typeof id==='string'&&id.length>0&&id.length<=190&&id===id.trim()&&!/[\x00-\x1f\x7f]/.test(id);
function parseRecommendations(raw){
  try{const ids=typeof raw==='string'?JSON.parse(raw):raw;return Array.isArray(ids)?[...new Set(ids.filter(valid))]:[];}catch{return [];}
}
function visibleRecommendations(ids,models){const allowed=new Set(models.map(m=>m.id));return ids.filter(id=>allowed.has(id));}
function validateRecommendations(ids,models,previous=[]){
  const allowed=new Set([...models.map(m=>m.id),...previous]);
  if(!Array.isArray(ids)||ids.length>1000||ids.some(id=>!valid(id)||!allowed.has(id)))
    throw Object.assign(new Error('Choose models from the current video catalog.'),{statusCode:400});
  return [...new Set(ids)];
}
module.exports={SETTING,parseRecommendations,visibleRecommendations,validateRecommendations};
