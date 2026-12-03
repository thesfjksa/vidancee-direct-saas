'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseRecommendations,visibleRecommendations,validateRecommendations}=require('../src/model_recommendations');
test('recommendations persist by model ID and are restricted to each customer catalog',()=>{
  assert.deepEqual(parseRecommendations('["a","b","a",null]'),['a','b']);
  assert.deepEqual(visibleRecommendations(['a','b'],[{id:'b'}]),['b']);
  assert.deepEqual(validateRecommendations(['b','a','b'],[{id:'a'},{id:'b'}]),['b','a']);
  assert.deepEqual(validateRecommendations(['retired'],[],['retired']),['retired']);
  assert.throws(()=>validateRecommendations(['not-in-catalog'],[]),/current video catalog/);
  assert.deepEqual(validateRecommendations([],[]),[]);
});
