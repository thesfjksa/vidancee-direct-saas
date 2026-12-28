'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalize,serialize}=require('../src/characters');
const png={mimeType:'image/png',data:Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),Buffer.alloc(12)])};
const wav={mimeType:'audio/wav',data:Buffer.from('RIFF0000WAVE0000')};
const mp4={mimeType:'video/mp4',data:Buffer.from('0000ftypisom0000')};
const form={name:'Ayaan',alias:'Ayaan',appearance:'Dark hair, tall',voiceDescription:'Calm',movement:'Steady',images:[png],audios:[wav],videos:[mp4]};
test('normalizes a profile and preserves the reference bytes',()=>{
 const p=normalize(form);
 assert.equal(p.alias,'ayaan');assert.equal(p.name,'Ayaan');assert.deepEqual(p.portrait.data,png.data);
 assert.deepEqual(p.audio.data,wav.data);assert.deepEqual(p.motion.data,mp4.data);
});
test('rejects reserved mentions, invalid types, absent portrait and duplicate files',()=>{
 for(const alias of ['Rayyan','image1','@wrong','a','two words'])assert.throws(()=>normalize({...form,alias}),{statusCode:400});
 assert.throws(()=>normalize({...form,images:[]}),{statusCode:400});
 assert.throws(()=>normalize({...form,images:[png,png]}),{statusCode:400});
 assert.throws(()=>normalize({...form,images:[{mimeType:'image/png',data:Buffer.from('<html>invalid image</html>')}]}),{statusCode:400});
 assert.throws(()=>normalize({...form,audios:[{mimeType:'audio/wav',data:Buffer.alloc(2*1024*1024+1)}]}),{statusCode:400});
});
test('serializes only profile metadata and authenticated media paths',()=>{
 const row={id:'test-id',name:'Ayaan',alias:'ayaan',appearance:'Tall',voice_description:'Calm',movement:'Steady',portrait_type:'image/png',voice_type:'audio/wav',motion_type:null,portrait_data:png.data,user_id:7};
 const result=serialize(row);
 assert.equal(result.portrait,'/api/characters/test-id/portrait');assert.equal(result.voice,'/api/characters/test-id/voice');assert.equal(result.motion,null);assert(!Object.hasOwn(result,'portrait_data'));assert(!Object.hasOwn(result,'user_id'));
});

test('storage queries are owner-scoped for create, list, reference and deletion',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),crypto=require('node:crypto');
 const profiles=[];let locks=0;
 const execute=async(sql,args=[])=>{
  if(sql.startsWith('SELECT id FROM users')){assert.match(sql,/WHERE id=\? FOR UPDATE/);locks++;return [[{id:args[0]}]]}
  if(sql.startsWith('SELECT COUNT')){assert.match(sql,/WHERE user_id=\?/);return [[{n:profiles.filter(p=>p.user_id===args[0]).length}]]}
  if(sql.startsWith('INSERT INTO user_characters')){
   const keys=['id','user_id','name','alias','appearance','voice_description','movement','portrait_type','portrait_data','voice_type','voice_data','motion_type','motion_data'];
   profiles.push(Object.fromEntries(keys.map((k,i)=>[k,args[i]])));return [{affectedRows:1}];
  }
  if(sql.startsWith('SELECT')){
   assert.match(sql,/WHERE user_id=\?/);
   let rows=profiles.filter(p=>p.user_id===args[0]&&(args.length<2||p.id===args[1]));
   if(sql.includes(' AS type,')){const kind=sql.match(/SELECT (portrait|voice|motion)_type/)[1];rows=rows.map(p=>({type:p[kind+'_type'],data:p[kind+'_data']}))}
   return [rows];
  }
  if(sql.startsWith('DELETE')){
   assert.match(sql,/WHERE user_id=\? AND id=\?/);const i=profiles.findIndex(p=>p.user_id===args[0]&&p.id===args[1]);
   if(i<0)return [{affectedRows:0}];profiles.splice(i,1);return [{affectedRows:1}];
  }
  throw new Error('Unexpected query: '+sql);
 };
 const conn={execute,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}};
 const db={execute,getConnection:async()=>conn};
 const context={module:{exports:{}},Buffer,require:name=>name==='node:crypto'?crypto:{getPool:()=>db,ensureSchemaTable:async()=>{}}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../src/characters'),'utf8'),context);
 const api=context.module.exports;
 const a=await api.create(1,form);assert.equal(locks,1);
 assert.equal((await api.list(1)).length,1);assert.equal((await api.list(2)).length,0);
 assert.equal(await api.media(2,a.id,'portrait'),null);assert.equal((await api.media(1,a.id,'portrait')).data.length,png.data.length);
 assert.equal(await api.remove(2,a.id),false);assert.equal(await api.remove(1,a.id),true);
 assert.equal((await api.list(1)).length,0);
});
