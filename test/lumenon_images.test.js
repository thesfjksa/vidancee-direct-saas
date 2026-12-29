'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog,order,start}=require('../src/lumenon_images');
const {LumenonQueue}=require('../src/lumenon_queue');
const s={lumenonEnabled:true,lumenonApiKey:'test-images',lumenonUsdPerCredit:0.03};
const access={lumenon:true};
const options=['5_5','5_0','5_0_pro'].map(v=>({model:'dance_image_'+v,resolution:'2k',duration:0,price:70,in_stock:true}));
const png=Buffer.from('89504e470d0a1a0a','hex');
const ref={mimeType:'image/png',data:png};

test('all eleven images use supported routes and provider-specific options',async t=>{
  const calls=[];
  t.mock.method(global,'fetch',async(url,opts)=>{
    if(url.endsWith('/options'))return Response.json({options});
    calls.push({url,...opts});
    return Response.json({id:'task'});
  });
  const rows=await catalog(s);
  assert.equal(rows.length,11);
  assert.doesNotMatch(JSON.stringify(rows),/lumenon|providerModelId|dance_image|test-images/);
  for(const row of rows){
    const {model,quote}=await order(access,s,{model:row.id,prompt:'Blue sky'});
    assert.ok(quote.cost>0);
    await start(s.lumenonApiKey,model,{...quote,prompt:'Blue sky'},model.family==='dance'?[]:[ref]);
    const {url,body,headers}=calls.at(-1);
    if(model.family==='dance'){
      assert.ok(url.endsWith('/dance/images'));
      assert.equal(JSON.parse(body).resolution,'2k');
      assert.equal(quote.sourceUsd,0.021);
    }else{
      assert.equal(headers['Content-Type'],undefined);
      assert.equal(body.get('model'),model.providerModelId);
      assert.equal(body.get('reference_images').size,png.length);
      if(model.family==='veo'){
        assert.ok(url.endsWith('/veo/create-image'));
        assert.equal(body.get('aspect_ratio'),'IMAGE_ASPECT_RATIO_SQUARE');
        assert.equal(body.has('upscale_resolution'),false);
      }else{
        assert.ok(url.endsWith('/gt-mage/create-image'));
        assert.equal(body.get('n'),'1');
        assert.equal(body.get('quality'),quote.quality);
      }
    }
  }
});
test('prices include references, enforce conditional caps, reject unavailable sizes and private access',async t=>{
  const settings={...s,lumenonApiKey:'limits'};
  t.mock.method(global,'fetch',async()=>Response.json({options:[{...options[0],in_stock:false}]}));
  const rows=await catalog(settings);
  assert.equal(rows.length,8);
  const body={model:rows.find(m=>m.label==='GTMage 2.6 Flare').id,quality:'high',imageSize:'2K',images:[ref]};
  assert.equal((await order(access,settings,body)).quote.sourceUsd,105*0.03/100);
  await assert.rejects(order(access,settings,{...body,imageSize:'4K'}),/up to 0/);
  await assert.rejects(order(access,settings,{...body,imageSize:'8K'}),/resolution/);
  await assert.rejects(order({},settings,body),/unavailable/);
});
test('worker checks prices, persists the receipt, polls without replaying, completes or refunds',async t=>{
  let posts=0,status='completed',receipt;
  t.mock.method(global,'fetch',async(url,opts)=>{
    if(url.endsWith('/options'))return Response.json({options});
    if(url.endsWith('/veo/create-image')){posts++;return Response.json({id:'task'});}
    if(url.endsWith('/veo/tasks/task'))return Response.json({status,file_urls:['https://files.lumenon.ai/result.png']});
    assert.equal(url,'https://files.lumenon.ai/result.png');
    assert.equal(opts.headers,undefined);
    return new Response(png);
  });
  const body={model:(await catalog(s))[0].id,prompt:'Blue sky'};
  const {model,quote}=await order(access,s,body);
  const job={...body,media_type:'image',id:'local',generation_options:JSON.stringify({...quote,model:{providerModelId:model.providerModelId}})};
  const db={execute:async(sql,args)=>{if(sql.startsWith('SELECT'))return [[]];receipt=args;}};
  const queue=new LumenonQueue();
  queue.getSettings=async()=>({...s,lumenonUsdPerCredit:0.04});
  await assert.rejects(queue.submit(db,job,s.lumenonApiKey),/price changed/);
  queue.getSettings=async()=>s;
  await queue.submit(db,job,s.lumenonApiKey);
  assert.deepEqual(receipt,['task','local']);
  job.provider_job_id=receipt[0];
  queue.complete=async(db,job,result)=>result.mimeType;
  queue.refund=async(id,state,message)=>message;
  assert.equal(await queue.pollJob(db,s.lumenonApiKey,job),'image/png');
  status='failed';
  assert.match(await queue.pollJob(db,s.lumenonApiKey,job),/Credits were refunded/);
  assert.equal(posts,1);
});
test('an image with a durable receipt resumes polling after a worker restart',async()=>{
  const queue=new LumenonQueue();
  await queue.recoverInterrupted({query:async sql=>{
    assert.match(sql,/media_type='image' AND status='processing' AND provider_job_id IS NULL/);
    return [[]];
  }});
  assert.match(queue.pollMediaSql(),/media_type='image' AND provider_job_id IS NOT NULL/);
});
