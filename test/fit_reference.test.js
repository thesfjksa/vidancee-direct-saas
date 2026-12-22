'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {fitReference}=require('../src/fit_reference');
const {dimensions}=require('../src/image_canvas');
const {validateReferenceFiles}=require('../src/reference_limits');
const cap={minPixels:300,maxPixels:6000,maxAspectRatio:2.5,formats:['png','jpg','webp'],maxBytes:20000000};
const make=(width,height)=>sharp({create:{width,height,channels:3,background:'red'}});
test('Happy Wan accepts a small upload and validates the resized file before storage',async t=>{
  const {quote}=require('../src/lumenon');
  t.mock.method(global,'fetch',async()=>Response.json({options:[{model:'happywanx',duration:30,resolution:'720p',in_stock:true,price:600}]}));
  const file={mimeType:'image/png',data:await make(180,240).png().toBuffer()};
  const {model}=await quote({lumenonApiKey:'test',lumenonUsdPerCredit:.03,lumenonEnabled:true},
    {model:'dance_video_happywanx',resolution:'720p',duration:30,aspectRatio:'16:9',prompt:'sunrise',images:[file]});
  const caps=model.referenceCapabilities;
  assert.throws(()=>validateReferenceFiles(caps,{images:[file]}),/pixels/);
  const fitted=await fitReference(file,caps.image);
  assert.deepEqual(dimensions(fitted.data,file.mimeType),{width:300,height:400});
  validateReferenceFiles(caps,{images:[fitted]});
});
test('reused WebP scales down without changing source bytes or ID',async()=>{
  const data=await make(6600,3300).webp().toBuffer();
  const source={id:8,mime_type:'image/webp',image_data:data};
  const result=await fitReference(source,cap,true);
  assert.equal(result.id,8);
  assert.equal(source.image_data,data);
  assert.deepEqual(dimensions(result.image_data,source.mime_type),{width:6000,height:3000});
});
test('panoramas are padded with full image intact and oriented JPEGs rotate correctly',async()=>{
  const file={mimeType:'image/png',data:await make(1000,300).png().toBuffer()};
  const out=await fitReference(file,cap);
  assert.deepEqual(dimensions(out.data,file.mimeType),{width:1000,height:400});
  const raw=await sharp(out.data).raw().toBuffer();
  for(const y of [0,49,50,349,350,399])assert.equal(raw[y*3000],y>=50&&y<350?255:0);
  const jpeg=await make(100,200).withMetadata({orientation:6}).jpeg().toBuffer();
  const rotated=await fitReference({mimeType:'image/jpeg',data:jpeg},cap);
  assert.deepEqual(dimensions(rotated.data,rotated.mimeType),{width:600,height:300});
});
test('compliant files pass untouched, corrupt media and excessive sizes still fail',async()=>{
  const file={mimeType:'image/png',data:await make(750,300).png().toBuffer()};
  assert.equal(await fitReference(file,cap),file);
  await assert.rejects(fitReference(file,{...cap,maxBytes:16}),/MB/);
  await assert.rejects(fitReference({...file,data:Buffer.from('bad')},cap),/dimensions/);
});
