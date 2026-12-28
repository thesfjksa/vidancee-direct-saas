'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {validateReferenceFiles}=require('../src/reference_limits');
const {validateReferences}=require('../src/vercel_models');
const clip=fs.readFileSync(require.resolve('./fixtures/reference-40s.mp4'));
const {trimMp4}=require('../src/mp4_trim');

test('all declared provider limits reject excessive counts, file sizes, formats and reference durations',()=>{
 for(const provider of ['vercel','argolink','api888','falimg','wxksai','puream','huiqu','openpix','omnibiu','eveapis']){
  const model={provider,mediaType:'video',referenceCapabilities:{textOnly:true,totalMax:3,
   image:{supported:true,max:2,min:0,maxBytes:5,formats:['jpg']},
   video:{supported:true,max:2,min:0,maxBytes:10*1024*1024,formats:['mp4'],maxTotalSeconds:15},
   audio:{supported:false,max:0,min:0}}};
  const image={mimeType:'image/jpeg',data:Buffer.alloc(4)};
  assert.throws(()=>validateReferences(model,{images:[image,image,image]}),/too many/i,provider);
  assert.throws(()=>validateReferenceFiles(model.referenceCapabilities,{images:[{...image,data:Buffer.alloc(6)}]}),/5|MB/,provider);
  assert.throws(()=>validateReferenceFiles(model.referenceCapabilities,{images:[{...image,mimeType:'image/png'}]}),/format/,provider);
  assert.throws(()=>validateReferenceFiles(model.referenceCapabilities,{videos:[{mimeType:'video/mp4',data:clip}]}),/15 seconds in total/,provider);
  const short={mimeType:'video/mp4',data:trimMp4(clip,8).data};
  assert.throws(()=>validateReferenceFiles(model.referenceCapabilities,{videos:[short,short]}),/15 seconds in total/,provider);
  assert.doesNotThrow(()=>validateReferenceFiles(model.referenceCapabilities,{images:[image],videos:[short]}));
 }
});

test('unreadable constrained media is rejected instead of bypassing duration checks',()=>{
 const caps={video:{minSeconds:2,maxSeconds:15}};
 assert.throws(()=>validateReferenceFiles(caps,{videos:[{mimeType:'video/mp4',data:Buffer.from('bad media')}]}),/Cannot verify/);
 assert.throws(()=>validateReferenceFiles(caps,{videos:[{mimeType:'video/mp4',data:clip}]}),/at most 15 seconds/);
});

test('client blocks stale sixteen-image selections before uploads for every model capability',async()=>{
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
 const a=html.indexOf('const referenceDurationCache='),b=html.indexOf('let videoSubmissionInFlight=',a);
 const fields={resolution:{value:'720p'},duration:{value:'30'},ratio:{value:'16:9'}};
 const caps={textOnly:true,totalMax:20,image:{supported:true,max:10,min:0,roles:['image_references']},video:{supported:true,max:5,min:0},audio:{supported:true,max:5,min:0}};
 const ctx=vm.createContext({WeakMap,Error,Number,String,Set,Map,currentVideoModel:()=>({}),normalizedClientCapabilities:()=>caps,
   $:id=>fields[id],referenceItems:Array.from({length:16},()=>({role:'image_references'})),videoReferenceItems:[],audioReferenceItems:[]});
 vm.runInContext(html.slice(a,b),ctx);
 await assert.rejects(ctx.validateClientReferenceSelection(),/at most 10 image references/);
 ctx.referenceItems=ctx.referenceItems.slice(0,10);
 await ctx.validateClientReferenceSelection();
 caps.image.maxBytes=2;
 ctx.referenceItems=[{file:{size:3,type:'image/jpeg'},role:'image_references'}];
 await assert.rejects(ctx.validateClientReferenceSelection(),/MB or smaller/);
});

test('prompt limits block both video and image requests while preserving valid text',()=>{
 const html=fs.readFileSync(require.resolve('../public/index.html'),'utf8'),a=html.indexOf('function prepareGenerationPrompt(kind){'),b=html.indexOf('async function createImageGeneration()',a);
 const field={value:'abcdef'};
 const ctx=vm.createContext({$:()=>field,currentVideoModel:()=>({promptMaxChars:5}),currentImageModel:()=>({promptMaxChars:5})});
 vm.runInContext(fs.readFileSync(require.resolve('../public/characters.js'),'utf8'),ctx);
 vm.runInContext(html.slice(a,b),ctx);
 for(const kind of ['video','image'])assert.throws(()=>ctx.prepareGenerationPrompt(kind),/at most 5/);
 field.value=' abc ';
 assert.equal(ctx.prepareGenerationPrompt('video'),' abc ');
});
