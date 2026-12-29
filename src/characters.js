'use strict';
const crypto=require('node:crypto');
const {getPool,ensureSchemaTable}=require('./db');
const PRESET_ALIASES=new Set(['rayyan','zara','maya','kenji']);
const LIMIT=20;
const MEDIA={
  portrait:{max:20*1024*1024,types:['image/jpeg','image/png','image/webp'],field:'images'},
  voice:{max:2*1024*1024,types:['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave','audio/vnd.wave'],field:'audios'},
  motion:{max:6*1024*1024,types:['video/mp4'],field:'videos'}
};
const SCHEMA=`CREATE TABLE IF NOT EXISTS user_characters (
 id CHAR(36) NOT NULL,
 user_id BIGINT UNSIGNED NOT NULL,
 name VARCHAR(80) NOT NULL,
 alias VARCHAR(32) NOT NULL,
 appearance VARCHAR(1500) NOT NULL,
 voice_description VARCHAR(700) NOT NULL,
 movement VARCHAR(700) NOT NULL,
 portrait_type VARCHAR(40) NOT NULL,
 portrait_data MEDIUMBLOB NOT NULL,
 voice_type VARCHAR(40) NULL,
 voice_data MEDIUMBLOB NULL,
 motion_type VARCHAR(40) NULL,
 motion_data MEDIUMBLOB NULL,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(id),
 UNIQUE KEY uq_user_character_alias (user_id,alias),
 CONSTRAINT fk_user_character_owner FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;
const SELECT='id,name,alias,appearance,voice_description,movement,portrait_type,voice_type,motion_type,created_at';
let schemaReady;
async function database(){
 const db=getPool();
 if(!schemaReady)schemaReady=ensureSchemaTable(db,SCHEMA).catch(error=>{schemaReady=null;throw error});
 await schemaReady;
 return db;
}
function fail(message,statusCode=400){const e=new Error(message);e.statusCode=statusCode;throw e}
function cleanText(value,max,label,required=false){
 if(typeof value!=='string')value='';
 value=value.trim();
 if((required&&!value)||value.length>max)fail(label+' must be '+(required?'1–':'at most ')+max+' characters.');
 return value;
}
function validateMedia(item,kind,required=false){
 if(!item){if(required)fail('Add a portrait image.');return null}
 const spec=MEDIA[kind],b=item.data,t=String(item.mimeType||'').toLowerCase();
 if(!Buffer.isBuffer(b)||b.length<12||b.length>spec.max||!spec.types.includes(t))fail('Invalid '+kind+' file or file exceeds '+spec.max/1024/1024+' MB.');
 const ascii=(start,end)=>b.subarray(start,end).toString('ascii');
 const png=b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
 const jpeg=b[0]===255&&b[1]===216&&b[2]===255;
 const webp=ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP';
 const wav=ascii(0,4)==='RIFF'&&ascii(8,12)==='WAVE';
 const mp3=ascii(0,3)==='ID3'||(b[0]===255&&(b[1]&224)===224);
 const mp4=ascii(4,8)==='ftyp';
 const valid=t==='image/png'?png:t==='image/jpeg'?jpeg:t==='image/webp'?webp:t==='video/mp4'?mp4:t.includes('wav')?wav:mp3;
 if(!valid)fail('File contents do not match the '+kind+' format.');
 return {type:t.includes('wav')?'audio/wav':t==='audio/mp3'?'audio/mpeg':t,data:b};
}
function normalize(body){
 const autoAlias=!body.alias;
 const name=cleanText(body.name,autoAlias?32:80,'First name',true);
 let alias=cleanText(body.alias,32,'Mention name').toLowerCase();
 if(autoAlias){
  if(!/^[\p{L}][\p{L}\p{M}'’-]{0,31}$/u.test(name))fail('Enter just one first name using Latin letters.');
  alias=name.normalize('NFKD').replace(/[^a-z]/gi,'').toLowerCase();
  if(!alias)fail('Enter a first name using Latin letters.');
 }else if(!/^[a-z][a-z0-9_]{1,31}$/.test(alias)||/^(image|video|audio)\d+$/.test(alias)||PRESET_ALIASES.has(alias))fail('Choose a unique mention name with 2–32 letters, numbers or underscores, beginning with a letter. Built-in names are reserved.');
 const appearance=cleanText(body.appearance,1500,'Appearance');
 const voice=cleanText(body.voiceDescription,700,'Voice description'),movement=cleanText(body.movement,700,'Movement');
 for(const spec of Object.values(MEDIA))if(!Array.isArray(body[spec.field])||body[spec.field].length>1)fail('Upload one file per reference type.');
 return {name,alias,autoAlias,appearance,voice,movement,portrait:validateMedia(body.images[0],'portrait',true),audio:validateMedia(body.audios[0],'voice'),motion:validateMedia(body.videos[0],'motion')};
}
function serialize(r){
 const base='/api/characters/'+r.id;
 return {id:r.id,name:r.name,alias:r.alias,appearance:r.appearance,voiceDescription:r.voice_description,movement:r.movement,portrait:base+'/portrait',voice:r.voice_type?base+'/voice':null,motion:r.motion_type?base+'/motion':null,createdAt:r.created_at};
}
async function list(userId){
 const db=await database();const [rows]=await db.execute('SELECT '+SELECT+' FROM user_characters WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT '+LIMIT,[userId]);
 return rows.map(serialize);
}
function availableAlias(base,taken){
 const unavailable=new Set([...PRESET_ALIASES,...taken.map(a=>a.toLowerCase())]);
 let candidate=base,n=2;
 while(candidate.length<2||unavailable.has(candidate)||/^(image|video|audio)\d+$/.test(candidate)){
  const suffix=(/^(image|video|audio)$/.test(base)?'_':'')+String(n++);candidate=base.slice(0,32-suffix.length)+suffix;
 }
 return candidate;
}
// MEDIUMBLOB and the generation pipeline must not receive a 20 MB original.
async function compactPortrait(portrait){
 if(portrait.data.length<=4*1024*1024)return portrait;
 try{
  const sharp=require('sharp');
  for(const edge of [2400,1800,1200]){
   const data=await sharp(portrait.data,{limitInputPixels:100000000}).autoOrient().resize({width:edge,height:edge,fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).webp({quality:90}).toBuffer();
   if(data.length<=4*1024*1024)return {type:'image/webp',data};
  }
 }catch(e){fail('The portrait could not be optimized. Try a smaller image.');}
 fail('The portrait could not be optimized. Try a smaller image.');
}
async function create(userId,body){
 const p=normalize(body);p.portrait=await compactPortrait(p.portrait);
 const id=crypto.randomUUID(),db=await database(),conn=await db.getConnection();
 try{
  await conn.beginTransaction();
  await conn.execute('SELECT id FROM users WHERE id=? FOR UPDATE',[userId]);
  const [rows]=await conn.execute('SELECT COUNT(*) AS n FROM user_characters WHERE user_id=?',[userId]);
  if(Number(rows[0].n)>=LIMIT)fail('You can save up to '+LIMIT+' characters. Delete one before creating another.',409);
  if(p.autoAlias){
   const [existing]=await conn.execute('SELECT alias FROM user_characters WHERE user_id=?',[userId]);
   p.alias=availableAlias(p.alias,existing.map(row=>row.alias));
  }
  await conn.execute('INSERT INTO user_characters (id,user_id,name,alias,appearance,voice_description,movement,portrait_type,portrait_data,voice_type,voice_data,motion_type,motion_data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',[id,userId,p.name,p.alias,p.appearance,p.voice,p.movement,p.portrait.type,p.portrait.data,p.audio?.type||null,p.audio?.data||null,p.motion?.type||null,p.motion?.data||null]);
  const [saved]=await conn.execute('SELECT '+SELECT+' FROM user_characters WHERE user_id=? AND id=?',[userId,id]);
  await conn.commit();return serialize(saved[0]);
 }catch(e){await conn.rollback();if(e.code==='ER_DUP_ENTRY')fail('This mention name is already in use.',409);throw e}finally{conn.release()}
}
async function remove(userId,id){
 const db=await database();const [r]=await db.execute('DELETE FROM user_characters WHERE user_id=? AND id=?',[userId,id]);return r.affectedRows>0;
}
async function media(userId,id,kind){
 if(!Object.hasOwn(MEDIA,kind))return null;
 const db=await database();const [r]=await db.execute('SELECT '+kind+'_type AS type,'+kind+'_data AS data FROM user_characters WHERE user_id=? AND id=?',[userId,id]);
 return r[0]?.data?r[0]:null;
}
module.exports={list,create,remove,media,normalize,serialize,availableAlias,compactPortrait};
