'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {File}=require('node:buffer');
const html=fs.readFileSync(require('node:path').join(__dirname,'../public/index.html'),'utf8');
const start=html.indexOf('async function restoreVideoReferenceFiles(');
const end=html.indexOf('\nasync function reuseGeneration(',start);
function restoreWith(fetch){
  assert.ok(start>=0&&end>start);
  const ctx={fetch,File,AbortSignal};
  vm.runInNewContext(html.slice(start,end)+'\nthis.restore=restoreVideoReferenceFiles;',ctx);
  return ctx.restore;
}
test('video reuse restores ordered, independent image files through authenticated endpoints',async()=>{
  const calls=[];
  const restore=restoreWith(async(url,options)=>{
    calls.push([url,options.credentials,options.cache]);
    return {ok:true,blob:async()=>new Blob([url.endsWith('/7')?'first':'second'],{type:'image/png'})};
  });
  const files=await restore('source-id',[{id:7,filename:'a.png'},{id:3,filename:'b.png'}]);
  assert.equal(files[0].name,'a.png');
  assert.equal(await files[0].text(),'first');
  assert.equal(await files[1].text(),'second');
  assert.deepEqual(calls,[['/api/generations/source-id/reference-images/7','same-origin','no-store'],['/api/generations/source-id/reference-images/3','same-origin','no-store']]);
  assert.match(html,/restoreVideoReferenceFiles\(id,manual\)/);
  assert.match(html,/referenceItems=\[\.\.\.files\.map\(\(file,index\)=>freshReferenceItem\(file,defaultImageRole\(reuseCap,index\)\)\),\.\.\.referenceItems\.filter\(x=>x\.characterId\)\];\s*reusedReferenceGenerationId=null/);
});
test('missing or invalid references fail explicitly instead of silently submitting fewer images',async()=>{
  await assert.rejects(restoreWith(async()=>({ok:false}))('source',[{id:1}]),/no longer available/);
  await assert.rejects(restoreWith(async()=>({ok:true,blob:async()=>new Blob(['html'],{type:'text/html'})}))('source',[{id:1}]),/invalid/);
  await assert.rejects(restoreWith(async()=>{throw Error('unexpected request')})('source',[{id:-1}]),/Invalid saved/);
});
