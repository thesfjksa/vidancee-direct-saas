'use strict';
const assert=require('node:assert/strict');
const {existsSync,readFileSync,mkdirSync}=require('node:fs');
const {join,extname}=require('node:path');
const {chromium}=require('playwright-core');

const origin='https://cmmtools.test';
const pages=[
 ['landing','/','landing.html'],
 ['pricing','/pricing','pricing.html'],
 ['compare','/compare','compare.html'],
 ['developers','/developers','developers.html'],
 ['api-docs','/developers/docs','developer-docs.html'],
 ['admin','/admin-console','admin.html']
];
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
 '.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp','.woff2':'font/woff2','.mp4':'video/mp4'};
const root=join(process.cwd(),'public');
const out=join(process.cwd(),'artifacts','site-visuals');
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  mkdirSync(out,{recursive:true});
  const tab=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
  const broken=[];
  await tab.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin!==origin)return route.abort();
   if(url.pathname==='/api/price-examples')return route.fulfill({json:{
    video:[{name:'Example video model',seconds:11,resolution:'720p',credits:120}],
    image:[{name:'Example image model',credits:20}],
    perSecond:[{name:'Example Seedance model',minSeconds:5,maxSeconds:5,minCredits:50,maxCredits:50,perSecondFrom:10,perSecondTo:10}],
   }});
   if(url.pathname.startsWith('/api/'))return route.fulfill({json:{ok:true,items:[],plans:[],generations:[],user:null,stats:{},pricing:[]}});
   const mapping=pages.find(([,uri])=>uri===url.pathname);
   const file=mapping?join(root,mapping[2]):join(root,url.pathname.replace(/^\//,''));
   if(!existsSync(file))return route.fulfill({status:404,body:'Not found'});
   return route.fulfill({status:200,contentType:mime[extname(file)]||'application/octet-stream',body:readFileSync(file)});
  });
  tab.on('response',response=>{
   if(/\/assets\/(?:site-art|showcase)\//.test(response.url())&&response.status()>=400)broken.push(response.url()+' '+response.status());
  });
  for(const [name,uri] of pages){
   for(const [mode,width,height] of [['desktop',1440,900],['mobile',390,844]]){
    await tab.setViewportSize({width,height});
    if(name==='landing')await tab.emulateMedia({reducedMotion:'reduce'});
    await tab.goto(origin+uri,{waitUntil:'domcontentloaded'});
    await tab.evaluate(()=>document.fonts.ready);
    const visuals=await tab.locator('img[src^="/assets/site-art/"]').evaluateAll(async imgs=>{
     for(const img of imgs){
      img.loading='eager';
      try{await img.decode()}catch{}
     }
     return imgs.map(img=>({src:img.getAttribute('src'),ok:img.complete&&img.naturalWidth>0}));
    });
    assert(visuals.length>0,name+' has no pictorial illustrations');
    assert(visuals.every(img=>img.ok),name+' has a broken visual: '+JSON.stringify(visuals.filter(img=>!img.ok)));
    const doc=await tab.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:window.innerWidth}));
    assert(doc.scroll<=doc.width+3,name+' '+mode+' horizontal overflow '+JSON.stringify(doc));
    if(name==='pricing'){
     const prices=tab.locator('#credits');
     await prices.getByText('Example video model',{exact:true}).waitFor();
     await prices.getByText('Example Seedance model',{exact:true}).waitFor();
     assert.equal(await prices.getByText('Example image model',{exact:true}).count(),0);
     assert.equal(await prices.locator('table').count(),2);
     assert.equal(await tab.locator('.plan-compare').count(),1);
    }
    if(name==='landing'){
     assert.equal(await tab.locator('.hero-image').getAttribute('fetchpriority'),'high');
     assert.equal(await tab.locator('.hero-motion').getAttribute('src'),null,'reduced motion skips background download');
     const poster=await tab.locator('.hero-image').evaluate(img=>new URL(img.currentSrc).pathname);
     assert.equal(poster,'/assets/site-art/lanterns'+(mode==='mobile'?'-mobile':'')+'.webp');
     await tab.getByRole('button',{name:'Watch reel',exact:true}).click();
     const player=tab.locator('.clip-dialog');
     await player.getByRole('button',{name:'Next clip'}).click();
     assert.equal(await player.locator('video').getAttribute('src'),'/assets/showcase/across-the-snow.mp4');
     await tab.keyboard.press('Escape');
     await player.locator('video:not([src])').waitFor({state:'attached'});
     assert.equal(await tab.locator('.hero-motion').getAttribute('src'),null);
     const cards=await tab.locator('.feature-card').evaluateAll(links=>links.map(link=>link.getAttribute('href')));
     assert.deepEqual(cards,['/app','/app#images','/app#voices']);
     assert.equal(await tab.getByRole('link',{name:'View pricing'}).getAttribute('href'),'/pricing');
     if(mode==='mobile'){
      const menu=tab.locator('.mobile-nav');
      await menu.locator('summary').press('Enter');
      const studios=menu.getByRole('link',{name:'Studios'});
      await studios.waitFor();
      await studios.press('Escape');
      assert.equal(await menu.getAttribute('open'),null);
      await menu.locator('summary').click();
      await studios.click();
      assert.equal(new URL(tab.url()).hash,'#studios');
      assert.equal(await menu.getAttribute('open'),null);
      await tab.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
     }
     const showcase=tab.locator('#showcase');
     const feature=showcase.getByRole('button',{name:'Rooftops at dusk'});
     await feature.click();
     const dialog=showcase.getByRole('dialog',{name:'Rooftops at dusk'});
     await dialog.waitFor();
     assert.equal(await dialog.locator('video').getAttribute('src'),'/assets/showcase/rooftops-at-dusk.mp4');
     await dialog.getByRole('button',{name:'Close'}).click();
     await showcase.locator('dialog video:not([src])').waitFor({state:'attached'});
     assert(await feature.evaluate(button=>button===document.activeElement),'dialog returns keyboard focus');
     await showcase.getByText('See all 13 clips',{exact:true}).click();
     await showcase.getByRole('button',{name:'Above the field'}).waitFor();
     assert.equal(await showcase.getByRole('button',{name:'Above the field'}).locator('img').getAttribute('loading'),'lazy');
     await showcase.getByText('Show fewer clips',{exact:true}).click();
     await tab.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
    }
    await tab.screenshot({path:join(out,name+'-'+mode+'.png'),fullPage:false,animations:'disabled'});
   }
  }
  assert.deepEqual(broken,[]);
  console.log('Site-wide CMMTools illustrations: six pages × desktop/mobile rendered with no broken images or horizontal overflow.');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
