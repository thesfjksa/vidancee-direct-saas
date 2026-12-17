/* Original CMM Tools cinematic prompt planner. No external requests or billing. */
(function(root){
  'use strict';
  const moves=['Static tripod','Slow dolly in','Slow dolly out','Tracking left','Tracking right','Pan left','Pan right','Tilt up','Tilt down','Crane up','Crane down','Orbit clockwise','Orbit counterclockwise','Handheld','Steadicam follow','Rack focus','Dolly zoom','Whip pan','Overhead descent','Low-angle rise','Push past foreground','Pull back to reveal','Side tracking','Aerial reveal'];
  const sizes=['Extreme wide','Wide','Full body','Medium wide','Medium','Medium close-up','Close-up','Extreme close-up','Over-the-shoulder','Point of view','Insert detail'];
  const lenses=['14mm ultra-wide','24mm wide','35mm natural wide','50mm standard','85mm portrait','135mm telephoto','Anamorphic'];
  const lights=['Natural daylight','Golden hour','Blue hour','Soft window light','Low-key chiaroscuro','High-key studio','Neon practicals','Backlit silhouette','Overcast diffuse','Candlelight'];
  const looks=['Natural cinema','Watercolor animation','Hand-drawn ink','35mm film grain','Black and white','Editorial commercial','Documentary realism','Stylized 3D'];
  function compose(input){
    const clean=v=>String(v||'').trim();
    const shots=Array.isArray(input.shots)?input.shots:[];
    if(!shots.some(s=>clean(s.action)))return '';
    if(shots.some(s=>!clean(s.action)))return '';
    const blocks=[];
    if(clean(input.continuity))blocks.push('Maintain continuity across shots: '+clean(input.continuity));
    if(clean(input.look))blocks.push('Visual style: '+clean(input.look)+'.');
    shots.forEach((s,i)=>{blocks.push('Shot '+(i+1)+': '+clean(s.action)+'\n'+[['Framing',s.size],['Camera movement',s.move],['Lens look',s.lens],['Lighting',s.light]].filter(x=>clean(x[1])).map(x=>x[0]+': '+clean(x[1])+'.').join(' '));});
    if(shots.length>1)blocks.push('Follow the shot order; preserve character identity, wardrobe and environment unless a shot explicitly changes them.');
    return blocks.join('\n\n');
  }
  function fits(prompt,limit){return Boolean(prompt&&prompt.length<=(Number(limit)>0?Number(limit):50000));}
  if(typeof module==='object'&&module.exports){module.exports={compose,fits,moves};return;}
  const doc=root.document;if(!doc)return;
  function init(){
    const panel=doc.getElementById('cinemaPlanner');if(!panel)return;
    const el=id=>doc.getElementById(id), list=el('cinemaShots'), status=el('cinemaStatus');
    const make=(tag,text)=>{const n=doc.createElement(tag);if(text)n.textContent=text;return n;};
    function select(label,options){
      const wrap=make('label',label), input=make('select');input.dataset.field=label.toLowerCase();const none=make('option','Model decides');none.value='';input.append(none);
      options.forEach(v=>{const o=make('option',v);o.value=v;input.append(o);});wrap.append(input);return wrap;
    }
    function renumber(){[...list.children].forEach((row,i)=>{row.querySelector('strong').textContent='Shot '+(i+1);row.querySelector('button').disabled=list.children.length===1;});el('cinemaAdd').disabled=list.children.length>=12;}
    function add(){
      if(list.children.length>=12)return;
      const row=make('div');row.className='cinema-shot';
      const head=make('div');head.className='cinema-shot-head';head.append(make('strong'));
      const remove=make('button','Remove');remove.type='button';remove.className='btn secondary';remove.addEventListener('click',()=>{if(list.children.length>1){row.remove();renumber();}});head.append(remove);row.append(head);
      const action=make('textarea');action.rows=2;action.maxLength=4000;action.placeholder='Describe the subject, setting and action in this shot';action.setAttribute('aria-label','Shot description');action.dataset.field='action';row.append(action);
      const grid=make('div');grid.className='cinema-grid';grid.append(select('Size',sizes),select('Move',moves),select('Lens',lenses),select('Light',lights));row.append(grid);list.append(row);renumber();
    }
    const style=el('cinemaLook');looks.forEach(v=>{const opt=make('option',v);opt.value=v;style.append(opt);});
    function build(){return compose({continuity:el('cinemaContinuity').value,look:style.value,shots:[...list.children].map(row=>Object.fromEntries([...row.querySelectorAll('[data-field]')].map(n=>[n.dataset.field,n.value])))});}
    function preview(){const prompt=build();el('cinemaPreview').value=prompt;status.textContent=prompt?prompt.length+' characters. Camera controls are prompt guidance, not guaranteed physical controls.':'Describe every shot before composing.';return prompt;}
    el('cinemaAdd').addEventListener('click',add);el('cinemaCompose').addEventListener('click',preview);
    el('cinemaApply').addEventListener('click',()=>{
      const prompt=preview(),target=el('prompt');if(!prompt||!target)return;
      const model=typeof root.currentVideoModel==='function'?root.currentVideoModel():null;
      if(!model){status.textContent='Choose an available video model first.';return;}
      const max=Number(model.promptMaxChars)||50000;
      if(!fits(prompt,max)){status.textContent='This prompt exceeds the selected model limit of '+max+' characters. Shorten the shot plan.';return;}
      if(target.value.trim()&&target.value!==prompt&&!root.confirm('Replace your current video prompt with this shot plan?'))return;
      target.value=prompt;target.dispatchEvent(new Event('input',{bubbles:true}));status.textContent='Applied. Review model, duration, references and credit quote before generating.';target.focus();
    });
    el('cinemaReset').addEventListener('click',()=>{if(!root.confirm('Clear the current cinema plan?'))return;list.replaceChildren();el('cinemaContinuity').value='';style.value='';el('cinemaPreview').value='';status.textContent='';add();});
    add();
  }
  if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',init,{once:true});else init();
})(typeof window==='object'?window:globalThis);
