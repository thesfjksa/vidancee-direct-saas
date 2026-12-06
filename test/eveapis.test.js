'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {modelRows,eveQuote,evePayload,freshEveModel}=require('../src/eveapis_models');
const {EveApisClient}=require('../src/provider/eveapis');
const {EveApisQueue}=require('../src/eveapis_queue');
const {serializeProviderModel}=require('../src/provider_models');

const KEY='eve-test-key';
const pricingRow=(id,billing_expr)=>({
  model_name:id,billing_mode:'tiered_expr',billing_expr,enable_groups:['default'],
  supported_endpoint_types:['openai_video'],
});
const pricing={success:true,group_ratio:{default:1},data:[
  pricingRow('seedance_2_0_mini','tier("video", u("videos") * 0.0684931506849315)'),
  pricingRow('seedance-2-5-flash-second-line-l','u("resolution") == "480p" ? tier("480p", u("seconds") * 0.019863013698630137) : tier("720p", u("seconds") * 0.03561643835616438)'),
  pricingRow('wan-3.0','u("resolution") == "480p" ? tier("480p", u("videos") * 0.34246575342465753) : tier("720p", u("videos") * 0.41095890410958904)'),
  pricingRow('wan3-second','u("resolution") == "480P" ? tier("480P", u("seconds") * 0.02054794520547945) : u("resolution") == "720P" ? tier("720P", u("seconds") * 0.027397260273972602) : tier("1080P", u("seconds") * 0.047945205479452055)'),
]};
const account={data:pricing.data.map(m=>({id:m.model_name}))};
const models=modelRows(account,pricing,KEY).map(row=>serializeProviderModel({
  provider:'eveapis',provider_model_id:row.providerModelId,public_model_id:row.publicModelId,
  media_type:row.mediaType,label:row.label,enabled:1,available:1,options_json:JSON.stringify(row.options),
}));
const find=id=>models.find(model=>model.providerModelId===id);
const image={data:Buffer.from('image'),mimeType:'image/png'};
const videoSeconds=seconds=>{
  const data=Buffer.alloc(28);
  data.write('mvhd',4);
  data.writeUInt32BE(1000,20);
  data.writeUInt32BE(seconds*1000,24);
  return {data,mimeType:'video/mp4'};
};

test('EveAPIs only imports routes returned by the saved account with supported public rates',()=>{
  const mini=account.data[0];
  assert.deepEqual(modelRows({data:[mini]},pricing,KEY).map(row=>row.publicModelId),['final_seedance_2_0_mini']);
  const unknown=pricingRow(mini.id,'tier("video", u("videos") * 0.0684931506849315 + u("tokens"))');
  assert.deepEqual(modelRows({data:[mini]},{...pricing,data:[unknown]},KEY),[]);
  assert.deepEqual(modelRows(account,{...pricing,group_ratio:{default:2}},KEY),[]);
  assert.equal(freshEveModel(find(mini.id),KEY),true);
  assert.equal(freshEveModel(find(mini.id),'another-key'),false);
  assert.equal(freshEveModel(find(mini.id),KEY,Date.now()+21*60000),false);
});

test('EveAPIs quotes match clips, output seconds and billed reference seconds',()=>{
  const mini=find('seedance_2_0_mini');
  const flash=find('seedance-2-5-flash-second-line-l');
  const wan=find('wan3-second');
  assert.equal(eveQuote(mini,{duration:15,resolution:'720p'}).cost,480);
  assert.equal(eveQuote(flash,{duration:5,resolution:'480p'}).sourceCny,0.725);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',videos:[videoSeconds(3.1)]}).sourceCny,3.15);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]},{forQuote:true}).sourceCny,3.15);
  assert.equal(eveQuote(wan,{duration:5,resolution:'1080p',previewVideoSeconds:[3.1]}).sourceCny,1.75);
  assert.throws(()=>eveQuote(wan,{duration:25,videos:[videoSeconds(6)]}),/combined/);
  assert.throws(()=>eveQuote(mini,{duration:15,videos:[videoSeconds(3)]}),/Unsupported video/);
  assert.throws(()=>eveQuote(find('wan-3.0'),{duration:3,images:[image],referenceOrder:[{role:'end_image'}]}),/start frame/);
});

test('EveAPIs keeps signed assets, field style and frame roles specific to the model',()=>{
  const flash=find('seedance-2-5-flash-second-line-l');
  const wan=find('wan-3.0');
  const url='https://cmmtools.example/provider-media/abc/0?sig=fixture';
  const options={duration:5,resolution:'720p',aspectRatio:'9:16',prompt:'A sunrise'};
  assert.deepEqual(evePayload(flash,options,[{mimeType:'image/png',url}]),{
    model:'seedance-2-5-flash-second-line-l',seconds:5,resolution:'720p',aspect_ratio:'9:16',prompt:'A sunrise',
    reference_assets:[{media_type:'image',url,role:'reference'}],
  });
  assert.equal(evePayload(wan,options,[{mimeType:'image/png',url,role:'start_image'}]).first_frame_image,url);
  assert.deepEqual(evePayload(wan,options,[{mimeType:'image/png',url}]).reference_images,[url]);
  assert.throws(()=>evePayload(wan,options,[{mimeType:'image/png',url:'http://cmmtools.example/a.png'}]),/HTTPS/);
});

test('the EveAPIs client limits bearer auth to its own gateway',async()=>{
  const calls=[];
  const fetchImpl=async(url,opts)=>{
    calls.push([url,opts]);
    if(url.endsWith('/api/pricing'))return Response.json(pricing);
    if(url.endsWith('/v1/models'))return Response.json(account);
    if(url.endsWith('/content'))return Response.redirect('https://storage.example/video.mp4',302);
    return Response.json({id:'task_123',status:'queued'});
  };
  const client=new EveApisClient({apiKey:KEY,fetchImpl,openVideo:async(url,opts)=>{
    assert.equal(url,'https://storage.example/video.mp4');
    assert.equal(opts.Authorization,undefined);
    return {body:'stream'};
  }});
  assert.equal((await client.catalog()).length,4);
  await client.submit({model:'wan-3.0'});
  await client.status('task_123');
  assert.deepEqual(await client.content('task_123',1024),{body:'stream'});
  assert.equal(calls.find(([url])=>url.endsWith('/api/pricing'))[1].headers.Authorization,undefined);
  assert.deepEqual(calls.filter(([,opts])=>opts.method==='POST').map(([url,opts])=>[url,opts.redirect]),[['https://api.eveapis.com/v1/videos','error']]);
  assert.throws(()=>client.status('../other'),/Invalid video task/);
});

test('the EveAPIs queue persists the original receipt, stages delivery and holds ambiguous starts',async()=>{
  const model=find('wan-3.0');
  const options=eveQuote(model,{duration:4,resolution:'480p'});
  const job={id:'job',model:model.publicModelId,media_type:'video',prompt:'A sunrise',
    generation_options:JSON.stringify({...options,model}),provider_cost:options.sourceCny};
  const writes=[],refunded=[],events=[];
  const db={execute:async(sql,params)=>{writes.push({sql,params});return [{affectedRows:1}];}};
  const queue=new EveApisQueue({
    getModel:async()=>model,getSettings:async()=>({eveapisEnabled:true,eveapisApiKey:KEY}),
    refund:async(...args)=>refunded.push(args),
    stage:async(body)=>{assert.equal(body,'video-stream');return {cleanup:async()=>events.push('cleanup')};},
  });
  queue.references=async()=>[];
  queue.complete=async()=>events.push('completed');
  const client={apiKey:KEY,submit:async payload=>{
    assert.equal(payload.model,'wan-3.0');
    assert.match(writes[0].sql,/SET provider_operation/);
    return {id:'task_123'};
  },status:async id=>({id,status:'completed'}),content:async id=>{
    assert.equal(id,'task_123');
    return {body:'video-stream',contentLength:null};
  }};
  await queue.submit(db,job,client);
  assert.equal(writes[1].params[0],'task_123');
  const accepted={...job,provider_job_id:'task_123',provider_operation:writes[0].params[0]};
  await queue.pollJob(db,client,accepted);
  assert.deepEqual(events,['completed','cleanup']);
  await queue.pollJob(db,{...client,status:async id=>({id,status:'failed'})},accepted);
  assert.equal(refunded.length,1);
  let ambiguousPosts=0;
  await queue.submit(db,job,{...client,submit:async()=>{ambiguousPosts++;throw new Error('reset');}});
  assert.equal(ambiguousPosts,1);
  assert.equal(writes.at(-1).params[0],null);
  assert.match(writes.at(-1).params[1],/original video submission/);
  assert.equal(refunded.length,1);
  await assert.rejects(queue.pollJob(db,{...client,status:async()=>({id:'another-task',status:'completed'})},accepted),/did not match/);
});
