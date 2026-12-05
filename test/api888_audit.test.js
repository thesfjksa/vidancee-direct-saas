'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {auditApi888Import}=require('../src/api888_audit.js');

const [wan,mini,full]=['w3-c1','seedance2.0mini-480p-wool','sd2.5-720p-full'];
const live=(...ids)=>({data:ids.map(id=>({id}))});
const row=(providerModelId,fields={})=>({providerModelId,mediaType:'video',available:true,enabled:true,adapterSupported:true,ready:true,...fields});

test('audit ignores excluded models and checks only exact selected IDs',()=>{
 const input=live(wan,mini,full,'wan30-720p','gpt-image-2.6',mini);
 const stored=[row(wan),row(mini),row(full),row('gpt-image-2.6',{mediaType:'image'}),row('wan30-720p')];
 const before=JSON.stringify({input,stored});
 const result=auditApi888Import(input,stored);
 assert.equal(result.ok,true);
 assert.equal(result.summary.upstreamReturned,3);
 assert.equal(result.summary.upstreamExcluded,2);
 assert.equal(result.summary.storedTotal,3);
 assert.equal(result.summary.enabledReadyVideo,3);
 assert.equal(result.summary.enabledReadyImage,0);
 assert.deepEqual(result.selectedModels.map(x=>x.id),[wan,mini,full]);
 assert.ok(result.selectedModels.every(x=>x.state==='ready_for_enabled_customer'));
 assert.equal(JSON.stringify({input,stored}),before);
});

test('audit distinguishes missing access, missing imports, old availability and Admin switches',()=>{
 const result=auditApi888Import(live(wan,full,'seedance2.0mini-720p-wool'),[row(full,{enabled:false}),row(mini)]);
 assert.equal(result.ok,false);
 assert.deepEqual(result.missing,[wan]);
 assert.deepEqual(result.stale,[mini]);
 assert.deepEqual(result.selectedModels.map(x=>x.state),['not_imported_into_cmmtools','not_returned_by_888api','disabled_in_admin']);

 const issue=auditApi888Import(live(mini,full),[row(mini,{mediaType:'image'}),row(full,{available:false})]);
 assert.deepEqual(issue.notMarkedAvailable,[full]);
 assert.deepEqual(issue.mediaTypeMismatches,[{id:mini,upstreamClassifiedAs:'video',storedAs:'image'}]);
});

test('audit rejects a malformed provider response and distinguishes a key with no selected models',()=>{
 assert.throws(()=>auditApi888Import({data:[]},[]),/no recognized media models/i);
 assert.throws(()=>auditApi888Import({data:'invalid'},[]),/no model list/i);
 const result=auditApi888Import(live('wan30-720p'));
 assert.equal(result.summary.upstreamReturned,0);
 assert.equal(result.summary.upstreamExcluded,1);
 assert.ok(result.selectedModels.every(x=>x.state==='not_returned_by_888api'));
});
