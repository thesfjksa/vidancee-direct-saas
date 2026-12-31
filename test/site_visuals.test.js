'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {once}=require('node:events');

const root=path.resolve(__dirname,'..');
const read=rel=>fs.readFileSync(path.join(root,rel),'utf8');
const pages=['landing.html','pricing.html','compare.html','index.html','developers.html','developer-docs.html','admin.html'];
const artNames=['video','image','cartoon','voice','upscale','video-tools','library','developer','credits'];
const homeArt=['home-blue-hour','lanterns','lanterns-mobile','home-coastal-drive','home-blue-glass','home-recording-booth'];
const sprite=read('public/assets/site-art/glyphs.svg');

test('site-wide pictorial system uses small local SVG illustrations and accessible glyphs',()=>{
 for(const name of artNames){
  const file='public/assets/site-art/'+name+'.svg';
  const svg=read(file);
  assert.match(svg,/<svg\b[^>]*viewBox="0 0 256 224"/,'missing SVG viewport: '+name);
  assert.match(svg,/<linearGradient/,'illustration lacks a custom layered design: '+name);
  assert.match(svg,/<g filter="url\(#shadow\)"/,'illustration lacks depth: '+name);
  assert.doesNotMatch(svg.replace('xmlns="http://www.w3.org/2000/svg"',''),/<script\b|<foreignObject\b|xlink:href=|(?:href|src)="https?:/i,'unsafe external SVG content: '+name);
  assert.ok(fs.statSync(path.join(root,file)).size<8000,'oversized icon '+name);
 }
 assert.match(sprite,/<symbol id="speech"/);
 for(const name of ['overview','users','generations','plans','credits','storage','provider','activity','history','video','image','library','security','refresh','cloning']){
  assert.ok(sprite.includes('<symbol id="'+name+'"'),'missing glyph '+name);
 }
 assert.doesNotMatch(sprite.replace('xmlns="http://www.w3.org/2000/svg"',''),/<script\b|<foreignObject\b|(?:href|src)="https?:/i);
 assert.ok(fs.statSync(path.join(root,'public/assets/site-art/glyphs.svg')).size<14000);
});

test('primary pages use local artwork and shared styles where applicable',()=>{
 const css=read('public/site-visuals.css');
 assert.match(css,/@media\(max-width:680px\)/);
 assert.match(css,/@media\(max-width:740px\)/);
 assert.match(css,/prefers-reduced-motion:reduce/);
 for(const filename of pages){
  const html=read('public/'+filename);
  if(filename!=='landing.html')assert.ok(html.includes('/site-visuals.css?v=20261123-visuals1'),'missing stylesheet from '+filename);
  const assetRefs=[...html.matchAll(/\/assets\/site-art\/([\w-]+)\.svg/g)];
  assert.ok(assetRefs.length>0,'no illustrations or custom icons in '+filename);
  for(const [,name] of assetRefs){
   assert.ok(name==='glyphs'||artNames.includes(name),'missing art '+name+' in '+filename);
   assert.ok(fs.existsSync(path.join(root,'public/assets/site-art',name+'.svg')));
  }
  const glyphRefs=[...html.matchAll(/\/assets\/site-art\/glyphs\.svg#([\w-]+)/g)];
  for(const [,name] of glyphRefs)assert.ok(sprite.includes('<symbol id="'+name+'"'),'undefined glyph '+name+' in '+filename);
 }
});

test('creative studios, marketing cards, developer pages, and admin navigation retain their actions',()=>{
 const app=read('public/index.html');
 for(const title of ['Create video','Create image','Create cartoon'])assert.match(app,new RegExp('<strong(?: id="videoComposerTitle")?>'+title+'</strong>[\\s\\S]{0,250}cmm-creator-art'));
 for(const name of ['speech','dialogue','voice-changer','dubbing','cloning']){
  assert.ok(app.includes('data-voice-tool="'+name+'"'));
  assert.ok(app.includes("setVoiceTool('"+name+"')"));
 }
 assert.match(app,/id="voicePickerDialog"/);
 assert.match(app,/id="videoToolForm"/);
 for(const id of ['voices','library','plans','credits','claude','account'])assert.ok(app.includes('id="'+id+'"'));
 const landing=read('public/landing.html');
 for(const name of homeArt)assert.ok(landing.includes('/assets/site-art/'+name+'.webp'),'missing artwork '+name);
 for(const route of ['/app','/app?signup=1','/app#images','/app#voices','/app#video-tools','/app#cartoon','/pricing','/compare','/developers']){
  assert.ok(landing.includes('href="'+route+'"'),'missing landing link '+route);
 }
 for(const file of ['pricing.html','compare.html'])assert.match(read('public/'+file),/class="cmm-marketing-hero cmm-visual"/);
 assert.match(read('public/developers.html'),/class="cmm-dev-art cmm-visual"/);
 assert.match(read('public/developer-docs.html'),/class="cmm-doc-art cmm-visual"/);
 const admin=read('public/admin.html');
 assert.doesNotMatch(admin,/data-tab="(?:aividHistory|longAiVideoTests)"/);
 for(const name of ['overview','users','generations','plans','credits','storage','provider','activity']){
  const re=new RegExp('data-tab="'+name+'"[^>]*>[\\s\\S]{0,150}glyphs\\.svg#');
  assert.match(admin,re,'admin menu missing icon: '+name);
 }
});

test('hero uses a fast-start full HD film within the old preview budget',()=>{
 const asset=name=>path.join(root,'public/assets/site-art',name);
 const movie=fs.readFileSync(asset('lanterns.mp4'));
 const oldPreview=fs.statSync(path.join(root,'public/assets/showcase/rooftops-at-dusk.mp4'));
 assert.ok(movie.length<=oldPreview.size);
 assert.ok(fs.statSync(asset('lanterns-mobile.webp')).size<25000);
 assert.ok(fs.statSync(asset('lanterns.webp')).size<80000);
 const moov=movie.indexOf('moov');
 assert.ok(moov>0&&moov<movie.indexOf('mdat'));
 // The H.264 visual sample entry carries the encoded width and height after its 24-byte prefix.
 const avc=movie.indexOf('avc1',moov);
 assert.ok(avc>moov);
 assert.equal(movie.readUInt16BE(avc+28),1920);
 assert.equal(movie.readUInt16BE(avc+30),1080);
});

test('HTTP routes serve the homepage and local artwork with correct MIME types',async t=>{
 process.env.PORT='0';process.env.HOST='127.0.0.1';process.env.WORKER_ENABLED='false';delete process.env.CANONICAL_URL;
 const db=require('../src/db.js');db.dbConfigured=()=>false;
 const server=require('../server.js');
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 if(!server.listening)await once(server,'listening');
 const get=(uri,{method='GET',headers={}}={})=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port:server.address().port,path:uri,method,headers:{host:'cmmtools.site',...headers}},res=>{
   const body=[];res.on('data',c=>body.push(c));res.on('end',()=>resolve({status:res.statusCode,type:res.headers['content-type'],headers:res.headers,body:Buffer.concat(body)}));
  });
  req.on('error',reject);req.end();
 });
 for(const name of [...artNames,'glyphs']){
  const r=await get('/assets/site-art/'+name+'.svg');
  assert.equal(r.status,200,'asset missing: '+name);
  assert.match(r.type,/image\/svg\+xml/,'wrong mime for '+name);
  assert.ok(r.body.toString('utf8').startsWith('<svg'),'not an SVG '+name);
 }
 const home=await get('/');
 assert.equal(home.status,200);
 assert.match(home.body.toString(),/Make what you imagine/);
 for(const name of homeArt){
  const r=await get('/assets/site-art/'+name+'.webp');
  assert.equal(r.status,200,'asset missing: '+name);
  assert.match(r.type,/image\/webp/);
  assert.equal(r.body.toString('ascii',8,12),'WEBP');
 }
 const film='/assets/site-art/lanterns.mp4';
 assert.ok(home.body.toString().includes('data-src="'+film+'"'));
 const header=await get(film,{headers:{range:'bytes=0-31'}});
 assert.equal(header.status,206);
 assert.equal(header.type,'video/mp4');
 assert.equal(header.body.toString('ascii',4,8),'ftyp');
 const clips=[...home.body.toString().matchAll(/data-clip="([\w-]+)"/g)].map(match=>match[1]);
 assert.equal(new Set(clips).size,13);
 for(const clip of clips){
  const poster=await get('/assets/showcase/'+clip+'.webp',{method:'HEAD'});
  assert.equal(poster.status,200);
  assert.equal(poster.type,'image/webp');
  const uri='/assets/showcase/'+clip+'.mp4';
  const video=await get(uri,{headers:{range:'bytes=0-31'}});
  assert.equal(video.status,206);
  assert.equal(video.type,'video/mp4');
  assert.match(video.headers['content-range'],/^bytes 0-31\/\d+$/);
  assert.equal(video.body.length,32);
  assert.equal(video.body.toString('ascii',4,8),'ftyp');
 }
 const invalid=await get('/assets/showcase/rooftops-at-dusk.mp4',{headers:{range:'bytes=999999999-'}});
 assert.equal(invalid.status,416);
 const css=await get('/site-visuals.css?v=20261123-visuals1');
 assert.equal(css.status,200);assert.match(css.type,/text\/css/);
 assert.match(css.body.toString(),/cmm-marketing-hero/);
});

test('design engineering pass keeps the studio cache key and core interaction affordances',()=>{
 const app=read('public/index.html');
 const css=read('public/site-visuals.css');
 const cinema=read('public/cinema-planner.css');
 assert.match(app,/site-visuals\.css\?v=20261123-visuals1-20261223-workspace/);
 assert.match(app,/aria-current="page" data-section="create"/);
 assert.ok(app.includes("x.setAttribute('aria-current','page')"));
 assert.ok(app.includes("x.removeAttribute('aria-current')"));
 assert.ok(css.includes('scrollbar-width:thin;scrollbar-color:#526b7b'));
 assert.ok(css.includes('grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr))'));
 assert.ok(css.includes('--cmm-press-duration:120ms'));
 assert.ok(css.includes('body:has(#shell:not(.hide)) .wa-fab::before{animation:none}'));
 assert.ok(cinema.includes('max-height:calc(100dvh - 36px)'));
 assert.ok(cinema.includes('overscroll-behavior:contain'));
 assert.ok(cinema.includes('prefers-reduced-motion:reduce'));
});

test('workspace uses one prompt-first composer, navigation rail and full-width history',()=>{
 const app=read('public/index.html'),css=read('public/site-visuals.css');
 assert.ok(app.includes('id="workspaceTitle"'));
 assert.ok(app.includes('class="workspace-nav-label"'));
 assert.ok(app.indexOf('class="block video-prompt-block"')<app.indexOf('id="videoReferencesBlock"'));
 assert.ok(app.indexOf('id="videoReferencesBlock"')<app.indexOf('class="block video-settings-block"'));
 assert.equal((app.match(/id="sharedVideoComposer"/g)||[]).length,1);
 assert.ok(css.includes('--workspace-rail:162px'));
 assert.ok(css.includes('#shell #create #videoStudioLayout{display:flex;flex-direction:column'));
});

test('retired standalone upscaler is absent from customer navigation, cards and marketing; Library retains history',()=>{
 const app=read('public/index.html'),landing=read('public/landing.html'),pricing=read('public/pricing.html');
 assert.doesNotMatch(app,/id="upscaler(?:Nav)?"|startUpscale\(|createUpscale\(|\/api\/upscales/);
 assert.doesNotMatch(landing,/\/app#upscaler|<h3>Upscaler<\/h3>/);
 assert.doesNotMatch(pricing,/upscaling to 4K|The Upscaler/);
 assert.match(app,/function renderLibrary\(\)\{\s*updateGallery\(\s*'libraryGallery',\s*generations,/);
 assert.match(app,/Upscaled to/);
});
