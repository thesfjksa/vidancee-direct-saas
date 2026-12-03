'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {getFavorites,setFavorite,parseFavorites}=require('../src/model_favorites');
test('favorites are account scoped, idempotent and stored by stable model ID',async()=>{
  const data=new Map([[1,null],[2,'["other"]']]);
  const query=async(sql,args)=>{
    if(sql.startsWith('SELECT'))return [[{video_model_favorites:data.get(args[0])}]];
    assert.match(sql,/WHERE id=\?/);data.set(args[1],args[0]);return [{affectedRows:1}];
  };
  const conn={execute:query,beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){}};
  const db={execute:query,getConnection:async()=>conn};
  assert.deepEqual(await setFavorite(db,1,'latest_123',true),['latest_123']);
  assert.deepEqual(await setFavorite(db,1,'latest_123',true),['latest_123']);
  assert.deepEqual(await getFavorites(db,2),['other']);
  assert.deepEqual(await setFavorite(db,1,'minimax_h3',true),['latest_123','minimax_h3']);
  assert.deepEqual(await setFavorite(db,1,'latest_123',false),['minimax_h3']);
  await assert.rejects(setFavorite(db,1,'bad\n',true),/Invalid/);
  await assert.rejects(setFavorite(db,1,'valid','true'),/Invalid/);
  assert.deepEqual(parseFavorites('["a","a",null,"b"]'),['a','b']);
});
