'use strict';
// Profiles are private. Built-ins are fictional and provide portrait + descriptions.
const builtinCharacters=[
 {alias:'rayyan',name:'Rayyan',appearance:'South Asian man, early thirties, short black hair, neat beard, brown eyes, navy crewneck.',voiceDescription:'Warm low male voice, measured pace.',movement:'Relaxed upright posture and restrained, natural gestures.'},
 {alias:'zara',name:'Zara',appearance:'South Asian woman, late twenties, shoulder-length dark hair, brown eyes, olive shirt.',voiceDescription:'Clear warm female voice, conversational pace.',movement:'Expressive eyes, small precise hand movements.'},
 {alias:'maya',name:'Maya',appearance:'Black woman, early thirties, short natural curls, ochre jacket, warm smile.',voiceDescription:'Confident resonant female voice, evenly paced.',movement:'Open posture, confident fluid gestures.'},
 {alias:'kenji',name:'Kenji',appearance:'East Asian man, mid thirties, dark hair, charcoal jacket, calm expression.',voiceDescription:'Calm medium-low male voice, deliberate delivery.',movement:'Steady posture, subtle head and hand movements.'}
].map(c=>({...c,id:'preset-'+c.alias,portrait:'/assets/characters/'+c.alias+'.webp',preset:true}));
let privateCharacters=[],characterLoad=null,characterLoaded=false,characterCatalogError='',characterPickerKind='video',characterPresetSource=null;
const charStates={video:{seq:0,ready:'',timer:null},image:{seq:0,ready:'',timer:null}};
const characterFiles=new Map();
function characters(){return [...privateCharacters,...builtinCharacters]}
function characterPromptBox(kind){return $(kind==='image'?'imagePrompt':'prompt')}
function characterGroups(kind){return kind==='image'?{image:imageReferenceItems}:{image:referenceItems,video:videoReferenceItems,audio:audioReferenceItems}}
function characterModel(kind){return kind==='image'?currentImageModel():currentVideoModel()}
function characterTokens(prompt){
 const names=new Set([...String(prompt).matchAll(/(^|[\s(\[{"'])@([a-z][a-z0-9_]{1,31})(?![a-z0-9_])/gi)].map(m=>m[2].toLowerCase()));
 return characters().filter(c=>names.has(c.alias));
}

// Character mentions are inline, atomic portrait/name chips in a rich prompt.
// The textarea remains the canonical plain-text value for quotes, imports, and submission.
const characterEditors=new Map();
function characterPromptSegments(value,caret=-1,force=false,existing=[]){
 const aliases=new Map(characters().map(c=>[c.alias,c])),segments=[];let last=0;
 for(const match of value.matchAll(/(^|[\s(\[{"'])@([a-z][a-z0-9_]{1,31})(?![a-z0-9_])/gi)){
  const start=match.index+match[1].length,end=start+match[2].length+1,c=aliases.get(match[2].toLowerCase());
  // Leave a token being typed as text until it is chosen or followed by a separator.
  if(!c||(!force&&caret>=start&&caret<=end&&!existing.includes(value.slice(start,end))))continue;
  if(start>last)segments.push({text:value.slice(last,start)});
  segments.push({text:value.slice(start,end),character:c});last=end;
 }
 if(last<value.length)segments.push({text:value.slice(last)});
 return segments;
}
function characterEditorText(node){
 if(node.nodeType===3)return node.data;
 if(node.nodeType!==1&&node.nodeType!==11)return '';
 if(node.nodeType===1&&node.dataset.characterToken)return node.dataset.characterToken;
 if(node.nodeName==='BR')return '\n';
 let result='',previousBlock=false;
 for(const child of node.childNodes){
  const block=child.nodeName==='DIV'||child.nodeName==='P';
  if((block||previousBlock)&&result&&!result.endsWith('\n'))result+='\n';
  result+=characterEditorText(child);previousBlock=block;
 }
 return result;
}
function characterEditorOffset(editor,node,offset){
 if(!node||!editor.contains(node))return null;
 const range=document.createRange();range.selectNodeContents(editor);
 try{range.setEnd(node,offset);return characterEditorText(range.cloneContents()).length;}catch{return null}
}
function characterEditorSelection(bridge){
 const sel=window.getSelection();
 if(!sel?.rangeCount)return null;
 const a=characterEditorOffset(bridge.editor,sel.anchorNode,sel.anchorOffset),b=characterEditorOffset(bridge.editor,sel.focusNode,sel.focusOffset);
 return a===null||b===null?null:[Math.min(a,b),Math.max(a,b)];
}
function characterEditorPoint(editor,offset){
 let remaining=Math.max(0,offset);
 const children=[...editor.childNodes];
 for(let i=0;i<children.length;i++){
  const node=children[i],length=characterEditorText(node).length;
  if(node.nodeType===3&&remaining<=length)return [node,remaining];
  if(remaining<=length){
   // Chips are deliberately atomic. Never put a caret inside their label.
   return [editor,remaining===0?i:i+1];
  }
  remaining-=length;
 }
 return [editor,editor.childNodes.length];
}
function setCharacterEditorSelection(bridge,start,end=start){
 const sel=window.getSelection();if(!sel)return;
 const a=characterEditorPoint(bridge.editor,start),b=characterEditorPoint(bridge.editor,end),range=document.createRange();
 try{range.setStart(...a);range.setEnd(...b);sel.removeAllRanges();sel.addRange(range);}catch{}
}
function characterPromptFocused(box){const bridge=characterEditors.get(box);return document.activeElement===box||document.activeElement===bridge?.editor;}
function characterPromptTargets(box){const bridge=characterEditors.get(box);return bridge?[box,bridge.editor]:[box];}
function characterPromptCaret(box){
 const bridge=characterEditors.get(box);
 if(!bridge||bridge.editor.hidden)return null;
 const sel=window.getSelection(),range=sel?.rangeCount?sel.getRangeAt(0).cloneRange():null;
 if(!range||!bridge.editor.contains(range.startContainer))return null;
 range.collapse(false);const rect=range.getClientRects()[0]||range.getBoundingClientRect(),outer=bridge.editor.getBoundingClientRect();
 return rect.height?{x:Math.min(rect.left,outer.right-12),y:Math.min(rect.bottom,outer.bottom)}:{x:outer.left+12,y:outer.top+30};
}
function renderCharacterPrompt(box,force=false){
 const bridge=characterEditors.get(box);if(!bridge||bridge.composing)return;
 const editor=bridge.editor,active=characterPromptFocused(box),richActive=document.activeElement===editor;
 const value=box.value,start=box.selectionStart,end=box.selectionEnd;
 const existing=[...editor.querySelectorAll('[data-character-token]')].map(el=>el.dataset.characterToken);
 const segments=characterPromptSegments(value,active?end:-1,force||!active,existing);
 const wanted=segments.filter(s=>s.character).map(s=>s.text);
 const shouldShow=wanted.length>0||richActive;
 const same=bridge.rendered===value&&JSON.stringify(wanted)===JSON.stringify(existing);
 if(!shouldShow){
  if(!editor.hidden){
   editor.hidden=true;box.hidden=false;
   if(richActive){bridge.nativeFocus({preventScroll:true});bridge.nativeSelection(start,end);}
  }
  bridge.rendered=null;return;
 }
 if(!same||editor.hidden){
  const fragment=document.createDocumentFragment();
  for(const segment of segments){
   if(!segment.character){fragment.append(document.createTextNode(segment.text));continue;}
   const c=segment.character,chip=document.createElement('span');chip.className='character-inline-chip';chip.contentEditable='false';chip.dataset.characterToken=segment.text;
   chip.title='@'+c.alias;chip.setAttribute('aria-label','Character '+c.name);
   const img=document.createElement('img');img.src=c.portrait;img.alt='';img.draggable=false;
   const name=document.createElement('span');name.textContent='@'+c.name;
   chip.append(img,name);fragment.append(chip);
  }
  if(value.endsWith('\n'))fragment.append(document.createTextNode('\u200b'));
  editor.replaceChildren(fragment);bridge.rendered=value;
 }
 if(editor.hidden){
  editor.hidden=false;box.hidden=true;
  if(active)editor.focus({preventScroll:true});
 }
 if(active)setCharacterEditorSelection(bridge,start,end);
}
function setupCharacterPromptEditor(box){
 if(characterEditors.has(box))return;
 const editor=document.createElement('div');editor.id=box.id+'Editor';editor.className='character-rich-prompt';editor.contentEditable='true';editor.tabIndex=0;editor.hidden=true;
 editor.setAttribute('role','textbox');editor.setAttribute('aria-multiline','true');editor.setAttribute('aria-label','Prompt');editor.setAttribute('aria-describedby',box.getAttribute('aria-describedby')||'');
 editor.dataset.placeholder=box.placeholder;editor.spellcheck=box.spellcheck;box.after(editor);
 const descriptor=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value');
 const bridge={box,editor,nativeFocus:box.focus.bind(box),nativeSelection:box.setSelectionRange.bind(box),rendered:null,composing:false,updating:false,pending:false};
 characterEditors.set(box,bridge);
 // A programmatic value assignment (history, reset, prompt import) must update the rich view as well.
 Object.defineProperty(box,'value',{configurable:true,get(){return descriptor.get.call(box)},set(value){
  descriptor.set.call(box,value);
  if(bridge.updating||bridge.pending)return;bridge.pending=true;
  queueMicrotask(()=>{bridge.pending=false;renderCharacterPrompt(box,true);});
 }});
 const setNative=box.setSelectionRange.bind(box);
 box.setSelectionRange=(a,b,d)=>{setNative(a,b,d);if(!editor.hidden&&document.activeElement===editor){renderCharacterPrompt(box,true);setCharacterEditorSelection(bridge,a,b);}};
 box.focus=(options)=>{renderCharacterPrompt(box,true);if(editor.hidden)bridge.nativeFocus(options);else{editor.focus(options);setCharacterEditorSelection(bridge,box.selectionStart,box.selectionEnd);}};
 const scroll=box.scrollIntoView.bind(box);box.scrollIntoView=options=>editor.hidden?scroll(options):editor.scrollIntoView(options);
 const selection=()=>{if(document.activeElement!==editor)return;const selected=characterEditorSelection(bridge);if(selected)bridge.nativeSelection(...selected);};
 const sync=(force=false)=>{
  if(bridge.composing)return;
  const selected=characterEditorSelection(bridge),value=characterEditorText(editor).replace(/\u200b/g,'');
  bridge.updating=true;descriptor.set.call(box,value);bridge.nativeSelection(...(selected||[value.length,value.length]));bridge.updating=false;
  bridge.rendered=value;
  renderCharacterPrompt(box,force);
  box.dispatchEvent(new Event('input',{bubbles:true}));
 };
 // Real text editing remains native, including mobile IME. Paste/copy are plain
 // text so copied chips retain their aliases, without transferring private photos.
 editor.addEventListener('compositionstart',()=>{bridge.composing=true;});
 editor.addEventListener('compositionend',()=>{bridge.composing=false;sync();});
 editor.addEventListener('input',()=>sync());
 editor.addEventListener('click',selection);editor.addEventListener('keyup',selection);
 document.addEventListener('selectionchange',selection);
 editor.addEventListener('beforeinput',e=>{
  if(bridge.composing||e.isComposing)return;
  if(!['insertParagraph','insertLineBreak'].includes(e.inputType))return;
  e.preventDefault();document.execCommand('insertText',false,'\n');
 });
 editor.addEventListener('paste',e=>{e.preventDefault();document.execCommand('insertText',false,e.clipboardData.getData('text/plain'));});
 editor.addEventListener('drop',e=>{e.preventDefault();const value=e.dataTransfer?.getData('text/plain');if(value)document.execCommand('insertText',false,value);});
 const copy=(e,cut)=>{
  const selected=characterEditorSelection(bridge);if(!selected||selected[0]===selected[1])return;
  e.preventDefault();e.clipboardData.setData('text/plain',box.value.slice(...selected));
  if(cut)document.execCommand('delete');
 };
 editor.addEventListener('copy',e=>copy(e,false));editor.addEventListener('cut',e=>copy(e,true));
 editor.addEventListener('blur',()=>queueMicrotask(()=>renderCharacterPrompt(box,true)));
 box.addEventListener('input',()=>{if(!bridge.updating)renderCharacterPrompt(box,false);});
 box.addEventListener('blur',()=>queueMicrotask(()=>renderCharacterPrompt(box,true)));
}
function refreshCharacterPromptEditors(){for(const box of characterEditors.keys())renderCharacterPrompt(box,true);}


// Generation history has a separate editor-facing prompt. Older jobs only have
// the provider-expanded prompt, so recognize the exact historical suffix and
// recover character mentions without copying provider instructions.
const CHARACTER_HISTORY_MARKER='\n\nCharacter continuity references:\n';
function legacyCharacterHistory(prompt){
 const parts=String(prompt||'').split(CHARACTER_HISTORY_MARKER);
 if(parts.length<2)return null;
 const records=[];
 for(const block of parts.slice(1)){
  const matches=[...block.matchAll(/^([^()\n]+?) \(([^)\n]*)\): Maintain this character’s identity and appearance from the saved portrait\./gm)];
  if(!matches.length||matches[0].index!==0)return null;
  for(const match of matches)records.push({name:match[1].trim(),positions:[...match[2].matchAll(/@Image(\d+)/gi)].map(m=>Number(m[1])-1)});
 }
 return {prompt:parts[0],records};
}
function characterDisplayPrompt(g){
 return g?.character_context?.prompt??legacyCharacterHistory(g?.prompt)?.prompt??g?.prompt??'';
}
function characterHistory(g){
 const raw=String(g?.prompt||''),saved=g?.character_context,legacy=legacyCharacterHistory(raw);
 const available=characters(),missing=[],records=[];
 let prompt=characterDisplayPrompt(g);
 if(saved?.version===1&&Array.isArray(saved.characters)&&Array.isArray(saved.imagePositions)){
  for(const [i,record] of saved.characters.entries()){
   const c=available.find(c=>c.id===record.id&&c.alias===record.alias);
   if(c)records.push({c,positions:[saved.imagePositions[i]].filter(Number.isSafeInteger)});
   else {missing.push(record.name);prompt=prompt.replace(new RegExp('@'+record.alias+'(?![a-z0-9_])','gi'),record.name);}
  }
  return {prompt,records,missing,legacy:false};
 }
 if(!legacy)return {prompt,records,missing,legacy:false};
 for(const entry of legacy.records){
  const matches=available.filter(c=>c.name.toLowerCase()===entry.name.toLowerCase());
  const c=matches.length===1?matches[0]:matches.find(c=>c.alias===entry.name.toLowerCase());
  if(!c){if(!missing.includes(entry.name))missing.push(entry.name);continue;}
  const prior=records.find(r=>r.c.id===c.id);
  if(prior){prior.positions.push(...entry.positions);continue;}
  records.push({c,positions:[...entry.positions]});
  const escaped=c.name.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
  const namePattern=new RegExp('(^|[^\\p{L}\\p{N}_@])('+escaped+')(?=$|[^\\p{L}\\p{N}_])','giu');
  prompt=prompt.replace(namePattern,(_,prefix)=>prefix+'@'+c.alias);
  if(!characterTokens(prompt).some(x=>x.id===c.id))prompt='@'+c.alias+' '+prompt;
 }
 return {prompt,records,missing,legacy:true};
}
function characterHistoryImages(history,images){
 const remove=new Map(),manual=[];
 for(const record of history.records){
  const alias=record.c.alias;
  // Previously reused automatic portraits may be duplicated in legacy jobs.
  const filenameMatch=image=>new RegExp('^'+alias+'-image(?:\\.[a-z0-9]+)?$','i').test(String(image.filename||''));
  const named=history.legacy&&images.some(filenameMatch);
  for(const [index,image] of images.entries()){
   const position=Number.isSafeInteger(image.position)?image.position:index;
   if(history.legacy?(named?filenameMatch(image):record.positions.includes(position)):record.positions.includes(position))remove.set(index,alias);
  }
 }
 for(const [index,image] of images.entries())if(!remove.has(index))manual.push(image);
 let prompt=history.prompt;
 if(history.legacy&&remove.size){
  prompt=prompt.replace(/@Image(\d+)\b/gi,(token,n)=>{
   const index=Number(n)-1;
   if(index>=images.length)return token;
   if(remove.has(index))return '@'+remove.get(index);
   return '@Image'+(manual.indexOf(images[index])+1);
  });
 }
 return {manual,prompt};
}
function appendCharacterContext(form,kind,prompt){
 const selected=characterTokens(prompt);if(!selected.length)return;
 const groups=characterGroups(kind);
 form.append('characterContext',JSON.stringify({
  version:1,prompt,characters:selected.map(c=>({id:c.id,alias:c.alias,name:c.name})),
  imagePositions:selected.map(c=>groups.image.findIndex(x=>x.characterId===c.id))
 }));
}
function cancelCharacterSync(kind){
 const state=charStates[kind];clearTimeout(state.timer);state.seq++;state.ready='';
}
function characterReuseNote(history){
 return history.missing.length?' A saved character is no longer available; any stored portrait for it is restored as a normal reference.':'';
}

function characterStatus(kind,text,error=false){
 const node=$('characterStatus-'+kind);
 node.textContent=text;
 node.classList.toggle('character-error',error);
}
async function loadCharacters(force=false){
 if(characterLoad)return characterLoad;
 if(characterLoaded&&!force)return;
 characterLoad=(async()=>{
  try{
   const d=await api('/api/characters');
   privateCharacters=Array.isArray(d.characters)?d.characters:[];
   characterCatalogError='';characterLoaded=true;
  }catch(e){characterCatalogError='Saved characters are temporarily unavailable. Try again.';characterLoaded=false;}
  finally{characterLoad=null}
  refreshCharacterPromptEditors();
  if($('characters').classList.contains('active'))renderCharacterStudio();
  if($('characterPicker').open)renderCharacterPicker();
 })();
 return characterLoad;
}
function characterCard(c,kind){
 const div=document.createElement('article');div.className='character-card';
 const img=new Image();img.src=c.portrait;img.alt=c.name;img.loading=kind?'eager':'lazy';
 const details=document.createElement('div');details.className='character-card-body';
 const name=document.createElement('h3');name.textContent=c.name;
 const alias=document.createElement('span');alias.className='character-alias';alias.textContent='@'+c.alias;
 const info=document.createElement('p');info.textContent=c.appearance;
 const meta=document.createElement('small');meta.textContent=c.preset?'Premade · portrait ready':c.voice?'Voice sample saved':c.voiceDescription?'Voice description saved':'No voice sample';
 const actions=document.createElement('div');actions.className='character-card-actions';
 const btn=(label,fn,primary=false)=>{const b=document.createElement('button');b.type='button';b.className=primary?'character-primary':'character-secondary';b.textContent=label;b.onclick=fn;actions.append(b)};
 if(kind)btn('Use character',()=>insertCharacter(c,kind),true);
 else{
  btn('Use in video',()=>{go('create');insertCharacter(c,'video')},true);
  if(c.preset)btn('Customize',()=>customizeCharacter(c));
  else btn('Delete',()=>deleteCharacter(c));
 }
 details.append(name,alias);if(c.appearance&&c.preset)details.append(info);details.append(meta,actions);div.append(img,details);return div;
}
function renderCharacterStudio(){
 const mine=$('myCharacterCards'),presets=$('presetCharacterCards');
 mine.replaceChildren(...privateCharacters.map(c=>characterCard(c)));
 if(!privateCharacters.length){
  const p=document.createElement('p');p.className='character-empty';p.textContent=characterCatalogError||'Your saved characters will appear here. Create a profile with a portrait to get started.';mine.append(p);
 }
 presets.replaceChildren(...builtinCharacters.map(c=>characterCard(c)));
 updateCharacterPortraitChoices();
}
function updateCharacterPortraitChoices(){
 const select=$('characterPortraitChoice'),value=select.value;
 select.replaceChildren(new Option('Use a generated image',''));
 if(characterPresetSource)select.add(new Option('Preset: '+characterPresetSource.name,'preset'));
 for(const g of imageGenerations.filter(g=>g.has_image&&g.image_url).slice(0,30))select.add(new Option((g.prompt||'Generated image').slice(0,75),String(g.id)));
 if([...select.options].some(o=>o.value===value))select.value=value;
 select.hidden=select.options.length<=1;
 updateCharacterPreview();
}
function updateCharacterPreview(){
 const input=$('characterPortrait'),choice=$('characterPortraitChoice').value,preview=$('characterPortraitPreview');
 if(preview.dataset.blob){URL.revokeObjectURL(preview.dataset.blob);delete preview.dataset.blob;}
 const selected=choice==='preset'?characterPresetSource?.portrait:imageGenerations.find(g=>String(g.id)===choice)?.image_url;
 if(input.files[0]){preview.dataset.blob=URL.createObjectURL(input.files[0]);preview.src=preview.dataset.blob;}
 else if(selected)preview.src=selected;
 else preview.removeAttribute('src');
 $('characterPortraitLabel').textContent=input.files[0]?input.files[0].name:selected?'Portrait selected':'Choose a portrait';
}
function customizeCharacter(c){
 characterPresetSource=c;
 $('characterName').value='';
 cancelCharacterRecording();$('characterVoiceFile').value='';setCharacterVoice(null);characterVoiceMessage('');
 $('characterPortrait').value='';
 updateCharacterPortraitChoices();$('characterPortraitChoice').value='preset';updateCharacterPreview();
 $('characterForm').scrollIntoView({behavior:'auto',block:'start'});
 $('characterName').focus({preventScroll:true});
}
function characterFilename(name,type){
 const extension=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','audio/wav':'wav','audio/mpeg':'mp3','video/mp4':'mp4'})[type];
 return extension?name+'.'+extension:name;
}
async function characterFile(url,name){
 if(!url)throw new Error('Character reference is unavailable.');
 if(url.startsWith('/api/characters/')||url.startsWith('/assets/characters/')){
  const key=url;
  if(characterFiles.has(key))return characterFiles.get(key);
  const promise=fetch(url,{credentials:'same-origin',signal:AbortSignal.timeout(15000)}).then(async r=>{if(!r.ok)throw new Error('Character reference could not be loaded.');const b=await r.blob();if(!b.size)throw new Error('Character reference is empty.');return new File([b],characterFilename(name,b.type),{type:b.type});});
  characterFiles.set(key,promise);
  promise.catch(()=>characterFiles.delete(key));
  return promise;
 }
 const r=await fetch(url,{credentials:'same-origin',signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw new Error('The generated image could not be loaded.');
 const b=await r.blob();return new File([b],name,{type:b.type});
}
// Storage accepts WebP, but a generation model may accept only JPEG/PNG.
// Convert the attached copy, never the saved character or its preview.
function characterImageFits(file,cap){
 const format=String(file?.type||'').toLowerCase().split('/')[1]?.replace('jpeg','jpg');
 return Boolean(file?.size&&format&&(!cap.maxBytes||file.size<=cap.maxBytes)&&
  (!cap.formats?.length||cap.formats.some(f=>f.replace('jpeg','jpg')===format)));
}
async function characterReferenceImage(file,cap){
 if(characterImageFits(file,cap))return file;
 const formats=cap.formats?.length?cap.formats.map(f=>f.replace('jpeg','jpg')):['jpg','png','webp'];
 const targets=['jpg','png','webp'].filter(f=>formats.includes(f));
 if(!targets.length)throw new Error('The selected model cannot accept this character portrait format.');
 let bitmap;
 try{
  bitmap=await createImageBitmap(file);
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  if(!ctx)throw new Error('Image canvas unavailable.');
  const longest=Math.max(bitmap.width,bitmap.height);
  const edges=[...new Set([longest,...[2400,1800,1200,800,512].filter(edge=>edge<longest)])];
  for(const edge of edges){
   const scale=edge/longest;
   canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   for(const target of targets){
    ctx.clearRect(0,0,canvas.width,canvas.height);
    if(target==='jpg'){ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);}
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const mime=target==='jpg'?'image/jpeg':'image/'+target;
    for(const quality of target==='png'?[1]:[.95,.85,.72]){
     const blob=await new Promise(resolve=>canvas.toBlob(resolve,mime,quality));
     if(blob?.type!==mime)continue;
     const converted=new File([blob],characterFilename(file.name.replace(/\.[^.]+$/,''),mime),{type:mime});
     if(characterImageFits(converted,cap))return converted;
    }
   }
  }
 }catch(e){throw new Error('The saved character portrait could not be converted for this model.');}
 finally{bitmap?.close();}
 throw new Error('The saved character portrait exceeds this model’s image size limit. Choose another model or portrait.');
}
// Keep the original portrait when small; resize large uploads before sending.
async function compactCharacterPortrait(file){
 if(file.size<=4*1024*1024)return file;
 const bitmap=await createImageBitmap(file);
 try{
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  for(const edge of [2400,1800,1200]){
   const scale=Math.min(1,edge/Math.max(bitmap.width,bitmap.height));
   canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
   ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
   const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/webp',.9));
   if(blob&&blob.size<=4*1024*1024)return new File([blob],characterFilename('portrait',blob.type),{type:blob.type});
  }
  throw new Error('The portrait could not be optimized. Try another image.');
 }finally{bitmap.close()}
}
// The optional voice field accepts one uploaded or microphone-recorded file.
const CHARACTER_RECORD_LIMIT=30;
const CHARACTER_VOICE_LIMIT=2*1024*1024;
let characterVoiceClip=null,characterVoiceUrl='',characterCapture=null,characterRecordPhase='idle',characterSaving=false;
function characterVoiceMessage(message,error=false){
 const status=$('characterRecordStatus');status.textContent=message;status.classList.toggle('character-error',error);
}
function syncCharacterVoiceControls(){
 const phase=characterRecordPhase,active=phase!=='idle',btn=$('characterRecordBtn');
 const label=phase==='asking'?'Cancel':phase==='recording'?'Stop':phase==='encoding'?'Preparing…':characterVoiceClip?.name==='character-voice.wav'?'Re-record':'Record';
 $('characterRecordLabel').textContent=label;
 btn.dataset.recording=phase==='recording'?'true':'false';
 btn.disabled=characterSaving||phase==='encoding';
 $('characterVoiceFile').disabled=characterSaving||active;
 $('characterVoiceRemove').disabled=characterSaving||active;
 $('characterSave').disabled=characterSaving||active;
 $('characterRecordingTime').hidden=phase!=='recording';
}
function setCharacterVoice(file){
 const audio=$('characterVoicePreview');
 audio.pause();audio.removeAttribute('src');audio.load();
 if(characterVoiceUrl)URL.revokeObjectURL(characterVoiceUrl);
 characterVoiceUrl='';characterVoiceClip=file;
 if(file){characterVoiceUrl=URL.createObjectURL(file);audio.src=characterVoiceUrl;$('characterVoiceName').textContent=file.name;}
 else $('characterVoiceName').textContent='';
 $('characterVoiceReady').hidden=!file;
 syncCharacterVoiceControls();
}
function releaseCharacterCapture(session){
 if(!session)return;
 clearInterval(session.clock);clearTimeout(session.limit);
 for(const t of session.stream?.getTracks()||[])t.stop();
}
function cancelCharacterRecording(message=''){
 const session=characterCapture;if(!session)return;
 characterCapture=null;characterRecordPhase='idle';
 if(session.recorder?.state==='recording'){try{session.recorder.stop()}catch{}}
 releaseCharacterCapture(session);
 syncCharacterVoiceControls();
 characterVoiceMessage(message);
}
function characterRecordClock(session){
 const secs=Math.min(CHARACTER_RECORD_LIMIT,Math.floor((performance.now()-session.started)/1000));
 $('characterRecordClock').textContent='0:'+String(secs).padStart(2,'0');
}
function stopCharacterRecording(session=characterCapture){
 if(!session||characterCapture!==session||characterRecordPhase!=='recording')return;
 characterRecordPhase='encoding';clearInterval(session.clock);clearTimeout(session.limit);
 characterVoiceMessage('Preparing your recording…');syncCharacterVoiceControls();
 try{session.recorder.stop();releaseCharacterCapture(session);}
 catch{cancelCharacterRecording();characterVoiceMessage('Recording could not be stopped. Please try again.',true);}
}
async function characterRecordingWav(blob){
 if(!blob.size)throw new Error('No audio was recorded. Please try again.');
 const Context=window.OfflineAudioContext||window.webkitOfflineAudioContext;
 if(!Context)throw new Error('Recording is not supported in this browser. Upload an MP3 or WAV instead.');
 const context=new Context(1,1,24000),decoded=await context.decodeAudioData(await blob.arrayBuffer());
 const count=Math.min(decoded.length,decoded.sampleRate*CHARACTER_RECORD_LIMIT);
 if(count<decoded.sampleRate/4)throw new Error('Record at least a quarter of a second and try again.');
 const data=new ArrayBuffer(44+count*2),view=new DataView(data),label=(offset,value)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i))};
 label(0,'RIFF');view.setUint32(4,36+count*2,true);label(8,'WAVE');label(12,'fmt ');view.setUint32(16,16,true);
 view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,decoded.sampleRate,true);view.setUint32(28,decoded.sampleRate*2,true);
 view.setUint16(32,2,true);view.setUint16(34,16,true);label(36,'data');view.setUint32(40,count*2,true);
 const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
 for(let i=0;i<count;i++){let sample=0;for(const channel of channels)sample+=channel[i];sample=Math.max(-1,Math.min(1,sample/channels.length));view.setInt16(44+i*2,Math.round(sample*(sample<0?32768:32767)),true);}
 const file=new File([data],'character-voice.wav',{type:'audio/wav'});
 if(file.size>CHARACTER_VOICE_LIMIT)throw new Error('Recording is too large. Try a shorter sample.');
 return file;
}
async function startCharacterRecording(){
 if(characterSaving||characterRecordPhase==='encoding')return;
 if(characterRecordPhase==='recording'){stopCharacterRecording();return;}
 if(characterRecordPhase==='asking'){cancelCharacterRecording();return;}
 if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){
  characterVoiceMessage('Microphone recording is unavailable in this browser. Upload an MP3 or WAV instead.',true);return;
 }
 const session={chunks:[]};characterCapture=session;characterRecordPhase='asking';
 characterVoiceMessage('Allow microphone access to start recording.');syncCharacterVoiceControls();
 try{
  const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
  session.stream=stream;
  if(characterCapture!==session){releaseCharacterCapture(session);return;}
  const mimeType=['audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus'].find(t=>MediaRecorder.isTypeSupported?.(t));
  const recorder=new MediaRecorder(stream,mimeType?{mimeType}:undefined);session.recorder=recorder;
  recorder.ondataavailable=e=>{if(e.data?.size)session.chunks.push(e.data)};
  recorder.onerror=()=>{if(characterCapture===session){cancelCharacterRecording();characterVoiceMessage('Recording was interrupted. Please try again.',true);}};
  recorder.onstop=async()=>{
   releaseCharacterCapture(session);
   if(characterCapture!==session)return;
   characterRecordPhase='encoding';syncCharacterVoiceControls();
   try{
    const file=await characterRecordingWav(new Blob(session.chunks,{type:recorder.mimeType||session.chunks[0]?.type||''}));
    if(characterCapture!==session)return;
    $('characterVoiceFile').value='';characterCapture=null;characterRecordPhase='idle';setCharacterVoice(file);
    characterVoiceMessage('Recording ready. Play it or re-record before saving.');
   }catch(e){
    if(characterCapture!==session)return;
    characterCapture=null;characterRecordPhase='idle';syncCharacterVoiceControls();
    characterVoiceMessage(e.message||'Recording could not be prepared. Try again or upload a voice sample.',true);
   }
  };
  $('characterVoicePreview').pause();recorder.start();
  characterRecordPhase='recording';session.started=performance.now();characterRecordClock(session);
  session.clock=setInterval(()=>characterRecordClock(session),250);
  session.limit=setTimeout(()=>stopCharacterRecording(session),CHARACTER_RECORD_LIMIT*1000);
  characterVoiceMessage('Recording… Speak clearly, then press Stop.');syncCharacterVoiceControls();
 }catch(e){
  if(characterCapture!==session){releaseCharacterCapture(session);return;}
  cancelCharacterRecording();characterVoiceMessage(e.name==='NotAllowedError'?'Microphone access was denied. Allow it in your browser or upload a voice sample.':'Could not access the microphone. Check your device or upload a voice sample.',true);
 }
}
async function saveCharacter(event){
 event.preventDefault();const b=$('characterSave'),msg=$('characterFormMsg');if(b.disabled||characterRecordPhase!=='idle'||characterSaving)return;
 characterSaving=true;syncCharacterVoiceControls();msg.textContent='Saving character…';
 try{
  const form=new FormData();
  const name=$('characterName').value.trim();
  if(!/^[\p{L}][\p{L}\p{M}'’-]{0,31}$/u.test(name)||!/[a-z]/i.test(name.normalize('NFKD')))throw new Error('Enter just one first name using Latin letters.');
  form.append('name',name);
  let portrait=$('characterPortrait').files[0];
  if(!portrait){
   const choice=$('characterPortraitChoice').value,url=choice==='preset'?characterPresetSource?.portrait:imageGenerations.find(g=>String(g.id)===choice)?.image_url;
   if(!url)throw new Error('Upload a portrait or select a completed image.');
   portrait=await characterFile(url,'portrait');
  }
  if(portrait.size>20*1024*1024)throw new Error('Portraits must be 20 MB or smaller.');
  portrait=await compactCharacterPortrait(portrait);
  form.append('images',portrait,portrait.name);
  const voice=characterVoiceClip;
  if(voice){if(voice.size>2*1024*1024)throw new Error('Voice files must be 2 MB or smaller.');form.append('audios',voice,voice.name);}
  const d=await api('/api/characters',{method:'POST',body:form});
  if(!d.character?.id)throw new Error('The character was not saved. Please try again.');
  privateCharacters=[d.character,...privateCharacters.filter(x=>x.id!==d.character.id)];
  $('characterForm').reset();setCharacterVoice(null);characterVoiceMessage('');characterPresetSource=null;renderCharacterStudio();msg.textContent='Saved @'+d.character.alias+'.';
 }catch(e){msg.textContent=e.message;}finally{characterSaving=false;syncCharacterVoiceControls()}
}
async function deleteCharacter(c){
 if(!confirm('Delete @'+c.alias+' from your character library? Existing generations are kept.'))return;
 try{
  await api('/api/characters/'+c.id,{method:'DELETE'});
  for(const url of [c.portrait,c.voice,c.motion])characterFiles.delete(url);
  privateCharacters=privateCharacters.filter(x=>x.id!==c.id);
  for(const kind of ['video','image']){
   const box=characterPromptBox(kind);
   box.value=box.value.replace(new RegExp('@'+c.alias+'(?![a-z0-9_])','gi'),'');
   scheduleCharacters(kind);
  }
  renderCharacterStudio();refreshCharacterPromptEditors();
 }catch(e){$('characterFormMsg').textContent=e.message}
}
function renderCharacterPicker(){
 const q=$('characterSearch').value.trim().toLowerCase(),rows=$('characterPickerCards');
 rows.replaceChildren(...characters().filter(c=>(c.name+' '+c.alias).toLowerCase().includes(q)).map(c=>characterCard(c,characterPickerKind)));
 $('characterPickerStatus').textContent=characterCatalogError||(!rows.children.length?'No matching characters.':'');
}
function openCharacterPicker(kind){
 characterPickerKind=kind;$('characterSearch').value='';renderCharacterPicker();
 $('characterPicker').showModal();void loadCharacters(true);
}
function insertCharacter(c,kind){
 const box=characterPromptBox(kind);
 if($('characterPicker').open)$('characterPicker').close();
 if(!characterTokens(box.value).some(x=>x.id===c.id)){
  const start=box.selectionStart??box.value.length,end=box.selectionEnd??start;
  const prefix=start&&!/\s$/.test(box.value.slice(0,start))?' ':'';
  box.setRangeText(prefix+'@'+c.alias+' ',start,end,'end');
  box.dispatchEvent(new Event('input',{bubbles:true}));
 }else scheduleCharacters(kind);
 box.focus();
}
function characterMentionEntries(){
 return characters().map(c=>({key:'character:'+c.id,kind:'Character',token:'@'+c.alias,filename:c.name,thumb:c.portrait}));
}
function charPlan(kind){
 const box=characterPromptBox(kind),selected=characterTokens(box.value),caps=normalizedClientCapabilities(characterModel(kind),kind);
 const groups=characterGroups(kind),wanted=[],notes=[];
 for(const c of selected){
  const role=kind==='image'?'image':caps.image.roles.find(x=>!['start_image','end_image'].includes(x));
  if(!caps.image.supported||!role)throw new Error('Choose a model that supports character image references. Frame-only models cannot reuse a character portrait.');
  wanted.push({c,type:'image',url:c.portrait,role});
  if(kind==='video'){
   if(c.voice){if(caps.audio.supported)wanted.push({c,type:'audio',url:c.voice,role:caps.audio.roles[0]||'audio_references'});else notes.push(c.name+': voice reference unsupported by this model.');}
   else if(c.voiceDescription)notes.push(c.name+': voice description only.');
   if(c.motion){if(caps.video.supported)wanted.push({c,type:'video',url:c.motion,role:defaultVideoRole(caps.video)});else notes.push(c.name+': motion clip unsupported; movement description only.');}
  }
 }
 for(const type of Object.keys(groups)){
  const base=groups[type].filter(x=>!x.characterId).length,n=wanted.filter(x=>x.type===type).length;
  if(n&&base+n>(caps[type].max||1))throw new Error('Too many '+type+' references for this model. Remove a character or other reference.');
 }
 const signature=JSON.stringify([characterModel(kind)?.id,selected.map(c=>c.id),wanted.map(x=>[x.c.id,x.type,x.role]),caps.image.formats,caps.image.maxBytes]);
 return {selected,wanted,notes,groups,signature,imageCap:caps.image};
}
function characterMatches(plan){
 return Object.keys(plan.groups).every(type=>{
  const items=plan.groups[type].filter(x=>x.characterId),wanted=plan.wanted.filter(x=>x.type===type);
  return items.length===wanted.length&&wanted.every(w=>items.some(x=>x.characterId===w.c.id&&x.role===w.role&&(type!=='image'||characterImageFits(x.file,plan.imageCap))));
 });
}
function scheduleCharacters(kind){
 const state=charStates[kind];clearTimeout(state.timer);state.seq++;state.ready='';
 state.timer=setTimeout(()=>syncCharacters(kind,state.seq),180);
}
async function syncCharacters(kind,seq){
 const state=charStates[kind];
 try{
  // A prompt can be edited before the first private character list finishes.
  if(!characterLoaded&&characterLoad)await characterLoad;
  if(seq!==state.seq)return;
  const plan=charPlan(kind);
  if(characterMatches(plan)){state.ready=plan.signature;characterStatus(kind,plan.notes.join(' '));return;}
  characterStatus(kind,'Preparing saved references…');
  const files=await Promise.all(plan.wanted.map(async w=>{
   const file=await characterFile(w.url,w.c.alias+'-'+w.type);
   return w.type==='image'?characterReferenceImage(file,plan.imageCap):file;
  }));
  if(seq!==state.seq)return;
  const now=charPlan(kind);if(now.signature!==plan.signature)throw new Error('Character selection changed. Try again.');
  // Re-check capacity before mutating the draft. Keep user-uploaded references.
  const before=mentionMap(kind);
  for(const items of Object.values(now.groups)){
   for(let i=items.length-1;i>=0;i--)if(items[i].characterId){const [old]=items.splice(i,1);URL.revokeObjectURL(old.url);}
  }
  for(let i=0;i<now.wanted.length;i++){
   const w=now.wanted[i],file=files[i];
   const item=kind==='image'?imageRefItem(file):w.type==='image'?freshReferenceItem(file,w.role):w.type==='video'?videoReferenceItem(file,w.role):{key:'a'+(++videoReferenceSeq),file,filename:file.name,url:URL.createObjectURL(file),role:w.role};
   item.role=w.role;item.characterId=w.c.id;now.groups[w.type].push(item);
  }
  renumberMentions(kind,before);
  if(kind==='image'){renderImageReferencePreview();updateImageCost();}
  else{renderReferencePreview();renderVideoReferenceList();renderAudioReferenceList();updateCost();}
  state.ready=now.signature;
  characterStatus(kind,now.notes.join(' '));
 }catch(e){if(seq===state.seq){state.ready='';characterStatus(kind,e.message,true);}}
}
function characterSubmissionReady(kind){
 const box=characterPromptBox(kind),groups=characterGroups(kind);
 const hasToken=characterTokens(box.value).length>0,attached=Object.values(groups).some(a=>a.some(x=>x.characterId));
 if(!hasToken&&!attached){
  // Do not silently generate if a saved alias could not be resolved.
  if(!characterLoaded&&[...box.value.matchAll(/(^|\s)@([a-z][a-z0-9_]+)/gi)].some(m=>!/^(image|video|audio)\d+$/i.test(m[2]))){
   if(characterLoad){characterStatus(kind,'Loading character library…');return false}
   if(characterCatalogError){characterStatus(kind,characterCatalogError,true);return false}
  }
  return true;
 }
 try{const plan=charPlan(kind);if(charStates[kind].ready===plan.signature&&characterMatches(plan))return true;}
 catch(e){characterStatus(kind,e.message,true);return false;}
 scheduleCharacters(kind);
 characterStatus(kind,'Preparing references. Review the price and click Generate again.');
 return false;
}
function characterPrompt(kind,prompt){
 const selected=characterTokens(prompt);if(!selected.length)return prompt;
 const plan=charPlan(kind);if(!characterMatches(plan))throw new Error('Character references changed. Review them before generating.');
 const notes=[];
 for(const c of selected){
  const tokens=Object.values(plan.groups).flat().filter(x=>x.characterId===c.id).map(x=>mentionToken(kind,x.key)).filter(Boolean);
  prompt=prompt.replace(new RegExp('(^|[\\s(\\[{"\'])@'+c.alias+'(?![a-z0-9_])','gi'),(_,prefix)=>prefix+c.name);
  notes.push(c.name+' ('+tokens.join(', ')+'): Maintain this character’s identity and appearance from the saved portrait.'+(c.appearance?' '+c.appearance:'')+(kind==='video'?(c.voiceDescription?' Voice: '+c.voiceDescription+'.':'')+(c.movement?' Movement: '+c.movement+'.':''):''));
 }
 return prompt+'\n\nCharacter continuity references:\n'+notes.join('\n');
}
function setupCharacterPromptEditors(){for(const id of ['prompt','imagePrompt'])setupCharacterPromptEditor($(id));}
function setupCharacters(){
 if($('characterForm').dataset.ready)return;
 $('characterForm').dataset.ready='1';
 $('characterForm').addEventListener('submit',saveCharacter);
 $('characterPortrait').onchange=()=>{const file=$('characterPortrait').files[0];if(file&&file.size>20*1024*1024){$('characterPortrait').value='';$('characterFormMsg').textContent='Portraits must be 20 MB or smaller.';}else if(file){$('characterPortraitChoice').value='';$('characterFormMsg').textContent='';}updateCharacterPreview()};
 $('characterPortraitChoice').onchange=()=>{$('characterPortrait').value='';updateCharacterPreview()};
 $('characterVoiceFile').onchange=()=>{
  const file=$('characterVoiceFile').files[0];if(!file)return;
  if(file.size>CHARACTER_VOICE_LIMIT){$('characterVoiceFile').value='';characterVoiceMessage('Voice files must be 2 MB or smaller.',true);return;}
  setCharacterVoice(file);characterVoiceMessage('');
 };
 $('characterRecordBtn').onclick=startCharacterRecording;
 $('characterVoiceRemove').onclick=()=>{$('characterVoiceFile').value='';setCharacterVoice(null);characterVoiceMessage('');};
 window.addEventListener('pagehide',()=>cancelCharacterRecording());
 document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelCharacterRecording('Recording cancelled when you left the page.');});
 $('characterSearch').oninput=renderCharacterPicker;
 for(const kind of ['video','image']){
  characterPromptBox(kind).addEventListener('input',()=>scheduleCharacters(kind));
  $(kind==='image'?'imageModel':'model').addEventListener('change',()=>scheduleCharacters(kind));
 }
 void loadCharacters();
}
