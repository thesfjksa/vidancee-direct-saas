'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {activateOmniBiu}=require('../src/omnibiu_activation');
const {keyFingerprint}=require('../src/provider/omnibiu');
test('single activation re-enables verified models, publishes them and never invokes paid tests',async()=>{
 const writes=[],enabled=[],key='fixture',m={id:1,publicModelId:'newmodel_sd25_relay',label:'Relay',available:true,ready:true,enabled:false,omnibiu:{credential:keyFingerprint(key),verifiedAt:Date.now()}};
 const deps={read:async()=>key,write:async(...v)=>writes.push(v),discover:async()=>[],sync:async()=>[m,{id:2,publicModelId:'newmodel_magi2',available:true,ready:false}],enable:async id=>{enabled.push(id);return {...m,enabled:true};},catalog:async()=>({video:[{id:m.publicModelId,label:m.label}]})};
 const result=await activateOmniBiu(true,deps);
 assert.deepEqual(enabled,[1]);assert.deepEqual(writes,[['omnibiu_models_visible','true'],['omnibiu_enabled','true']]);assert.deepEqual(result.customerModels,[{id:m.publicModelId,label:m.label}]);assert.equal(result.models[1].ready,false);
});
test('no ready models still keeps refresh enabled, explicit disable turns source off',async()=>{
 const writes=[],deps={read:async()=> 'key',write:async(...v)=>writes.push(v),discover:async()=>[],sync:async()=>[],catalog:async()=>({video:[]})};
 assert.equal((await activateOmniBiu(true,deps)).enabled,true);assert.deepEqual((await activateOmniBiu(false,deps)).customerModels,[]);assert.deepEqual(writes.at(-1),['omnibiu_enabled','false']);
});

test('customer refresh replaces only published models and preserves other model objects',()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8'),start=html.indexOf('function publishedVideoModels('),end=html.indexOf('\nlet newModelsRead=',start),context={};
 vm.createContext(context);vm.runInContext(html.slice(start,end),context);
 const old=[{id:'other',label:'Other'}],next=[{id:'newmodel_sd25_relay',label:'Relay'}],updated=context.publishedVideoModels(old,next);
 assert.equal(updated.length,2);assert.equal(updated[1],old[0]);assert.equal(context.publishedVideoModels(updated,next),updated);assert.equal(context.publishedVideoModels(updated,[])[0],old[0]);
});
