'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {probe,probeBinaries,probeCloneSample,probeVoiceSource}=require('../src/voice_probe');
const bundled=require('@ffprobe-installer/ffprobe').path;
test('voice uploads use packaged FFprobe when the configured/system binary cannot launch',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'voice-probe-test-'));
 try{
  assert.ok(probeBinaries().includes(bundled));
  for(const ext of ['mp3','wav']){
   const file=path.join(dir,'sample.'+ext);
   execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=12',file]);
   const info=await probe({data:await fs.readFile(file)},{binaries:[path.join(dir,'missing-ffprobe'),bundled]});
   assert.equal(info.video,false);
   assert.ok(info.duration>=10&&info.duration<13);
  }
  await assert.rejects(probe({data:Buffer.from('not audio')},{binaries:[bundled]}),{statusCode:400});
  await assert.rejects(probe({data:Buffer.from('not audio')},{binaries:[path.join(dir,'missing-ffprobe')]}),{statusCode:503});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('real MP3 and WAV clone samples validate without an executable',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'voice-clone-probe-test-'));
 try{
  for(const [ext,mimeType] of [['mp3','audio/mpeg'],['wav','audio/wav']]){
   const file=path.join(dir,'sample.'+ext);
   const encoding=ext==='mp3'?['-q:a','4']:[];
   execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=12',...encoding,file]);
   const data=await fs.readFile(file);
   const info=await probeCloneSample({data,mimeType},{binaries:[]});
   assert.equal(info.video,false);
   assert.ok(Math.abs(info.duration-12)<.2);
   if(ext==='wav')await assert.rejects(probeCloneSample({data,mimeType:'audio/mpeg'},{binaries:[]}),{statusCode:400});
  }
  await assert.rejects(probeCloneSample({data:Buffer.from('not audio'),mimeType:'audio/mpeg'},{binaries:[]}),{statusCode:400});
  await assert.rejects(probeCloneSample({data:Buffer.from('unsupported'),mimeType:'audio/ogg'},{binaries:[]}),{statusCode:503});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});

test('MP3 clone upload queues only a valid sample when the web host cannot launch FFprobe',async()=>{
 const {Readable}=require('node:stream');
 const {createVoiceStudio}=require('../src/voice_studio');
 const sample=duration=>execFileSync(process.env.FFMPEG_PATH||'ffmpeg',[
  '-v','error','-f','lavfi','-i','sine=frequency=440:duration='+duration,'-f','mp3','pipe:1',
 ]);
 const valid=sample(12),short=sample(2),boundary='clone-probe-boundary';
 const makeRequest=(audio)=>{
  const fields={voice_name:'Test voice',requestKey:'test-request-1',language_tag:'English'};
  const parts=Object.entries(fields).map(([name,value])=>'--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"\r\n\r\n'+value+'\r\n');
  const header='--'+boundary+'\r\nContent-Disposition: form-data; name="file"; filename="sample.mp3"\r\nContent-Type: application/octet-stream\r\n\r\n';
  const req=Readable.from(Buffer.concat([Buffer.from(parts.join('')+header),audio,Buffer.from('\r\n--'+boundary+'--\r\n')]));
  req.method='POST';
  req.headers={'content-type':'multipart/form-data; boundary='+boundary,'x-cmm-voice':'1',origin:'https://cmmtools.site'};
  return req;
 };
 let queued=0,woken=0,checkedLanguages=0,reply,savedReceipt;
 const connection={beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release() {},
  async execute(sql,args){
   if(sql.startsWith('SELECT credits'))return [[{credits:10,status:'active'}]];
   if(sql.startsWith('SELECT * FROM voice_studio_requests'))return [savedReceipt?[savedReceipt]:[]];
   if(sql.startsWith('SELECT id,voice_name,status'))return [[{id:123,voice_name:'Test voice',status:'queued'}]];
   if(sql.startsWith('INSERT INTO user_voice_clones')){
    assert.deepEqual(args.at(-1),valid);
    assert.equal(args.at(-2),'audio/mpeg');
    queued++;
    return [{insertId:123}];
   }
   assert.match(sql,/INSERT INTO voice_studio_requests/);
   savedReceipt={request_hash:args[2],clone_id:args[4]};
   return [{affectedRows:1}];
  },
 };
 const key='12345678-1234-1234-1234-123456789abc',removed=[];
 const {collectDirectUploads}=require('../src/direct_uploads');
 const studio=createVoiceStudio({
  requireDatabase(){},requireUser:async()=>({id:7}),origin:'https://cmmtools.site',
  db:()=>({getConnection:async()=>connection}),access:async()=>({vibi:true}),
  settings:async()=>({vibiApiKey:'test-key',vibiEnabled:true,allowProviderCharges:true}),
  client:()=>({getLanguages:async()=>{checkedLanguages++;return [{code:'English'}];}}),
  readJson:async req=>req.body,
  collectDirectUploads:(body,userId)=>collectDirectUploads(body,userId,{
   store:{head:async()=>({size:valid.length}),get:async()=>new Response(valid)},
  }),
  removeDirectUploads:async keys=>{removed.push(...keys);},
  probeCloneSample:file=>probeCloneSample(file,{binaries:[]}),
  wake(){woken++;},json(_res,status,body){reply={status,body};},
 });
 await assert.rejects(studio.handle(makeRequest(short),{},null,'/api/voice-clones'),/10 seconds to 5 minutes/);
 assert.equal(checkedLanguages,0);
 assert.equal(queued,0);
 await studio.handle(makeRequest(valid),{},null,'/api/voice-clones');
 assert.deepEqual(reply,{status:201,body:{ok:true,clone:{id:123,voice_name:'Test voice',status:'queued'}}});
 assert.equal(queued,1);
 assert.equal(woken,1);
 const directRequest={method:'POST',headers:{'content-type':'application/json','x-cmm-voice':'1',origin:'https://cmmtools.site'},
  body:{voice_name:'Test voice',requestKey:'test-request-1',language_tag:'English',
   audioUploads:[{key:'uploads/7/'+key,filename:'sample.mp3',mimeType:'audio/mpeg'}]}};
 await studio.handle(directRequest,{},null,'/api/voice-clones');
 assert.equal(reply.body.clone.id,123);
 assert.equal(queued,1,'the same sample and request key replay even if the transfer method changes');
 assert.deepEqual(removed,['uploads/7/'+key]);
 await assert.rejects(studio.handle({...directRequest,body:{...directRequest.body,
  audioUploads:[{key:'uploads/8/'+key,filename:'sample.mp3',mimeType:'audio/mpeg'}]}},{},null,'/api/voice-clones'),/Invalid uploaded file/);
});


test('dubbing source validation works without FFprobe for audio and video, and retains the full video duration',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'voice-source-test-'));
 try{
  const ff=process.env.FFMPEG_PATH||'ffmpeg';
  const files=[
   ['sample.mp3','audio/mpeg',['-f','lavfi','-i','sine=frequency=440:duration=3','-q:a','4'],false,3],
   ['sample.wav','audio/wav',['-f','lavfi','-i','sine=frequency=440:duration=3'],false,3],
   ['sample.m4a','audio/mp4',['-f','lavfi','-i','sine=frequency=440:duration=3','-c:a','aac'],false,3],
   ['sample.mp4','video/mp4',['-f','lavfi','-i','color=c=black:s=64x64:r=10:d=4','-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libx264','-c:a','aac'],true,4],
   ['sample.webm','video/webm',['-f','lavfi','-i','color=c=black:s=64x64:r=10:d=4','-f','lavfi','-i','sine=frequency=440:duration=2','-c:v','libvpx','-c:a','libopus'],true,4]
  ];
  for(const [name,mimeType,args,video,duration] of files){
   const local=path.join(dir,name);
   execFileSync(ff,['-v','error',...args,local]);
   const data=await fs.readFile(local);
   const info=await probeVoiceSource({data,mimeType},{binaries:[]});
   assert.equal(info.video,video,name);
   assert.ok(Math.abs(info.duration-duration)<.2,name+': '+info.duration);
   const real=await probe({data,mimeType});
   assert.equal(real.video,video);
   assert.ok(Math.abs(info.duration-real.duration)<.2);
  }
  await assert.rejects(probeVoiceSource({data:Buffer.from('not audio'),mimeType:'audio/mpeg'},{binaries:[]}),{statusCode:400});
  const silent=path.join(dir,'silent.mp4');
  execFileSync(ff,['-v','error','-f','lavfi','-i','color=c=black:s=64x64:r=10:d=2','-c:v','libx264',silent]);
  await assert.rejects(probeVoiceSource({data:await fs.readFile(silent),mimeType:'video/mp4'},{binaries:[]}),{statusCode:400});
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
