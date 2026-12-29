'use strict';
// Shared microphone capture for Studio file inputs. No media leaves the browser
// until the customer uses the existing upload/generation action.
(() => {
 const el=id=>document.getElementById(id);
 const sessions=new Map(),previews=new Map();
 const inputs={source:'voiceFile',clone:'cloneVoiceFile',reference:'audioReferenceInput'};
 const rate=24000,bytesPerSecond=rate*2,MAX_SECONDS=300;
 const busy=kind=>sessions.has(kind);
 const time=seconds=>Math.floor(seconds/60)+':'+String(Math.floor(seconds%60)).padStart(2,'0');
 function message(kind,text='',error=false){
  const node=el(kind+'RecordStatus');if(!node)return;
  node.textContent=text;node.dataset.error=String(error);
 }
 function release(session){
  clearInterval(session.clock);clearTimeout(session.limit);
  for(const track of session.stream?.getTracks()||[])track.stop();
 }
 function sync(kind,clockOnly=false){
  const session=sessions.get(kind),button=el(kind+'RecordBtn');
  if(!button)return;
  const phase=session?.phase||'idle';
  button.dataset.recording=String(phase==='recording');
  button.querySelector('span').textContent=phase==='asking'?'Cancel':phase==='recording'?'Stop '+time(Math.min(session.seconds,(performance.now()-session.started)/1000)):phase==='encoding'?'Preparing…':previews.has(kind)?'Re-record':kind==='reference'?'Record audio':'Record';
  if(clockOnly)return;
  button.disabled=phase==='encoding';
  el(inputs[kind]).disabled=Boolean(session);
  if(kind==='reference'){
   el('addAudioReferenceButton').disabled=Boolean(session);
   if(typeof syncVideoGenerateButton==='function')syncVideoGenerateButton();
  }else if(kind==='source'){
   if(typeof applyVoiceCapabilities==='function')applyVoiceCapabilities();
  }else if(kind==='clone')el('cloneVoiceBtn').disabled=Boolean(session)||cloneVoiceInFlight;
  const remove=el(kind+'RecordedPreview')?.querySelector('button');if(remove)remove.disabled=Boolean(session);
 }
 function cancel(kind){
  const session=sessions.get(kind);if(!session){if(kind==='reference')message(kind);return;}
  sessions.delete(kind);session.cancelled=true;
  if(session.recorder?.state==='recording'){try{session.recorder.stop();}catch{}}
  release(session);sync(kind);message(kind);
 }
 function clearPreview(kind){
  const preview=el(kind+'RecordedPreview'),old=previews.get(kind);
  if(!preview||!old)return;
  const audio=preview.querySelector('audio');audio.pause();audio.removeAttribute('src');audio.load();
  URL.revokeObjectURL(old);previews.delete(kind);preview.hidden=true;sync(kind);message(kind);
 }
 function remove(kind){
  if(busy(kind))return;
  el(inputs[kind]).value='';clearPreview(kind);
  el(inputs[kind]).dispatchEvent(new Event('change',{bubbles:true}));
 }
 function setInput(kind,file){
  const input=el(inputs[kind]),transfer=new DataTransfer();transfer.items.add(file);
  input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  const preview=el(kind+'RecordedPreview'),url=URL.createObjectURL(file);
  previews.set(kind,url);preview.querySelector('audio').src=url;preview.hidden=false;
 }
 async function limits(kind){
  if(kind==='clone'){
   return {min:10,max:MAX_SECONDS,maxBytes:20*1024*1024};
  }
  if(kind==='source')return {min:.25,max:MAX_SECONDS,maxBytes:50*1024*1024};
  const model=currentVideoModel(),caps=normalizedClientCapabilities(model,'video'),cap=caps.audio;
  if(!cap.supported)throw Error('This model does not accept sound references.');
  if(cap.formats?.length&&!cap.formats.includes('wav'))throw Error('This model requires another audio format. Upload a supported audio file instead.');
  if(audioReferenceItems.length>=(cap.max||1))throw Error('Remove an audio reference before recording another.');
  if(caps.totalMax>0&&referenceItems.length+videoReferenceItems.length+audioReferenceItems.length>=caps.totalMax)throw Error('Remove a reference before recording another.');
  if(caps.videoAudioMax>0&&videoReferenceItems.length+audioReferenceItems.length>=caps.videoAudioMax)throw Error('Remove a video or audio reference before recording another.');
  const maxBytes=Math.min(15*1024*1024,cap.maxBytes||15*1024*1024);
  let max=Math.min(MAX_SECONDS,cap.maxSeconds||MAX_SECONDS,(maxBytes-44)/bytesPerSecond);
  if(cap.maxTotalSeconds>0){
   let total=0;for(const item of audioReferenceItems)total+=await referenceFileDuration(item.file,'audio');
   max=Math.min(max,cap.maxTotalSeconds-total);
  }
  const min=Math.max(.25,cap.minSeconds||0);
  if(max<min)throw Error('Not enough audio reference time remains. Remove a reference and try again.');
  return {min,max,maxBytes,modelId:model.id};
 }
 async function encode(blob,limit){
  if(!blob.size)throw Error('No audio was recorded. Please try again.');
  const Context=window.OfflineAudioContext||window.webkitOfflineAudioContext;
  if(!Context)throw Error('This browser cannot prepare a recording. Upload an audio file instead.');
  const context=new Context(1,1,rate),decoded=await context.decodeAudioData(await blob.arrayBuffer());
  const count=Math.min(decoded.length,Math.floor(decoded.sampleRate*limit.max),Math.floor((limit.maxBytes-44)/2));
  if(count<Math.ceil(decoded.sampleRate*limit.min))throw Error('Record at least '+(limit.min<1?'a quarter of a second':limit.min+' seconds')+' and try again.');
  const data=new ArrayBuffer(44+count*2),view=new DataView(data),ascii=(offset,str)=>{for(let i=0;i<str.length;i++)view.setUint8(offset+i,str.charCodeAt(i));};
  ascii(0,'RIFF');view.setUint32(4,36+count*2,true);ascii(8,'WAVE');ascii(12,'fmt ');view.setUint32(16,16,true);
  view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,decoded.sampleRate,true);view.setUint32(28,decoded.sampleRate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);ascii(36,'data');view.setUint32(40,count*2,true);
  const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
  for(let i=0;i<count;i++){let sample=0;for(const channel of channels)sample+=channel[i];sample=Math.max(-1,Math.min(1,sample/channels.length));view.setInt16(44+i*2,Math.round(sample*(sample<0?32768:32767)),true);}
  return new File([data],'recorded-voice.wav',{type:'audio/wav'});
 }
 function stop(kind,session=sessions.get(kind)){
  if(sessions.get(kind)!==session||session?.phase!=='recording')return;
  session.phase='encoding';sync(kind);message(kind,'Preparing your recording…');
  try{session.recorder.stop();release(session);}
  catch{cancel(kind);message(kind,'Recording could not be stopped. Please try again.',true);}
 }
 async function toggle(kind){
  if(!inputs[kind])return;
  const current=sessions.get(kind);
  if(current?.phase==='recording'){stop(kind,current);return;}
  if(current?.phase==='asking'){cancel(kind);return;}
  if(current)return;
  if(kind==='source'&&voiceSubmitInFlight||kind==='clone'&&cloneVoiceInFlight||kind==='reference'&&(videoSubmissionInFlight||videoReferenceRestoreInFlight)){
   message(kind,'Wait for the current submission to finish.',true);return;
  }
  if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){
   message(kind,'Microphone recording is unavailable in this browser. Upload audio instead.',true);return;
  }
  for(const other of [...sessions.keys()])cancel(other);
  const session={phase:'asking',chunks:[]};sessions.set(kind,session);sync(kind);message(kind,'Allow microphone access to begin.');
  try{
   const limit=await limits(kind);
   if(sessions.get(kind)!==session)return;
   const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
   session.stream=stream;
   if(sessions.get(kind)!==session){release(session);return;}
   const type=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported?.(t));
   const recorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);session.recorder=recorder;
   recorder.ondataavailable=e=>{if(e.data?.size)session.chunks.push(e.data);};
   recorder.onerror=()=>{if(sessions.get(kind)===session){cancel(kind);message(kind,'Recording was interrupted. Please try again.',true);}};
   recorder.onstop=async()=>{
    release(session);
    if(sessions.get(kind)!==session)return;
    session.phase='encoding';sync(kind);
    try{
     const file=await encode(new Blob(session.chunks,{type:recorder.mimeType||session.chunks[0]?.type||''}),limit);
     if(sessions.get(kind)!==session)return;
     if(kind==='reference'){
      const next=await limits(kind);
      if(sessions.get(kind)!==session)return;
      if(next.modelId!==limit.modelId)throw Error('The model changed. Record again for the selected model.');
      const duration=(file.size-44)/bytesPerSecond;
      if(duration>next.max+.01||duration<next.min-.01)throw Error('The reference limits changed. Record again.');
      sessions.delete(kind);addAudioReferenceFiles([file]);
     }else{sessions.delete(kind);setInput(kind,file);}
     sync(kind);message(kind,'Recording ready. Play it back before submitting.');
    }catch(e){
     if(session.cancelled||(sessions.has(kind)&&sessions.get(kind)!==session))return;
     sessions.delete(kind);sync(kind);message(kind,e.message||'Could not prepare the recording. Upload audio instead.',true);
    }
   };
   el(kind+'RecordedPreview')?.querySelector('audio').pause();
   recorder.start();session.phase='recording';session.started=performance.now();session.seconds=limit.max;
   session.clock=setInterval(()=>{if(sessions.get(kind)===session)sync(kind,true);},250);
   session.limit=setTimeout(()=>stop(kind,session),limit.max*1000);
   sync(kind);message(kind,'Recording · '+(limit.min>=1?'at least '+limit.min+' s, ':'')+'up to '+time(limit.max)+'. Press Stop when finished.');
  }catch(e){
   if(sessions.get(kind)!==session){release(session);return;}
   cancel(kind);
   message(kind,e.name==='NotAllowedError'?'Microphone access denied. Allow access or upload audio instead.':e.name==='NotFoundError'?'No microphone found. Connect a microphone or upload audio.':e.message||'Could not access the microphone. Try again or upload audio.',true);
  }
 }
 function navigate(name){
  if(name!=='create'&&name!=='cinema')cancel('reference');
  if(name!=='voices'){cancel('source');cancel('clone');}
 }
 for(const kind of ['source','clone']){
  el(inputs[kind])?.addEventListener('change',()=>{clearPreview(kind);message(kind);});
 }
 window.addEventListener('pagehide',()=>{for(const kind of [...sessions.keys()])cancel(kind);for(const kind of [...previews.keys()])clearPreview(kind);});
 window.CMMRecorder={toggle,cancel,navigate,busy,clearPreview,remove};
})();
