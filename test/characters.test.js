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
