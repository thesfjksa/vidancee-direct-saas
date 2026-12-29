'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');
const {fail}=require('./voice_contract');
const exec=promisify(execFile);
const unavailableCodes=new Set(['ENOENT','EACCES','EPERM','ENOEXEC','ENOTDIR','EINVAL']);
const cloneMp3Types=new Set(['audio/mpeg','audio/mp3']);
const cloneWavTypes=new Set(['audio/wav','audio/x-wav','audio/wave']);
function bundledProbePath(){
 try{return require('@ffprobe-installer/ffprobe').path;}catch{return undefined;}
}
function probeBinaries(){
 // Prefer the host's maintained FFprobe, but do not depend on a system install.
 return [...new Set([process.env.FFPROBE_PATH,'ffprobe',bundledProbePath()].filter(Boolean))];
}
async function prepareBundledProbe(binary){
 // npm --ignore-scripts skips the platform package's executable-bit setup.
 // Only repair the trusted package binary, never a path supplied by configuration or an upload.
 if(process.platform==='win32'||binary!==bundledProbePath())return;
 try{
  const stat=await fs.stat(binary);
  if(stat.isFile()&&(stat.mode&0o111)!==0o111)await fs.chmod(binary,(stat.mode&0o777)|0o111);
 }catch(e){console.warn('[voice-upload] Bundled probe permission setup:',e.code||e.name);}
}
async function probe(file,{binaries=probeBinaries()}={}){
 let dir;
 try{
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'cmm-voice-'));
  const local=path.join(dir,'source');await fs.writeFile(local,file.data);
  const args=['-v','error','-protocol_whitelist','file,pipe','-show_entries','format=duration:stream=codec_type:stream_disposition=attached_pic','-of','json',local];
  let raw;
  for(const binary of binaries){
   try{
    await prepareBundledProbe(binary);
    ({stdout:raw}=await exec(binary,args,{timeout:30000,killSignal:'SIGKILL',maxBuffer:100000,windowsHide:true}));
    break;
   }catch(e){
    if(unavailableCodes.has(e.code))continue;
    if(e.killed||e.signal||e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')throw fail(503,'Audio validation could not finish. Please retry or contact support.');
    // An executable ran but rejected this media: do not bypass validation.
    if(typeof e.code==='number')throw fail(400,'Could not read source audio. Upload a valid, playable audio file.');
    throw e;
   }
  }
  if(raw===undefined){
   console.warn('[voice-upload] FFprobe unavailable: no executable could be started');
   throw fail(503,'Audio validation is temporarily unavailable. Please contact support.');
  }
  const data=JSON.parse(raw),duration=Number(data.format?.duration);
  if(!Number.isFinite(duration)||duration<=0||!Array.isArray(data.streams)||!data.streams.some(s=>s.codec_type==='audio'))throw fail(400,'The source must contain playable audio.');
  return {duration,video:data.streams.some(s=>s.codec_type==='video'&&Number(s.disposition?.attached_pic||0)!==1)};
 }catch(e){
  if(e.statusCode)throw e;
  console.warn('[voice-upload] Audio validation failed:',e.code||e.name);
  throw fail(503,'Audio validation is temporarily unavailable. Please contact support.');
 }finally{
  if(dir)await fs.rm(dir,{recursive:true,force:true}).catch(e=>console.warn('[voice-upload] Temporary media cleanup failed:',e.code||e.name));
 }
}

// No shell process is required for these fallbacks. The metadata parser
// inspects the bytes, not the client-provided filename or duration.
async function parseAudioMetadata(file,error,mimeType=file.mimeType){
 let parseBuffer;
 try{({parseBuffer}=await import('music-metadata'));}
 catch(importError){console.warn('[voice-upload] In-process audio parser unavailable:',importError.code||importError.name);throw error;}
 try{
  const {format}=await parseBuffer(file.data,{mimeType},{duration:true,skipCovers:true,skipPostHeaders:true});
  if(!format||!Number.isFinite(format.duration)||format.duration<=0||
     !(format.sampleRate>0)||!(format.numberOfChannels>0))throw Error('Invalid audio');
  return format;
 }catch{throw fail(400,'Could not read source audio. Upload a valid, playable media file.');}
}
function isMp3(format){return format.container==='MPEG'&&/Layer 3$/.test(format.codec||'');}
function isWav(format){return format.container==='WAVE'&&Boolean(format.codec);}

async function probeCloneSample(file,options){
 try{return await probe(file,options);}
 catch(error){
  if(error.statusCode!==503)throw error;
  const mimeType=String(file.mimeType||'').toLowerCase(),mp3=cloneMp3Types.has(mimeType);
  if(!mp3&&!cloneWavTypes.has(mimeType))throw fail(503,'Audio validation for this format is temporarily unavailable. Try an MP3 or WAV sample.');
  const format=await parseAudioMetadata(file,error,mp3?'audio/mpeg':'audio/wav');
  if(!(mp3?isMp3(format):isWav(format)))throw fail(400,'The source must contain playable audio in the selected file format.');
  return {duration:format.duration,video:false};
 }
}

// ISO BMFF (MP4/M4A/MOV) metadata contains handler tags and the movie
// duration. music-metadata reports audio duration but not the video track
// type, so inspect bounded box headers to preserve output kind and avoid
// under-reserving credits when the video outlasts the audio.
function isoBoxes(data,start,end){
 const boxes=[];
 let offset=start;
 while(offset<end){
  if(boxes.length>=100000||end-offset<8)throw Error('Invalid media box');
  let size=data.readUInt32BE(offset),header=8;
  const type=data.toString('ascii',offset+4,offset+8);
  if(size===1){
   if(end-offset<16)throw Error('Invalid extended media box');
   const n=data.readBigUInt64BE(offset+8);
   if(n>BigInt(Number.MAX_SAFE_INTEGER))throw Error('Media box too large');
   size=Number(n);header=16;
  }else if(size===0)size=end-offset;
  if(size<header||size>end-offset)throw Error('Invalid media box size');
  boxes.push({type,start:offset+header,end:offset+size});
  offset+=size;
 }
 return boxes;
}
function isoDuration(data,box){
 if(!box||box.end-box.start<20)return null;
 const start=box.start,version=data[start];
 let scale,duration;
 if(version===0){scale=data.readUInt32BE(start+12);duration=data.readUInt32BE(start+16);if(duration===0xffffffff)return null;}
 else if(version===1&&box.end-start>=32){
  scale=data.readUInt32BE(start+20);const n=data.readBigUInt64BE(start+24);
  if(n>BigInt(Number.MAX_SAFE_INTEGER))return null;duration=Number(n);
 }else return null;
 const seconds=duration/scale;
 return Number.isFinite(seconds)&&seconds>0?seconds:null;
}
function isoSourceInfo(data){
 const root=isoBoxes(data,0,data.length),movie=root.find(b=>b.type==='moov');
 if(!movie||!root.some(b=>b.type==='mdat'&&b.end>b.start))throw Error('Missing media data');
 const children=isoBoxes(data,movie.start,movie.end),movieDuration=isoDuration(data,children.find(b=>b.type==='mvhd'));
 let audio=false,video=false,maxDuration=movieDuration||0;
 for(const track of children.filter(b=>b.type==='trak')){
  const media=isoBoxes(data,track.start,track.end).find(b=>b.type==='mdia');
  if(!media)continue;
  const parts=isoBoxes(data,media.start,media.end),handler=parts.find(b=>b.type==='hdlr');
  if(!handler||handler.end-handler.start<12)continue;
  const type=data.toString('ascii',handler.start+8,handler.start+12);
  if(type!=='soun'&&type!=='vide')continue;
  if(type==='soun')audio=true;else video=true;
  maxDuration=Math.max(maxDuration,isoDuration(data,parts.find(b=>b.type==='mdhd'))||0);
 }
 if(!audio)throw Error('Missing audio track');
 // Fragmented videos may omit total duration from the initialization segment;
 // do not trust an incomplete movie header for a paid video order.
 if(video&&root.some(b=>b.type==='moof')&&!movieDuration)throw Error('Unknown fragmented video duration');
 if(video&&!maxDuration)throw Error('Unknown video duration');
 return {duration:maxDuration,video};
}
async function probeVoiceSource(file,options){
 try{return await probe(file,options);}
 catch(error){
  if(error.statusCode!==503)throw error;
  const type=String(file.mimeType||'').toLowerCase();
  const mp3=cloneMp3Types.has(type),wav=cloneWavTypes.has(type);
  const iso=['audio/mp4','audio/m4a','video/mp4','video/quicktime'].includes(type);
  const webm=['audio/webm','video/webm'].includes(type);
  const flac=['audio/flac','audio/x-flac'].includes(type),ogg=type==='audio/ogg',aac=type==='audio/aac';
  if(!mp3&&!wav&&!iso&&!webm&&!flac&&!ogg&&!aac)throw fail(503,'Audio validation for this format is temporarily unavailable. Try an MP3, WAV, MP4 or WebM source.');
  const format=await parseAudioMetadata(file,error,mp3?'audio/mpeg':wav?'audio/wav':type);
  if(iso){
   try{
    const info=isoSourceInfo(file.data);
    return {duration:Math.max(info.duration,format.duration),video:info.video};
   }catch{throw fail(400,'Could not verify the source tracks and duration. Use a playable, non-fragmented MP4 or M4A file.');}
  }
  if(webm){
   const tracks=format.trackInfo||[];
   if(!/^EBML\/(?:webm|matroska)$/i.test(format.container||'')||!tracks.some(t=>t.type===2))throw fail(400,'The source must contain a playable WebM audio track.');
   return {duration:format.duration,video:tracks.some(t=>t.type===1)};
  }
  const correct=mp3?isMp3(format):wav?isWav(format):flac?format.container==='FLAC':ogg?format.container==='Ogg':/^ADTS/i.test(format.container||'');
  if(!correct)throw fail(400,'The source must contain playable audio in the selected file format.');
  return {duration:format.duration,video:false};
 }
}
module.exports={probe,probeBinaries,probeCloneSample,probeVoiceSource};
