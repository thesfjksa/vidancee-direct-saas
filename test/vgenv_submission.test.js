const test = require('node:test');
const assert = require('node:assert/strict');
const { VgenvClient } = require('../src/provider/vgenv.js');

const args = { model:'origin', tier:'fast', duration:10, resolution:'480p', aspectRatio:'16:9', prompt:'A quiet lake', idempotencyKey:'same-key' };

test('Origin submission retries a 503 with the same request and key', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    calls.push({url, body:options.body, key:options.headers['Idempotency-Key']});
    return calls.length === 1 ? Response.json({code:'UNAVAILABLE',message:'Try later'},{status:503}) : Response.json({id:'job-1',status:'queued'},{status:202});
  });
  const result = await new VgenvClient({apiKey:'test'}).generateVideo(args);
  assert.equal(result.id,'job-1');
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[0].url,'https://api.vgenv.com/v3/videos');
});
test('Origin unsupported configuration does not retry or change model', async t => {
  let calls=0;
  t.mock.method(globalThis,'fetch',async () => {
    calls++;
    return Response.json({code:'NATIVE_CONFIGURATION_UNSUPPORTED',message:['Invalid model configuration']},{status:422});
  });
  await assert.rejects(new VgenvClient({apiKey:'test'}).generateVideo(args), e => e.code==='NATIVE_CONFIGURATION_UNSUPPORTED' && !e.videoSubmissionUncertain);
  assert.equal(calls,1);
});
test('Origin connection loss remains unconfirmed rather than a definite rejection', async t => {
  t.mock.method(globalThis,'fetch',async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(new VgenvClient({apiKey:'test'}).generateVideo(args), e => e.videoSubmissionUncertain===true);
});

test('Origin quote checks the exact V3 payload without creating a task', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    calls.push({url,body:JSON.parse(options.body)});
    return Response.json({price:{currency:'USD',amount_micros:23000}});
  });
  const client = new VgenvClient({apiKey:'test'});
  const quote = await client.quoteVideo(args);
  assert.equal(quote.price,0.023);
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://api.vgenv.com/v3/videos/quote');
  assert.deepEqual(calls[0].body,client.videoPayload(args).body);
});

test('inline H3 image bytes use detected format rather than mobile MIME label', () => {
  const {referenceImageDataUrl}=require('../src/provider/vgenv.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP3sAAAAASUVORK5CYII=','base64');
  assert.equal(referenceImageDataUrl(png),'data:image/png;base64,'+png.toString('base64'));
  assert.throws(()=>referenceImageDataUrl(Buffer.from('not an image')), {code:'REFERENCE_IMAGE_FORMAT_UNSUPPORTED'});
  assert.throws(()=>referenceImageDataUrl(Buffer.alloc(5*1024*1024+1)), {code:'INPUT_IMAGE_TOO_LARGE'});
});
test('new Origin image jobs use stored bytes for both quote and creation',async t=>{
  const {GenerationWorker}=require('../src/worker_admin_settings.js');
  const worker=new GenerationWorker();t.after(()=>worker.stop());
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP3sAAAAASUVORK5CYII=','base64');
  const calls=[];
  worker.vgenv={quoteVideo:async p=>{calls.push(p);return {price:0.023,currency:'USD'};},generateVideo:async p=>{calls.push(p);return {id:'remote',price:0.023,currency:'USD'};}};
  const db={execute:async(sql)=>{
    if(sql.startsWith('SELECT position_index,mime_type,image_data'))return [[{position_index:0,mime_type:'image/jpeg',image_data:png}]];
    if(sql.includes('FROM generation_media'))return [[]];
    if(sql.includes("status='submitted'"))return [{affectedRows:1}];
    throw new Error('Unexpected SQL '+sql);
  }};
  const job={id:'inline-job',model:'minimax_h3_origin',mode:'image-to-video',duration:10,resolution:'480p',aspect_ratio:'9:16',prompt:'A lake',generation_options:JSON.stringify({vgenvImageTransport:'inline-v1',clientDevice:'mobile'})};
  await worker.submitVgenv(db,job,1);
  assert.equal(calls.length,2);
  assert.equal(calls[0].referenceImageUrls[0],'data:image/png;base64,'+png.toString('base64'));
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(calls[1].duration,10);
  assert.equal(calls[1].idempotencyKey,'mehroz-inline-job');
});
