/* CMM Cinema Studio: visual prompt direction, using existing CMM artwork.
   No provider requests, extra charges, external assets or native-control claims. */
(function(root){
  'use strict';
  const moves=['Static tripod','Slow dolly in','Slow dolly out','Tracking left','Tracking right','Pan left','Pan right','Tilt up','Tilt down','Crane up','Crane down','Orbit clockwise','Orbit counterclockwise','Handheld','Steadicam follow','Rack focus','Dolly zoom','Whip pan','Overhead descent','Low-angle rise','Push past foreground','Pull back to reveal','Side tracking','Aerial reveal'];
  const sizes=['Extreme wide','Wide','Full body','Medium wide','Medium','Medium close-up','Close-up','Extreme close-up','Over-the-shoulder','Point of view','Insert detail'];
  const lenses=['14mm ultra-wide','24mm wide','35mm natural wide','50mm standard','85mm portrait','135mm telephoto','Anamorphic'];
  const lights=['Natural daylight','Golden hour','Blue hour','Soft window light','Low-key chiaroscuro','High-key studio','Neon practicals','Backlit silhouette','Overcast diffuse','Candlelight'];
  const looks=['Natural cinema','Watercolor animation','Hand-drawn ink','35mm film grain','Black and white','Editorial commercial','Documentary realism','Stylized 3D'];
  const genres=['Drama','Romance','Thriller','Noir','Adventure','Comedy','Science fiction','Documentary','Fantasy','Horror','Western'];
  const eras=['Contemporary','1920s','1950s','1970s','1990s','Near future','Period historical'];
  const tempos=['Slow and contemplative','Measured','Fast and energetic','Suspenseful build','Rhythmic montage'];
  const cameras=['Digital cinema','35mm film camera','16mm film camera','Large format cinema','Vintage camcorder','Action camera'];
  const apertures=['f/1.4 shallow focus','f/2.8 soft background','f/5.6 balanced depth','f/11 deep focus'];
  const palettes=[
    {name:'Amber dusk',colors:['#241c28','#7e4340','#d89c62','#f6d39a'],filter:'sepia(.26) saturate(1.1)'},
    {name:'Midnight cobalt',colors:['#081324','#133856','#266f9b','#9dc6d8'],filter:'hue-rotate(12deg) saturate(.8)'},
    {name:'Teal & copper',colors:['#153b41','#487c7d','#a85f41','#f2b37c'],filter:'saturate(1.28)'},
    {name:'Muted earth',colors:['#272a23','#5b6752','#9a8a67','#d4c7a5'],filter:'sepia(.32) saturate(.55)'},
    {name:'Silver monochrome',colors:['#141419','#44444a','#919198','#e5e5e5'],filter:'grayscale(1) contrast(1.18)'},
    {name:'Lavender haze',colors:['#29243a','#665976','#b08ca7','#f0d5dd'],filter:'sepia(.15) hue-rotate(300deg) saturate(.7)'},
    {name:'Polar blue',colors:['#122938','#597687','#9eb8c5','#e7eff1'],filter:'saturate(.6) brightness(1.15)'},
    {name:'Vivid neon',colors:['#211634','#5a2693','#d32e91','#25d3d7'],filter:'saturate(1.65) contrast(1.1)'}
  ];
  const clean=v=>String(v||'').trim();
  const formatFields=(pairs)=>pairs.filter(x=>clean(x[1])).map(x=>x[0]+': '+clean(x[1])+'.').join(' ');
  function compose(input){
    const shots=Array.isArray(input.shots)?input.shots:[];
    if(!shots.length||shots.some(s=>!clean(s.action)))return '';
    const blocks=[];
    if(clean(input.continuity))blocks.push('Maintain continuity across shots: '+clean(input.continuity));
    const film=formatFields([['Genre',input.genre],['Era',input.era],['Pacing',input.tempo],['Visual style',input.look],['Color palette',input.palette]]);
    if(film)blocks.push(film);
    shots.forEach((s,i)=>{
      const direction=formatFields([['Framing',s.size],['Camera movement',s.move],['Camera look',s.camera],['Lens look',s.lens],['Aperture look',s.aperture],['Lighting',s.light]]);
      blocks.push((shots.length>1?'Shot '+(i+1)+': ':'')+clean(s.action)+(direction?'\n'+direction:''));
    });
    if(shots.length>1)blocks.push('Follow the shot order; preserve character identity, wardrobe and environment unless a shot explicitly changes them.');
    return blocks.join('\n\n');
  }
  function fits(prompt,limit){return Boolean(prompt&&prompt.length<=(Number(limit)>0?Number(limit):50000));}
  function basePrompt(current,lastApplied,lastBase){return current===lastApplied?lastBase:current;}
  const fresh=()=>({genre:'',era:'',tempo:'',look:'',palette:'',move:'',size:'',camera:'',lens:'',aperture:'',light:'',continuity:'',shots:[]});
  function planPrompt(settings,base){
    const palette=palettes.find(p=>p.name===settings.palette);
    const shotFields=Object.fromEntries(['move','size','camera','lens','aperture','light'].map(k=>[k,settings[k]]));
    const shots=settings.shots.length?settings.shots.map(s=>({...shotFields,...Object.fromEntries(Object.entries(s).filter(([,v])=>clean(v)))})):[{...shotFields,action:base}];
    return compose({...settings,palette:palette?palette.name+' ('+palette.colors.join(', ')+')':settings.palette,shots});
  }
  if(typeof module==='object'&&module.exports){module.exports={compose,fits,moves,planPrompt,basePrompt,fresh,palettes};return;}
  const doc=root.document;if(!doc)return;
  function init(){
    const el=id=>doc.getElementById(id), panel=el('cinemaPlanner'), dialog=el('cinemaDirector'), launcher=el('cinemaLauncher'), prompt=el('prompt'), status=el('cinemaStatus');
    if(!panel||!dialog||!launcher||!prompt||!status)return;
    // Match the app's other native dialogs: place the modal outside the scrollable creator.
    doc.body.append(dialog);
    const make=(tag,cls,text)=>{const n=doc.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n;};
    const iconPaths={"film":"<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4\"/>","camera":"<rect x=\"3\" y=\"6\" width=\"13\" height=\"12\" rx=\"2\"/><path d=\"m16 10 5-3v10l-5-3Z\"/>","plus":"<path d=\"M12 5v14M5 12h14\"/>","image":"<rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"3\"/><circle cx=\"8\" cy=\"8\" r=\"1.5\"/><path d=\"m3 17 5-5 4 4 4-6 5 7\"/>","audio":"<path d=\"M9 18V5l12-2v13M9 18c0 3-6 3-6 0s6-3 6 0ZM21 16c0 3-6 3-6 0s6-3 6 0Z\"/>","upload":"<path d=\"M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4\"/>","refresh":"<path d=\"M20 7v5h-5M4 17v-5h5M5 9a8 8 0 0 1 13-4l2 3M19 15a8 8 0 0 1-13 4l-2-3\"/>","spark":"<path d=\"m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z\"/>","grid":"<rect x=\"3\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"3\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/><rect x=\"14\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\"/>","check":"<path d=\"m5 12 4 4L19 6\"/>","clock":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/>","light":"<path d=\"M9 18h6m-5 3h4M8 14a6 6 0 1 1 8 0l-1 2H9z\"/>","color":"<path d=\"M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1-4c-1-1 0-3 2-3h2a3 3 0 0 0 3-3 9 9 0 0 0-9-8Z\"/><path d=\"M7 10h.01M11 7h.01M16 8h.01M6 14h.01\" stroke-width=\"3\"/>","shots":"<rect x=\"3\" y=\"5\" width=\"8\" height=\"6\" rx=\"1\"/><rect x=\"13\" y=\"5\" width=\"8\" height=\"6\" rx=\"1\"/><rect x=\"3\" y=\"13\" width=\"8\" height=\"6\" rx=\"1\"/><rect x=\"13\" y=\"13\" width=\"8\" height=\"6\" rx=\"1\"/>","close":"<path d=\"m6 6 12 12M18 6 6 18\"/>","trash":"<path d=\"M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7\"/>","lens":"<circle cx=\"12\" cy=\"12\" r=\"9\"/><circle cx=\"12\" cy=\"12\" r=\"4\"/><path d=\"m12 3 4 6m5 3-6 4m-3 5-4-6m-5-3 6-4\"/>","move":"<path d=\"M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3m12-6 3 3-3 3\"/>","framing":"<path d=\"M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" rx=\"1\"/>","arrow":"<path d=\"M7 17 17 7M7 7h10v10\"/>","style":"<path d=\"m3 17 4 4L21 7l-4-4Z M13 7l4 4\"/>"};
    const iconFor=label=>({'Camera':'camera','Film':'film','Lighting':'light','Color':'color','Shots':'shots','Movement':'move','Framing':'framing','Camera look':'camera','Lens':'lens','Depth of field':'lens','Genre':'film','Era':'clock','Pacing':'clock','Visual style':'style','Open studio':'arrow','Apply saved direction to prompt':'check','Close ×':'close','+ Add shot':'plus','Remove':'trash','Reset all':'refresh','Save direction':'check','Apply direction':'check'})[label]||'spark';
    function glyph(key){const node=doc.createElementNS('http://www.w3.org/2000/svg','svg');node.setAttribute('class','cine-action-icon');node.setAttribute('viewBox','0 0 24 24');node.setAttribute('fill','none');node.setAttribute('stroke','currentColor');node.setAttribute('stroke-width','1.7');node.setAttribute('stroke-linecap','round');node.setAttribute('stroke-linejoin','round');node.setAttribute('aria-hidden','true');node.setAttribute('focusable','false');node.innerHTML=iconPaths[key]||iconPaths.spark;return node;}
    const button=(cls,text,fn)=>{const n=make('button',cls);n.type='button';if(text){n.append(glyph(iconFor(text)),make('span','',text));n.setAttribute('aria-label',text);}if(fn)n.addEventListener('click',fn);return n;};
    const art='/assets/site-art/', still='/assets/showcase/';
    const defaultImage=art+'home-blue-hour.webp';
    const tabs=[
      ['camera','Camera','move','Camera movement'],
      ['film','Film','genre','Film setup'],
      ['light','Lighting','light','Lighting'],
      ['color','Color','palette','Color grade'],
      ['story','Shots',null,'Storyboard']
    ];
    const groups={camera:[['move','Movement',moves],['size','Framing',sizes],['camera','Camera look',cameras],['lens','Lens',lenses],['aperture','Depth of field',apertures]],film:[['genre','Genre',genres],['era','Era',eras],['tempo','Pacing',tempos],['look','Visual style',looks]],light:[['light','Light source',lights]],color:[['palette','Palette',palettes.map(p=>p.name)]]};
    const exampleImages={
      genre:[still+'through-the-forest.webp',art+'home-blue-hour.webp',still+'courtyard.webp',still+'rainy-street.webp',still+'alpine-traverse.webp',still+'birthday-surprise.webp',art+'home-coastal-drive.webp',still+'rooftops-at-dusk.webp',still+'winter-sleigh-ride.webp',still+'courtyard.webp',still+'across-the-snow.webp'],
      size:[still+'alpine-traverse.webp',still+'rooftops-at-dusk.webp',still+'into-the-whiteout.webp',still+'through-the-forest.webp',still+'mall-visit.webp',defaultImage,still+'footprints-in-snow.webp',still+'footprints-in-snow.webp',still+'mall-visit.webp',art+'home-coastal-drive.webp',art+'home-blue-glass.webp'],
      light:[still+'above-the-field.webp',still+'rooftops-at-dusk.webp',defaultImage,still+'birthday-surprise.webp',still+'courtyard.webp',art+'home-blue-glass.webp',art+'home-recording-booth.webp',defaultImage,still+'alpine-traverse.webp',art+'lanterns.webp'],
      look:[art+'home-coastal-drive.webp',null,null,defaultImage,still+'rainy-street.webp',art+'home-blue-glass.webp',still+'rooftops-at-dusk.webp',still+'winter-sleigh-ride.webp']
    };
    const motionKind=v=>/orbit/i.test(v)?'orbit':/dolly zoom/i.test(v)?'zoom':/dolly in|push/i.test(v)?'in':/dolly out|pull back/i.test(v)?'out':/left/i.test(v)?'left':/right|side tracking/i.test(v)?'right':/up|rise/i.test(v)?'up':/down|descent|aerial/i.test(v)?'down':/handheld|steadicam|whip/i.test(v)?'shake':/focus/i.test(v)?'focus':'static';
    let saved=fresh(), draft=fresh(), active='camera', sub='move', lastApplied='', lastBase='', returnFocus=null;
    const copy=v=>JSON.parse(JSON.stringify(v));
    function summary(key,state){
      if(key==='story')return state.shots.length?state.shots.length+' shots':'Single shot';
      const values=groups[key].map(g=>state[g[0]]).filter(Boolean);
      return values.length?values[0]+(values.length>1?' +'+(values.length-1):''):'Auto';
    }
    function hasDirection(state){return Object.entries(state).some(([k,v])=>k==='shots'?v.length>0:Boolean(clean(v)));}
    function renderLauncher(){
      launcher.replaceChildren();
      const heading=make('div','cmm-cine-launch-head');heading.append(make('strong','','Director controls'),button('cmm-cine-link','Open studio',()=>open('camera')));launcher.append(heading);
      const choices=make('div','cmm-cine-launch-grid');
      const launchTabs=[['camera','Camera','move'],['lens','Lens','lens'],['light','Lighting'],['film','Film'],['color','Color']];
      launchTabs.forEach(([key,label,field])=>{
        const value=key==='lens'?(saved.lens||'Auto'):summary(key,saved);
        const b=button('cmm-cine-launch-chip','',()=>open(key==='lens'?'camera':key,field));
        b.setAttribute('aria-label',label+' · '+value);
        const artTile=make('span','cmm-cine-launch-art');const preview=make('img');preview.src=({camera:defaultImage,lens:still+'footprints-in-snow.webp',film:still+'rainy-street.webp',light:still+'rooftops-at-dusk.webp',color:art+'home-blue-glass.webp'})[key];preview.alt='';preview.loading='lazy';artTile.append(preview,glyph(iconFor(label)));
        b.append(artTile,make('span','cmm-cine-chip-name',label),make('span','cmm-cine-chip-value',value));
        if(value!=='Auto')b.classList.add('is-set');
        choices.append(b);
      });launcher.append(choices);
      const story=make('div','cmm-cine-story-strip');const storyHead=make('div','cmm-cine-launch-head');storyHead.append(make('strong','','Storyboard'),button('cmm-cine-link','+ Add shot',()=>open('story',null,true)));story.append(storyHead);
      const track=make('div','cmm-cine-story-track');
      (saved.shots.length?saved.shots:[{action:'Describe your scene in the prompt below',size:'Single scene'}]).forEach((shot,index)=>{const card=button('cmm-cine-story-card','',()=>open('story'));card.setAttribute('aria-label','Edit shot '+(index+1));const top=make('span','cmm-cine-story-number');top.append(glyph('shots'),make('span','',String(index+1).padStart(2,'0')));card.append(top,make('strong','',shot.size||'Shot '+(index+1)),make('span','cmm-cine-story-text',shot.action||'Describe the shot'));track.append(card);});
      story.append(track);launcher.append(story);
      if(hasDirection(saved))launcher.append(button('cmm-cine-link','Apply saved direction to prompt',()=>{const error=applySettings(saved);notify(error||'Direction applied. Review your prompt and credit quote before generating.');if(!error)prompt.focus();}));
    }
    function notify(msg){status.textContent=msg;status.hidden=!msg;}
    function open(key,field,addShot=false){
      if(typeof dialog.showModal!=='function'){notify('This browser does not support Cinema Studio. Update your browser to use it.');return;}
      returnFocus=doc.activeElement;draft=copy(saved);active=key;sub=field||groups[key]?.[0][0]||'';if(addShot&&draft.shots.length<12)draft.shots.push({action:'',move:'',size:''});renderDialog();dialog.showModal();
    }
    function close(){dialog.close();}
    dialog.addEventListener('close',()=>{if(returnFocus?.isConnected)returnFocus.focus();});
    function chooseGroup(key){active=key;sub=groups[key]?.[0][0]||'';renderDialog();}
    function getIllustration(field,value,i){
      const tile=make('span','cmm-cine-thumb');tile.setAttribute('aria-hidden','true');
      const palette=palettes.find(p=>p.name===value);
      const path=field==='palette'?defaultImage:exampleImages[field]?.[i]===null?null:exampleImages[field]?.[i]||defaultImage;
      if(value&&path){const im=make('img');im.src=path;im.alt='';im.loading='lazy';im.decoding='async';tile.append(im);
        if(field==='move')tile.dataset.motion=motionKind(value);
        if(field==='lens'||field==='aperture'){
          im.style.transform='scale('+(field==='lens'?1+Math.max(i,0)*.10:1.18)+')';
          if(field==='aperture')im.style.filter='blur('+Math.max(0,3-i)+'px)';
        }
        if(field==='look'&&value==='Black and white')im.style.filter='grayscale(1)';
        if(palette)im.style.filter=palette.filter;
      }else tile.append(make('span','cmm-cine-thumb-type',value?value.split(' ').slice(0,2).join(' '):'Auto'));
      if(palette){const sw=make('span','cmm-cine-swatches');palette.colors.forEach(c=>{const n=make('i');n.style.background=c;sw.append(n);});tile.append(sw);}
      return tile;
    }
    function applySettings(settings){
      const base=basePrompt(prompt.value,lastApplied,lastBase), composed=planPrompt(settings,base);
      const model=typeof root.currentVideoModel==='function'?root.currentVideoModel():null;
      if(!composed)return 'Write a main prompt or describe every storyboard shot before applying.';
      if(!model)return 'Select an available video model in Video Studio first.';
      const max=Number(model.promptMaxChars)||50000;
      if(!fits(composed,max))return 'Direction exceeds the current model limit of '+max+' characters. Shorten your prompt or plan.';
      if(settings.shots.length&&base.trim()&&prompt.value!==composed&&!root.confirm('Replace the main prompt with this storyboard?'))return 'Storyboard not applied.';
      saved=copy(settings);lastBase=base;lastApplied=composed;
      prompt.value=composed;prompt.dispatchEvent(new root.Event('input',{bubbles:true}));return '';
    }
    function renderDialog(){
      dialog.replaceChildren();
      const shell=make('div','cmm-cine-shell');
      const header=make('header','cmm-cine-header');const title=make('div');const h=make('h2','','Cinema Studio');h.id='cinemaDirectorTitle';title.append(h,make('p','','Build the look and direction of your film.'));header.append(title,button('cmm-cine-close','Close ×',close));shell.append(header);
      const nav=make('nav','cmm-cine-nav');nav.setAttribute('aria-label','Director controls');
      tabs.forEach(([key,label])=>{const b=button('cmm-cine-tab',label,()=>chooseGroup(key));b.setAttribute('aria-pressed',String(key===active));nav.append(b);});shell.append(nav);
      const body=make('div','cmm-cine-body');shell.append(body);
      const inspector=make('section','cmm-cine-inspector');body.append(inspector);
      const frame=make('div','cmm-cine-frame');const img=make('img');img.alt='CMM cinematic preview scene';img.src=defaultImage;frame.append(img,make('span','cmm-cine-frame-label','STYLE REFERENCE'));inspector.append(frame);
      const selected=make('div','cmm-cine-selection');selected.append(make('p','','Your direction'));
      tabs.forEach(([key,label])=>{const line=make('div','cmm-cine-summary-line');line.append(make('span','',label),make('strong','',summary(key,draft)));selected.append(line);});inspector.append(selected);
      const picker=make('section','cmm-cine-picker');body.append(picker);
      const hint=make('p','cmm-cine-hint','');picker.append(hint);
      if(active==='story'){
        hint.textContent='Optional: describe multiple shots in order, with individual camera choices.';
        const row=make('div','cmm-cine-story-actions');row.append(button('cmm-cine-small','+ Add shot',()=>{if(draft.shots.length<12){draft.shots.push({action:'',move:'',size:''});renderDialog();}}));row.firstChild.disabled=draft.shots.length>=12;picker.append(row);
        const cont=make('label','cmm-cine-input','Continuity');const input=make('textarea');input.rows=2;input.maxLength=4000;input.placeholder='Character, wardrobe and location to preserve';input.value=draft.continuity;input.addEventListener('input',()=>{draft.continuity=input.value;});cont.append(input);picker.append(cont);
        draft.shots.forEach((shot,i)=>{
          const card=make('div','cmm-cine-shot');const head=make('div','cmm-cine-story-actions');head.append(make('strong','','Shot '+(i+1)),button('cmm-cine-small','Remove',()=>{draft.shots.splice(i,1);renderDialog();}));card.append(head);
          const a=make('textarea');a.rows=2;a.maxLength=4000;a.value=shot.action;a.placeholder='Describe this shot';a.setAttribute('aria-label','Shot '+(i+1)+' description');a.addEventListener('input',()=>shot.action=a.value);card.append(a);
          const grid=make('div','cmm-cine-shot-fields');
          [['move','Movement',moves],['size','Framing',sizes]].forEach(([k,label,options])=>{const l=make('label','cmm-cine-input',label);const s=make('select');['',...options].forEach(v=>{const o=make('option','',v||'Use film setting');o.value=v;s.append(o);});s.value=shot[k];s.addEventListener('change',()=>shot[k]=s.value);l.append(s);grid.append(l);});card.append(grid);picker.append(card);
        });
        if(!draft.shots.length)picker.append(make('p','cmm-cine-empty','No storyboard added. The main prompt will be used as a single shot.'));
      }else{
        const set=groups[active];const subnav=make('div','cmm-cine-subnav');
        if(set.length>1){set.forEach(([key,label])=>{const b=button('cmm-cine-subtab',label,()=>{sub=key;renderDialog();});b.setAttribute('aria-pressed',String(key===sub));subnav.append(b);});picker.append(subnav);}
        const [,label,values]=set.find(g=>g[0]===sub)||set[0];
        hint.textContent='Choose '+label.toLowerCase()+'. Preview examples are illustrative, not generated outputs.';
        const grid=make('div','cmm-cine-grid');
        ['',...values].forEach((v,index)=>{
          const b=button('cmm-cine-card','',()=>{const scroll=body.scrollTop;draft[sub]=v;renderDialog();dialog.querySelector('.cmm-cine-body').scrollTop=scroll;const replacement=dialog.querySelectorAll('.cmm-cine-card')[index];replacement?.focus({preventScroll:true});});
          b.setAttribute('aria-label',v||'Let model decide');b.setAttribute('aria-pressed',String(draft[sub]===v));const name=make('span','cmm-cine-card-name');name.append(glyph(v?iconFor(label):'spark'),make('span','',v||'Let model decide'));b.append(getIllustration(sub,v,index-1),name);grid.append(b);
        });picker.append(grid);
        const idx=values.indexOf(draft[sub]);if(idx>=0){const choice=getIllustration(sub,draft[sub],idx);const image=choice.querySelector('img');if(image){img.src=image.src;img.style.cssText=image.style.cssText;frame.dataset.motion=choice.dataset.motion||'static';}}
      }
      const footer=make('footer','cmm-cine-footer');
      const message=make('p','cmm-cine-dialog-status','Direction is added to your prompt. Model options and credit pricing stay unchanged.');message.setAttribute('role','status');
      const actions=make('div','cmm-cine-footer-actions');
      actions.append(button('cmm-cine-small','Reset all',()=>{draft=fresh();renderDialog();}),button('cmm-cine-primary',!prompt.value.trim()&&!draft.shots.length?'Save direction':'Apply direction',()=>{
        if(!prompt.value.trim()&&!draft.shots.length){
          saved=copy(draft);close();renderLauncher();notify(hasDirection(saved)?'Direction saved. Write your prompt, then select Apply saved direction to prompt.':'Direction reset.');return;
        }
        const error=applySettings(draft);
        if(error){message.textContent=error;return;}
        close();renderLauncher();notify('Direction applied. Review your prompt and credit quote before generating.');prompt.focus();
      }));
      footer.append(message,actions);shell.append(footer);dialog.append(shell);
    }
    renderLauncher();
  }
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',init,{once:true});else init();
})(typeof window==='object'?window:globalThis);
