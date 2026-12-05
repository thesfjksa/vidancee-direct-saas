'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {MODELS,quotePoints,buildPayload,validateReferences}=require('../src/omnibiu_catalog');
const {OmniBiuClient}=require('../src/provider/omnibiu');
test('four reviewed models, exact duration and points schedule',()=>{
 assert.deepEqual(MODELS.map(m=>m.id),['sd20-fast-900','sd25-stable','sd25-n','magi2']);
 assert.equal(quotePoints('sd20-fast-900','720p',15),147);
 assert.equal(quotePoints('sd25-stable','4K',30),1150);
 assert.equal(quotePoints('sd25-n','1080p',30),1260);
 assert.equal(quotePoints('magi2','1080p',5),300);
 assert.throws(()=>quotePoints('magi2','1080p',4));
 assert.throws(()=>quotePoints('sd25-n','8k',5));
 assert.equal(MODELS[3].documentedAvailable,false);
});
test('reference mode, readiness and price cap',()=>{
 const options={duration:5,resolution:'720p',aspectRatio:'9:16',prompt:'Ocean waves'};
 assert.equal(buildPayload('sd20-fast-900',options).generate_audio,true);
 assert.throws(()=>buildPayload('magi2',{...options,resolution:'1080p'}));
 assert.throws(()=>validateReferences('sd25-n',[{kind:'audio'}]));
 assert.throws(()=>validateReferences('sd25-n',[{kind:'video',seconds:16}]));
 assert.throws(()=>buildPayload('sd25-n',options,[{kind:'image',id:'i',status:'processing'}]));
 const p=buildPayload('sd25-n',options,[{kind:'image',id:'i',status:'ready'},{kind:'audio',id:'a',status:'ready'}]);
 assert.equal(p.mode,'reference_to_video');assert.deepEqual(p.material_ids,['i','a']);assert.equal(p.max_points,150);
});
test('model-scoped routes, bearer, idempotency and no automatic replay',async()=>{
 const calls=[];const c=new OmniBiuClient({apiKey:'test-only',fetchImpl:async(url,opts)=>{calls.push({url,opts});return new Response(JSON.stringify({id:'job_1',status:'queued'}),{status:200});}});
 const p=buildPayload('sd25-n',{duration:5,resolution:'720p',aspectRatio:'9:16',prompt:'Ocean'});
 await c.submit('sd25-n',p,'original_1');await c.task('sd25-n','job_1');
 assert.equal(calls[0].url,'https://www.omnibiu.com/api/public/v1/sd25-n/generations');
 assert.equal(calls[0].opts.headers['Idempotency-Key'],'original_1');
 assert.equal(calls[0].opts.headers.Authorization,'Bearer test-only');
 assert.deepEqual(JSON.parse(calls[0].opts.body),p);
 assert.equal(calls[1].url,'https://www.omnibiu.com/api/public/v1/sd25-n/tasks/job_1');
 assert.throws(()=>c.task('sd25-n','../secret'));
 let attempts=0;const failed=new OmniBiuClient({apiKey:'test-only',fetchImpl:async()=>{attempts++;return new Response('temporary',{status:503});}});
 await assert.rejects(failed.submit('sd25-n',p,'original_1'),e=>e.providerStatus===503);assert.equal(attempts,1);
});
