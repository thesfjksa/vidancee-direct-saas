'use strict';

const assert = require('node:assert/strict');
const { existsSync, mkdirSync, readFileSync } = require('node:fs');
const { extname, join } = require('node:path');
const { chromium } = require('playwright-core');

const origin = 'https://cmmtools.test';
const artifacts = 'artifacts/video-tools';
const user = { id: 1, email: 'preview@example.test', credits: 1000, status: 'active' };
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.png': 'image/png', '.webp':'image/webp', '.woff2': 'font/woff2' };
const durationRows=[{seconds:2,label:'2 sec',cost:50},{seconds:4,label:'4 sec',cost:100}];
const videoModel=(id,label,puream=false)=>({
  id,label,dynamicCost:puream,billingMode:puream?'per_second':undefined,billingRateCredits:puream?25:undefined,
  resolutions:[{id:'480p',label:'480p',durations:durationRows}],durations:durationRows,defaultResolution:'480p',
  defaultDuration:2,aspectRatios:['16:9','9:16'],defaultAspectRatio:'16:9',modes:['reference'],defaultMode:'reference',
  capabilities:{image:{supported:true,max:3,roles:['image_references']},video:{supported:puream,max:puream?5:0,roles:['video_references'],formats:['mp4']},audio:{supported:false,max:0}}
});
const modelFixtures=[
  videoModel('video_picker_fixture','Studio fixture'),
  videoModel('new_sd25_abcdef123456','Seedance 2.5 · Fixture',true),
  videoModel('dope_seedance_2_0_mini_720p','Dope Seedance'),
  videoModel('new_wan3_abcdef654321','Wan 3.0 · Fixture',true),
  videoModel('new_sd20_123456abcdef','Renamed fixture model',true),
  videoModel('huiqu_123456789012345678901234','Huiqu fixture',true)
];


(async () => {
  const browser = await chromium.launch({ headless: true, args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1010 } });
    const errors = [];
    const quotes = [];
    let submitted;
    let generationPosts=0,characterVideoForm,characterImageForm,savedVoiceData;
    const restoredHistoryFiles=[];
    const voiceRequests=[],voiceQuoteRequests=[],recordedCloneRequests=[];
    let failDubOnce=true;
    const savedCharacters=[];
    const savedId='11111111-1111-4111-8111-111111111111';
    const favorites=new Set();
    let recommended=['dope_seedance_2_0_mini_720p'];
    let backupNoticeState={id:'initial',deadline:'2026-12-24T03:11:00.000Z'};
    let backupNoticeWrites=0;
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const path = url.pathname;
      if(path==='/api/characters'){
        if(route.request().method()==='POST'){
          assert.match(route.request().postData(),/name="name"\r\n\r\nAyaan/);
          assert.doesNotMatch(route.request().postData(),/name="(?:alias|appearance|movement|voiceDescription|videos)"/);
          assert.match(route.request().postData(),/name="audios"; filename="character-voice.wav"/);
          const posted=await new Response(route.request().postDataBuffer(),{headers:{'content-type':route.request().headers()['content-type']}}).formData(),voice=posted.get('audios');
          assert.equal(voice.type,'audio/wav');savedVoiceData=Buffer.from(await voice.arrayBuffer());
          assert.equal(savedVoiceData.toString('ascii',0,4),'RIFF');assert.equal(savedVoiceData.toString('ascii',8,12),'WAVE');
          assert.equal(savedVoiceData.readUInt16LE(22),1);assert.equal(savedVoiceData.readUInt32LE(24),24000);
          assert(savedVoiceData.length>44+12000&&savedVoiceData.length<=2*1024*1024);
          assert(route.request().postDataBuffer().length<5*1024*1024,'20 MB portrait must be optimized before upload');
          assert.match(route.request().postData(),/name="images"/);
          savedCharacters.push({id:savedId,name:'Ayaan',alias:'ayaan',appearance:'',voiceDescription:'',movement:'',portrait:'/api/characters/'+savedId+'/portrait',voice:'/api/characters/'+savedId+'/voice'});
          return route.fulfill({status:201,json:{ok:true,character:savedCharacters[0]}});
        }
        return route.fulfill({json:{ok:true,characters:savedCharacters}});
      }
      if(path==='/api/characters/'+savedId+'/voice')return route.fulfill({contentType:'audio/wav',body:savedVoiceData||Buffer.from('RIFF0000WAVE0000')});
      if(path==='/api/characters/'+savedId+'/portrait')return route.fulfill({contentType:'image/webp',body:readFileSync('public/assets/characters/rayyan.webp')});
      if(path==='/api/characters/'+savedId&&route.request().method()==='DELETE'){savedCharacters.length=0;return route.fulfill({json:{ok:true}});}
      if (path === '/api/config') return route.fulfill({json:{ok:true,user,pricing:modelFixtures,recommendedModels:recommended,imagePricing:[],signupsEnabled:true}});
      if(path==='/api/dashboard')return route.fulfill({json:{ok:true,user,stats:{total:0,completed:0,active:0},generationBackupNotice:backupNoticeState}});
      if(path==='/admin/generation-backup-notice'){
        assert.equal(route.request().headers()['x-admin-token'],'fixture-admin');
        if(route.request().method()==='POST'){
          const body=route.request().postDataJSON();
          assert.equal(typeof body.active,'boolean');
          backupNoticeWrites++;
          backupNoticeState=body.active?{id:'admin-'+backupNoticeWrites,deadline:'2026-12-24T15:11:00.000Z'}:null;
        }
        return route.fulfill({json:{ok:true,notice:backupNoticeState}});
      }
      if(path==='/admin/model-recommendations'){
        assert.equal(route.request().headers()['x-admin-token'],'fixture-admin');
        if(route.request().method()==='POST')recommended=route.request().postDataJSON().ids;
        return route.fulfill({json:{ok:true,models:modelFixtures.filter(m=>!/^(new|huiqu)_/.test(m.id)),ids:recommended}});
      }
      if(path==='/admin/stats')return route.fulfill({json:{ok:true,stats:{users:1,generations:0,active:0,completed:0}}});
      if(path==='/admin/credit-usage')return route.fulfill({json:{ok:true,start:'2026-12-03',end:'2026-12-03',today:'2026-12-03',days:[],totals:{net:0,deducted:0,refunded:0},topUsers:[],models:[],providers:[]}});
      if(path==='/admin/diagnostics')return route.fulfill({json:{ok:true,web:{slowRequests:[]},boots:[]}});
      if(path==='/admin/config')return route.fulfill({json:{ok:true}});
      if (path === '/api/video-model-favorites') {
        if(route.request().method()==='PUT'){
          const {modelId,favorite}=route.request().postDataJSON();
          if(favorite)favorites.add(modelId);else favorites.delete(modelId);
        }
        return route.fulfill({json:{ok:true,favorites:[...favorites]}});
      }
      if (path === '/api/model-cost') return route.fulfill({json:{cost:50}});
      if (path === '/api/new-performance') return route.fulfill({json:{models:{
        new_sd25_abcdef123456:{successRate:25,averageLatencyMs:2000},
        new_wan3_abcdef654321:{successRate:100,averageLatencyMs:1000}
      }}});
      if (path === '/api/dope-performance') return route.fulfill({json:{models:{}}});
      if (path === '/api/video-tools/quote') {
        const quote = route.request().postDataJSON();
        quotes.push(quote);
        return route.fulfill({ json: { cost: quote.duration * 8 + (quote.tool === 'motion-control' ? 3 : 0) } });
      }
      if (path === '/api/video-tools') {
        submitted = route.request().postData();
        return route.fulfill({ status: 201, json: { ok: true, user: { ...user, credits: 941 } } });
      }
      if(path==='/api/generations'&&route.request().method()==='POST'){generationPosts++;characterVideoForm=route.request().postData();}
      if(path==='/api/image-generations'&&route.request().method()==='POST')characterImageForm=route.request().postData();
      if(path==='/api/generations/history-legacy')return route.fulfill({json:{ok:true,generation:{reference_images:[
        {id:101,position:0,filename:'ayaan-image.webp',mime_type:'image/webp'},
        {id:102,position:1,filename:'ayaan-image.webp',mime_type:'image/webp'},
        {id:103,position:2,filename:'manual-scene.webp',mime_type:'image/webp'}
      ]}}});
      if(path==='/api/generations/history-current')return route.fulfill({json:{ok:true,generation:{reference_images:[
        {id:103,position:0,filename:'manual-scene.webp',mime_type:'image/webp'},
        {id:102,position:1,filename:'ayaan-image.webp',mime_type:'image/webp'}
      ]}}});
      if(/^\/api\/generations\/history-(?:legacy|current)\/reference-images\/\d+$/.test(path)){
        restoredHistoryFiles.push(path.split('/').at(-1));
        return route.fulfill({contentType:'image/webp',body:readFileSync('public/assets/characters/kenji.webp')});
      }
      if(path==='/api/voice-options')return route.fulfill({json:{ok:true,voices:[{id:'fixture-voice',name:'Bella'}],model:{name:'Eleven v4',maxTextChars:5000,capabilities:{speed:true,similarity:true,style:true,speakerBoost:true}},speechLanguages:[{code:'en',name:'English'},{code:'ur',name:'Urdu'}],dubbingLanguages:[{code:'en',name:'English'},{code:'ur',name:'Urdu'}],cloneLanguages:[{code:'English',name:'English'}],cloneCost:10}});
      if(path==='/api/voice-clones'){
        if(route.request().method()==='POST'){
          const form=await new Response(route.request().postDataBuffer(),{headers:{'content-type':route.request().headers()['content-type']}}).formData();
          const file=form.get('file'),data=Buffer.from(await file.arrayBuffer());
          assert.equal(file.type,'audio/wav');assert.equal(data.toString('ascii',0,4),'RIFF');
          assert.equal(data.readUInt32LE(24),24000);assert.equal(data.readUInt16LE(22),1);
          assert.ok(data.length>=44+10*48000&&data.length<=20*1024*1024);
          recordedCloneRequests.push(form.get('voice_name'));
          return route.fulfill({status:201,json:{ok:true,clone:{id:13}}});
        }
        return route.fulfill({json:{ok:true,clones:[{id:12,voice_name:'Fixture clone',status:'done'}]}});
      }
      if(path==='/api/voice-cost'){
        voiceQuoteRequests.push(route.request().postData());
        return route.fulfill({status:503,json:{ok:false,error:'Audio validation is temporarily unavailable.'}});
      }
      if(path==='/api/voice-generations'){
        if(route.request().method()==='GET')return route.fulfill({json:{ok:true,generations:voiceRequests.filter(r=>r.accepted).map((r,i)=>({id:'voice-'+i,model:'Fixture voice',prompt:r.body.text||r.filename,status:'queued',credits_cost:5,output_kind:r.filename?.endsWith('.mp4')?'video':'audio'}))}});
        const req=route.request(),multipart=(req.headers()['content-type']||'').includes('multipart/form-data');
        let body,filename;
        if(multipart){
          const form=await new Response(req.postDataBuffer(),{headers:{'content-type':req.headers()['content-type']}}).formData();
          body=JSON.parse(form.get('payload'));filename=form.get('file').name;
          assert.ok(form.get('file').size>0);
          if(filename==='recorded-voice.wav'){const wav=Buffer.from(await form.get('file').arrayBuffer());assert.equal(wav.toString('ascii',0,4),'RIFF');assert.equal(wav.readUInt32LE(24),24000);assert.ok(wav.length>44+12000);}
        }else body=req.postDataJSON();
        const request={body,filename,accepted:false};voiceRequests.push(request);
        assert.equal(body.expectedCost,undefined);
        if(body.operation==='dubbing'&&failDubOnce){failDubOnce=false;return route.abort();}
        request.accepted=true;
        return route.fulfill({status:201,json:{ok:true,generation:{id:'voice-'+voiceRequests.length,credits_cost:5},user}});
      }
      if (path === '/api/uploads/presign') return route.fulfill({ status: 409, json: { error: 'Fixture uses multipart uploads' } });
      if (path.startsWith('/api/')) {
        return route.fulfill({ json: { ok: true, user, pricing: [], imagePricing: [], signupsEnabled: true,
          generations: [], items: [], transactions: [], clones: [], stats: {}, plans: [] } });
      }
      const file = join('public', path === '/app' ? 'index.html' : path==='/admin-console'?'admin.html':path.slice(1));
      if (!existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: mime[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
    });

    // Exercise the active notice regardless of the date this CI run starts.
    await page.clock.setFixedTime(new Date('2026-12-23T15:15:00Z'));
    await page.goto(origin + '/app#video-tools');
    const backupNotice=page.locator('#generationBackupNotice');
    await backupNotice.waitFor({state:'visible'});
    assert.match(await backupNotice.textContent(),/within 12 hours/);
    assert.match(await backupNotice.textContent(),/available completed videos and their prompts/);
    assert.match(await backupNotice.textContent(),/Image Studio/);
    assert.match(await backupNotice.textContent(),/Voice history/);
    assert.equal(await backupNotice.getByRole('link',{name:'Download video backup'}).getAttribute('href'),'/api/generations/backup');
    assert.equal(await backupNotice.getByRole('link',{name:'Download video backup'}).getAttribute('download'),'');
    await page.setViewportSize({width:390,height:610});
    const noticeBounds=await backupNotice.boundingBox();
    assert.ok(noticeBounds.x>=0&&noticeBounds.x+noticeBounds.width<=390&&noticeBounds.y>=0&&noticeBounds.y+noticeBounds.height<=610,'backup dialog must fit a small phone');
    await backupNotice.getByRole('button',{name:'Open Library'}).click();
    await backupNotice.waitFor({state:'hidden'});
    assert.ok(await page.locator('#library').evaluate(node=>node.classList.contains('active')));
    await page.setViewportSize({width:1440,height:1010});
    // Repeated dashboard refreshes respect dismissal until a new publication.
    await page.evaluate(()=>loadDashboard());
    assert.equal(await backupNotice.isVisible(),false);
    backupNoticeState={id:'new-publication',deadline:'2026-12-24T04:42:00.000Z'};
    await page.evaluate(()=>loadDashboard());
    await backupNotice.waitFor({state:'visible'});
    assert.match(await backupNotice.locator('#generationBackupDeadline').textContent(),/24 December 2026.*9:42.*am/i);
    // Disabling/expiring the announcement closes it in existing tabs.
    backupNoticeState=null;
    await page.evaluate(()=>loadDashboard());
    await backupNotice.waitFor({state:'hidden'});
    await page.clock.setFixedTime(new Date('2026-12-24T03:11:00Z'));
    await page.reload();
    await page.locator('#shell').waitFor({state:'visible'});
    assert.equal(await backupNotice.isVisible(),false);
    await page.locator('[data-section="video-tools"]').click();
    await page.locator('#videoToolPrice').getByText('40 credits', { exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    mkdirSync(artifacts, { recursive: true });
    await page.locator('#video-tools').screenshot({ path: join(artifacts, 'desktop.png') });

    const character = page.getByRole('radio', { name: /Character Swap/ });
    await character.focus();
    await character.press('ArrowRight');
    assert(await page.getByRole('radio', { name: /Motion Control/ }).isChecked());
    assert.equal(await page.locator('#videoToolClipLabel').textContent(), 'Motion video');
    await page.locator('#videoToolDuration').selectOption('7');
    await page.locator('#videoToolPrice').getByText('59 credits', { exact: true }).waitFor();
    assert.deepEqual(quotes.at(-1), { tool: 'motion-control', duration: 7 });
    await page.locator('#videoToolImage').setInputFiles({ name: 'new-character.png', mimeType: 'image/png', buffer: Buffer.from([1, 2]) });
    await page.locator('#videoToolClip').setInputFiles({ name: 'source.mp4', mimeType: 'video/mp4', buffer: Buffer.from([1, 2, 3]) });
    assert.equal(await page.locator('#videoToolImageFile').textContent(), 'new-character.png');
    assert.equal(await page.locator('.vt-upload.has-file').count(), 2);
    await page.locator('#videoToolPermission').check();
    await page.getByRole('button', { name: 'Generate motion' }).click();
    await page.locator('#videoToolStatus').getByText('Motion Control queued.', { exact: true }).waitFor();
    assert.match(submitted, /name="tool"\r\n\r\nmotion-control/);
    assert.match(submitted, /name="priceLimit"\r\n\r\n59/);
    assert.equal(await page.locator('.vt-upload.has-file').count(), 0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByText('Object Swap', { exact: true }).click();
    assert(await page.getByRole('radio', { name: /Object Swap/ }).isChecked());
    assert.equal(await page.locator('#videoToolPrompt').getAttribute('required'), '');
    assert(!(await page.locator('#videoToolStartField').isVisible()));
    await page.locator('#videoToolPrice').getByText('56 credits', { exact: true }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'No horizontal overflow on mobile');
    await page.locator('#video-tools').screenshot({ path: join(artifacts, 'mobile.png') });

    // Both retired groups must stay absent even in a stale fixture catalog.
    await page.setViewportSize({width:1440,height:1010});
    await page.locator('[data-section="create"]').click();
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:1010});
      await page.locator('#prompt').fill('A camera follows a boat');
      await page.locator('#imageInput').setInputFiles(Array.from({length:4},(_,i)=>({
        name:'ref-'+i+'.png',mimeType:'image/png',buffer:Buffer.from([1,2,3])
      })));
      assert.equal(await page.locator('#imagePreview .image-chip').count(),4);
      await page.locator('#generateBtn').click();
      await page.locator('#genMsg').getByText('This model accepts at most 3 image references.',{exact:true}).waitFor();
      assert.equal(generationPosts,0,'Excessive references must stop before a generation POST');
      for(let i=0;i<4;i++)await page.getByRole('button',{name:'Remove reference image',exact:true}).first().click();
    }
    await page.setViewportSize({width:1440,height:1010});
    // Actual geometry, not just CSS string checks: split desktop and stacked mobile canvas.
    for(const width of [1440,1024,768,390]){
      await page.setViewportSize({width,height:900});
      await page.evaluate(()=>window.scrollTo(0,0));
      const layout=await page.evaluate(()=>{
        const rect=id=>document.getElementById(id).getBoundingClientRect();
        const nav=document.querySelector('.main-nav'),composer=rect('sharedVideoComposer'),history=rect('videoHistory'),prompt=rect('prompt'),refs=rect('videoReferencesBlock');
        return {nav:getComputedStyle(nav).flexDirection,navWidth:nav.getBoundingClientRect().width,composerLeft:composer.left,composerRight:composer.right,composerBottom:composer.bottom,historyLeft:history.left,historyTop:history.top,promptTop:prompt.top,refsTop:refs.top,overflow:document.documentElement.scrollWidth>innerWidth+1};
      });
      assert.equal(layout.nav,width>=1000?'column':'row');
      if(width>=1000)assert(layout.historyLeft>=layout.composerRight-1,'History must sit beside composer '+width);
      else assert(layout.historyTop>=layout.composerBottom-1,'History must sit below full-width composer '+width);
      assert(layout.composerRight<=width+1&&!layout.overflow,'Workspace must fit '+width+': '+JSON.stringify(layout));
      if(width>=1000)assert(layout.composerLeft>=layout.navWidth,'Composer must clear sidebar');
      if(width===390)assert(layout.promptTop<layout.refsTop,'Prompt must precede references');
      await page.screenshot({path:join(artifacts,'workspace-'+width+'.png'),animations:'disabled'});
      if(width===1440){
        await page.evaluate(()=>{
          const sample=['character-swap','motion-control','object-swap'].map((name,id)=>({
            id:id+201,model:'video_picker_fixture',prompt:'A camera follows a boat',duration:4,resolution:'480p',aspect_ratio:id===1?'9:16':'16:9',
            has_poster:true,poster_url:'/assets/video-tools/'+name+'.webp',has_video:true,video_url:'/preview.mp4',status:'completed',credits_cost:100
          }));
          updateGallery('createGallery',sample,'');
        });
        await page.screenshot({path:join(artifacts,'populated.png'),animations:'disabled'});
        await page.evaluate(()=>renderCreateGallery());
      }
    }
    await page.setViewportSize({width:1440,height:1010});
    // Dedicated Cinema page reuses one composer and leaves ordinary Video uncluttered.
    assert.equal(await page.locator('#cinemaPlanner').isVisible(),false);
    await page.locator('[data-section="cinema"]').click();
    assert(await page.locator('#cinema.active').isVisible());
    assert.equal(await page.locator('#cinema #prompt').count(),1);
    assert.equal(await page.locator('#cinemaComposerSlot #prompt').count(),1);
    assert.equal(await page.locator('#cinemaClipSelect, #cinemaPlayback, #cinemaEmptyFrame').count(),0);
    assert.equal(await page.getByText('Preview clip',{exact:true}).count(),0);
    assert(await page.locator('#cinemaPlanner .cmm-cine-story-card').first().isVisible());
    assert.equal(await page.locator('#create #prompt').count(),0);
    assert.equal(await page.locator('#cinemaPlanner button:not(:has(svg))').count(),0);
    // Cinema direction is an opt-in prompt editor, not a paid request.
    for(const width of [1440,390]){
      await page.setViewportSize({width,height:900});
      await page.locator('#prompt').fill('A woman waits for a train');
      await page.locator('#cinemaPlanner').getByRole('button',{name:/^Lens ·/}).click();
      const director=page.locator('#cinemaDirector');
      assert(await director.getByRole('button',{name:'85mm portrait',exact:true}).isVisible());
      await director.getByRole('button',{name:'Close ×',exact:true}).click();
      await page.locator('#cinemaPlanner').getByRole('button',{name:'Open studio',exact:true}).click();
      assert(await director.isVisible());
      assert.equal(await director.locator('.cmm-cine-card').count(),25);
      assert.equal(await director.locator('button:not(:has(svg))').count(),0);
      await director.screenshot({path:join(artifacts,'cinema-open-'+width+'.png')});
      await director.getByRole('button',{name:'Slow dolly in',exact:true}).click();
      await director.getByRole('button',{name:'Lens',exact:true}).click();
      await director.getByRole('button',{name:'85mm portrait',exact:true}).click();
      await director.getByRole('button',{name:'Film',exact:true}).click();
      await director.getByRole('button',{name:'Noir',exact:true}).click();
      await director.getByRole('button',{name:'Color',exact:true}).click();
      await director.getByRole('button',{name:'Silver monochrome',exact:true}).click();
      assert(await director.evaluate(e=>e.scrollWidth<=e.clientWidth+1),'Cinema Studio must fit the viewport');
      await director.screenshot({path:join(artifacts,'cinema-'+width+'.png')});
      await director.getByRole('button',{name:'Apply direction',exact:true}).click();
      const directed=await page.locator('#prompt').inputValue();
      assert.match(directed,/Slow dolly in/);assert.match(directed,/85mm portrait/);assert.match(directed,/Genre: Noir/);assert.match(directed,/Silver monochrome/);
      await page.locator('#cinemaPlanner').getByRole('button',{name:'Apply saved direction to prompt',exact:true}).click();
      assert.equal(await page.locator('#prompt').inputValue(),directed);
      await page.locator('#cinemaPlanner').getByRole('button',{name:'Open studio',exact:true}).click();
      await director.getByRole('button',{name:'Shots',exact:true}).click();
      await director.getByRole('button',{name:'+ Add shot',exact:true}).click();
      await director.getByRole('button',{name:'Apply direction',exact:true}).click();
      assert.match(await director.locator('.cmm-cine-dialog-status').textContent(),/describe every storyboard shot/);
      await director.getByRole('button',{name:'Close ×',exact:true}).click();
      assert.equal(generationPosts,0);
    }
    await page.setViewportSize({width:1440,height:1010});
    const sharedPrompt=await page.locator('#prompt').inputValue();
    await page.locator('[data-section="create"]').click();
    assert.equal(await page.locator('#cinemaPlanner').isVisible(),false);
    assert.equal(await page.locator('#create #prompt').inputValue(),sharedPrompt);
    assert.equal(await page.locator('#prompt').count(),1);
    const trigger=page.locator('#model').locator('..').locator('.custom-select-trigger');
    await trigger.click();
    const picker=page.locator('#modelPicker');
    assert.equal(await picker.evaluate(el=>getComputedStyle(el).animationName),'studioPop');
    assert.equal(await picker.locator('.model-picker-new-group').count(),0);
    assert.equal(await picker.locator('.model-picker-options > .video-model-row > .custom-select-option').count(),2);
    const search=picker.locator('input[type=search]');
    for(const query of ['Wan 3.0','Huiqu fixture','Newly Listed']){
      await search.fill(query);
      assert.equal(await picker.locator('.custom-select-empty').isVisible(),true);
    }
    await search.fill('');
    await picker.getByRole('button',{name:/Recommended/}).click();
    assert.equal(await picker.locator('.video-model-row:visible').count(),1);
    assert.equal(await picker.locator('.video-model-row:visible .model-picker-name').textContent(),'Dope Seedance');
    await picker.getByRole('button',{name:'All models'}).click();
    const star=picker.locator('.video-model-favorite[data-model-id="video_picker_fixture"]');
    const assertIntegratedStar=async()=>{
      assert(await star.evaluate(button=>{
        const row=button.closest('.video-model-row'),option=row.querySelector('.custom-select-option');
        const bounds=row.getBoundingClientRect(),s=button.getBoundingClientRect(),o=option.getBoundingClientRect();
        return getComputedStyle(row).borderTopWidth==='1px'&&getComputedStyle(option).borderTopWidth==='0px'&&
          getComputedStyle(button).borderTopWidth==='0px'&&s.left>=o.right-1&&s.right<bounds.right&&s.top>=bounds.top&&s.bottom<=bounds.bottom;
      }),'Star and model selector share a single enclosing card border');
    };
    await assertIntegratedStar();
    const selectedBefore=await page.locator('#model').inputValue();
    await star.click();
    await picker.locator('.video-model-favorite[data-model-id="video_picker_fixture"][aria-pressed="true"]').waitFor();
    assert.equal(await page.locator('#model').inputValue(),selectedBefore);
    assert(await picker.isVisible());
    await picker.getByRole('button',{name:/Favorites/}).click();
    assert.equal(await picker.locator('.video-model-row:visible').count(),1);
    assert.equal(await picker.locator('.video-model-row:visible .model-picker-name').textContent(),'Studio fixture');
    await search.fill('Dope');
    assert(await picker.locator('.custom-select-empty').isVisible());
    await search.fill('');
    await star.click();
    await picker.locator('.custom-select-empty').waitFor();
    await picker.getByRole('button',{name:'All models'}).click();
    assert.equal(await picker.locator('.video-model-row:visible').count(),2);
    await star.click();
    await picker.locator('.video-model-favorite[data-model-id="video_picker_fixture"][aria-pressed="true"]').waitFor();
    await page.reload();
    await page.locator('[data-section="create"]').click();
    await trigger.click();
    await picker.locator('.video-model-favorite[data-model-id="video_picker_fixture"][aria-pressed="true"]').waitFor();
    await page.setViewportSize({width:390,height:844});
    assert.equal(await picker.locator('.model-picker-new-group').count(),0);
    assert(await page.evaluate(()=>document.querySelector('#modelPicker .model-picker-options').scrollWidth<=document.querySelector('#modelPicker .model-picker-options').clientWidth),'Flat model list fits on mobile');
    await assertIntegratedStar();
    await picker.screenshot({path:join(artifacts,'flat-model-menu-mobile.png')});

    await page.setViewportSize({width:1440,height:1010});
    await page.goto(origin+'/admin-console');
    await page.locator('#tokenInput').fill('fixture-admin');
    await page.getByRole('button',{name:'Open dashboard'}).click();
    await page.locator('#backupNoticeAdminStatus').getByText(/Inactive/).waitFor();
    await page.locator('#backupNoticeActivate').click();
    await page.locator('#backupNoticeAdminStatus').getByText(/Active · expires/).waitFor();
    assert.equal(backupNoticeState.id,'admin-1');
    assert.match(await page.locator('#backupNoticeAdminMessage').textContent(),/Warning published/);
    await page.locator('#backupNoticeActivate').click();
    await page.waitForFunction(()=>document.getElementById('backupNoticeActivate').disabled===false);
    assert.equal(backupNoticeState.id,'admin-2');
    await page.locator('#backupNoticeDisable').click();
    await page.locator('#backupNoticeAdminStatus').getByText(/Inactive/).waitFor();
    assert.equal(backupNoticeState,null);
    assert.equal(backupNoticeWrites,3);
    await page.getByRole('button',{name:'Recommended Models',exact:true}).click();
    const adminRow=page.locator('[data-recommend-id="video_picker_fixture"]');
    await adminRow.waitFor();
    assert.equal(await adminRow.getAttribute('aria-pressed'),'false');
    await adminRow.click();
    await page.locator('#recommendSave').click();
    await page.locator('#recommendStatus').getByText(/Saved/).waitFor();
    assert.deepEqual(recommended.sort(),['dope_seedance_2_0_mini_720p','video_picker_fixture'].sort());
    await page.locator('#recommendOnly').click();
    assert.equal(await page.locator('.admin-recommend-row:visible').count(),2);
    await page.goto(origin+'/app');
    await page.locator('#home.active').waitFor();
    // Exercise a populated gallery with the complete navigation, then restore the original flags.
    await page.evaluate(()=>{
      for(const id of ['voiceNav','cartoonNav','upscalerNav'])document.getElementById(id).classList.remove('hide');
      prepareHome();

      imageGenerations=['character-swap','motion-control','object-swap','character-swap'].map((name,id)=>({
        id,has_image:true,image_url:'/assets/video-tools/'+name+'.webp',prompt:['Studio portrait','Dance rehearsal','Product shoot','Editorial'][id]
      }));
      renderHome();
    });
    for(const width of [1440,1024,768,390,360,320]){
      await page.setViewportSize({width,height:900});
      await page.evaluate(()=>{document.getElementById('creditsTop').textContent='9824785.2972';});
      assert(await page.evaluate(()=>{
        const balance=document.getElementById('creditsTop');
        return balance.scrollWidth<=balance.clientWidth+1 && document.querySelector('.topnav').offsetHeight<85;
      }),'Balance must fit header '+width);
      if(width<1000){
        await page.screenshot({path:join(artifacts,'closed-'+width+'.png'),animations:'disabled'});
        await page.locator('#studioMenuToggle').click();
      }
      await page.locator('.main-nav').hover();
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:join(artifacts,'home-'+width+'.png'),animations:'disabled'});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Home must fit '+width);
      assert(await page.evaluate(()=>{
        const nav=document.querySelector('.main-nav').getBoundingClientRect();
        const home=document.querySelector('#home').getBoundingClientRect();
        return innerWidth>=1000 ? nav.right<=home.left : nav.bottom<=home.top+1;
      }),'Navigation must clear Home '+width);
      if(width<1000){
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.main-nav').isVisible(),false);
        assert(await page.locator('#studioMenuToggle').evaluate(el=>document.activeElement===el));
      }
    }
    await page.locator('#studioMenuToggle').click();
    await page.locator('.main-nav [data-section="create"]').click();
    assert(await page.locator('#create.active').isVisible());
    assert.equal(await page.locator('.main-nav').isVisible(),false);
    await page.reload();
    await page.locator('#home.active').waitFor();
    await page.setViewportSize({width:1440,height:1010});
    await page.locator('.main-nav').hover();
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.main-nav [data-section="home"] span')).opacity==='1',null,{timeout:3000});
    assert.equal(await page.locator('#shell .topnav .brand-logo').evaluate(el=>getComputedStyle(el).filter),'none');
    const film=await page.locator('#homeTools button').filter({hasText:'Cinema Studio'}).locator('svg').boundingBox();
    assert(film.height>=50 && Math.abs(film.width-film.height)<1,'Cinema shortcut must stay square');
    const shortcuts=page.locator('#homeTools button:visible');
    const delays=await shortcuts.evaluateAll(nodes=>nodes.map(el=>parseFloat(getComputedStyle(el).animationDelay)));
    assert(delays.length>1 && delays[1]>delays[0],'Home shortcuts enter in order');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await shortcuts.first().evaluate(el=>getComputedStyle(el).animationName),'none');
    await page.fill('#homeQuery','generate video');
    assert.equal(await page.locator('#homeTools button:visible').count(),1);
    await page.press('#homeQuery','Enter');
    await page.locator('#create.active').waitFor();
    assert.equal(await page.locator('#create').evaluate(el=>getComputedStyle(el).animationName),'none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.locator('#model').locator('..').locator('.custom-select-trigger').click();
    await page.locator('#modelPicker').getByRole('button',{name:/Recommended/}).click();
    assert.equal(await page.locator('#modelPicker .video-model-row:visible').count(),2);
    modelFixtures.push(videoModel('final_seedance_2_5_a','Seedance 2.5 · Line A'),videoModel('final_wan_3_0','Wan 3.0'));
    await page.goto(origin+'/app#create');
    await page.reload();
    await trigger.click();
    assert.equal(await picker.locator('details[data-group-label="final"]').count(),0);
    await picker.getByRole('option',{name:/Wan 3.0/}).click();
    assert.equal(await page.locator('#model').inputValue(),'final_wan_3_0');
    await trigger.click();
    await search.fill('Line A');
    assert.equal(await picker.locator('.custom-select-option:visible').count(),1);
    await picker.getByRole('option',{name:/Seedance 2.5/}).click();
    assert.equal(await page.locator('#model').inputValue(),'final_seedance_2_5_a');
    await page.goto(origin+'/app#images');
    await page.reload();
    await page.locator('#images.active').waitFor();
    await page.goto(origin+'/app#voices');
    await page.reload();
    await page.locator('#home.active').waitFor();
    assert.equal(await page.locator('#voices.active').count(),0);
    assert.equal(await page.locator('#voiceNav').isVisible(),false);
    // Review the character library and picker with a private saved portrait.
    await page.setViewportSize({width:1440,height:900});
    await page.locator('.main-nav [data-section="characters"]').click();
    await page.locator('#presetCharacterCards .character-card').first().waitFor();
    assert.equal(await page.locator('#presetCharacterCards .character-card').count(),4);
    assert.equal(await page.locator('#characterForm .character-field').count(),3);
    assert.equal(await page.locator('#characterAlias,#characterAppearance,#characterVoice,#characterMovement,#characterMotionFile').count(),0);
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#characterForm').scrollIntoViewIfNeeded();
      await page.screenshot({path:join(artifacts,'character-create-empty-'+width+'.png'),animations:'disabled'});
      assert(await page.locator('#characterForm').evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth+1}));
    }
    await page.fill('#characterName','Ayaan');
    const originalPortrait=readFileSync('public/assets/characters/rayyan.webp'),limit=20*1024*1024;
    await page.locator('#characterPortrait').setInputFiles({name:'over-limit.webp',mimeType:'image/webp',buffer:Buffer.alloc(limit+1)});
    await page.waitForFunction(()=>document.getElementById('characterFormMsg').textContent.includes('20 MB or smaller'));
    assert.equal(await page.locator('#characterPortrait').evaluate(el=>el.files.length),0);
    await page.locator('#characterPortrait').setInputFiles({name:'portrait.webp',mimeType:'image/webp',buffer:Buffer.concat([originalPortrait,Buffer.alloc(limit-originalPortrait.length)])});
    // Keep both input methods in the same voice field. Test a real fake-device capture.
    await page.locator('#characterVoiceFile').setInputFiles({name:'voice.wav',mimeType:'audio/wav',buffer:Buffer.from('RIFF0000WAVE0000')});
    assert.equal(await page.locator('#characterVoiceName').textContent(),'voice.wav');
    await page.locator('#characterVoiceRemove').click();
    assert.equal(await page.locator('#characterVoiceReady').isVisible(),false);
    await page.evaluate(()=>{window.originalCharacterMic=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);navigator.mediaDevices.getUserMedia=()=>Promise.reject(new DOMException('Denied','NotAllowedError'));});
    await page.locator('#characterRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('characterRecordStatus').textContent.includes('denied'));
    assert.equal(await page.locator('#characterVoiceFile').isEnabled(),true);
    await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=window.originalCharacterMic;});
    await page.context().grantPermissions(['microphone'],{origin});
    await page.locator('#characterRecordBtn').click();
    await page.waitForFunction(()=>characterRecordPhase==='recording');
    assert.equal(await page.locator('#characterSave').isEnabled(),false);
    await page.evaluate(()=>{window.firstCharacterMicTracks=characterCapture.stream.getTracks()});
    // Navigation cancels capture and releases the microphone.
    await page.evaluate(()=>go('home'));
    await page.waitForFunction(()=>characterRecordPhase==='idle'&&window.firstCharacterMicTracks.every(t=>t.readyState==='ended'));
    await page.evaluate(()=>go('characters'));
    await page.locator('#characterRecordBtn').click();
    await page.waitForFunction(()=>characterRecordPhase==='recording');
    await page.evaluate(()=>{window.firstCharacterMicTracks=characterCapture.stream.getTracks()});
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#characterForm').scrollIntoViewIfNeeded();
      await page.screenshot({path:join(artifacts,'character-recording-'+width+'.png'),animations:'disabled'});
    }
    await page.waitForFunction(()=>performance.now()-characterCapture.started>=800);
    await page.locator('#characterRecordBtn').click();
    await page.waitForFunction(()=>characterRecordPhase==='idle'&&characterVoiceClip?.type==='audio/wav');
    assert(await page.evaluate(()=>window.firstCharacterMicTracks.every(t=>t.readyState==='ended')));
    assert.equal(await page.locator('#characterRecordLabel').textContent(),'Re-record');
    await page.waitForFunction(()=>Number.isFinite(document.getElementById('characterVoicePreview').duration));
    assert(await page.locator('#characterVoicePreview').evaluate(el=>el.duration>0.25&&el.duration<=30));
    await page.locator('#characterRecordBtn').click();
    await page.waitForFunction(()=>characterRecordPhase==='recording');
    await page.waitForFunction(()=>performance.now()-characterCapture.started>=800);
    await page.locator('#characterRecordBtn').click();
    await page.waitForFunction(()=>characterRecordPhase==='idle'&&characterVoiceClip?.size>12044);
    assert.equal(await page.locator('#characterVoiceName').textContent(),'character-voice.wav');
    await page.locator('#characterPortraitPreview').evaluate(img=>img.decode());
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#characterForm').scrollIntoViewIfNeeded();
      await page.screenshot({path:join(artifacts,'character-create-filled-'+width+'.png'),animations:'disabled'});
    }
    await page.locator('#characterSave').click();
    await page.waitForFunction(()=>document.getElementById('characterFormMsg').textContent.includes('Saved @ayaan'));
    for(const width of [1440,1024,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.evaluate(()=>window.scrollTo(0,0));
      await page.locator('#myCharacterCards img').first().evaluate(img=>img.decode());
      await page.locator('#presetCharacterCards img').first().evaluate(img=>img.decode());
      await page.screenshot({path:join(artifacts,'characters-'+width+'.png'),animations:'disabled'});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Characters must fit '+width);
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('.main-nav [data-section="create"]').click();
    await page.locator('#characterStatus-video').waitFor({state:'attached'});
    await page.getByRole('button',{name:'Choose characters'}).filter({visible:true}).click();
    await page.locator('#characterPicker[open]').waitFor();
    await page.locator('#characterPickerCards img').first().evaluate(img=>img.decode());
    await page.screenshot({path:join(artifacts,'character-picker-desktop.png'),animations:'disabled'});
    await page.fill('#characterSearch','ayaan');
    await page.getByRole('button',{name:'Use character',exact:true}).click();
    await page.evaluate(()=>{currentVideoModel().capabilities.audio={supported:true,max:3,roles:['audio_references'],formats:['wav','mp3']};renderVideoReferenceControls(false);scheduleCharacters('video');});
    await page.waitForFunction(()=>referenceItems.filter(x=>x.characterId).length===1&&audioReferenceItems.filter(x=>x.characterId).length===1);
    await page.locator('#promptEditor .character-inline-chip').waitFor();
    assert.equal(await page.locator('#promptEditor .character-inline-chip').textContent(),'@Ayaan');
    await page.locator('#promptEditor .character-inline-chip img').evaluate(img=>img.decode());
    assert(await page.locator('#prompt').inputValue().then(x=>x.includes('@ayaan')));
    assert.equal(await page.locator('#imagePreview .image-chip').count(),0);
    assert.equal(await page.locator('#audioReferenceList audio').count(),0);
    assert(await page.evaluate(()=>characterPrompt('video',document.getElementById('prompt').value).includes('@Image1')));
    await page.locator('#promptEditor').press('End');
    await page.keyboard.type('and @zar');
    await page.locator('#mentionMenu [role="option"]').filter({hasText:/zara/i}).click();
    await page.keyboard.type('talk');
    await page.waitForFunction(()=>referenceItems.filter(x=>x.characterId).length===2);
    await page.waitForFunction(()=>characterSubmissionReady('video'));
    assert.equal(await page.locator('#prompt').inputValue(),'@ayaan and @zara talk');
    assert.equal(await page.locator('#promptEditor .character-inline-chip').count(),2);
    assert.equal(await page.locator('#imagePreview .image-chip').count(),0);
    assert.equal(await page.locator('#audioReferenceList audio').count(),0);
    assert(await page.evaluate(()=>characterPrompt('video',document.getElementById('prompt').value).includes('Zara (@Image2)')));
    await page.locator('#imageInput').setInputFiles('public/assets/characters/kenji.webp');
    assert.equal(await page.locator('#imagePreview .image-chip').count(),1);
    assert.match(await page.locator('#imagePreview .mention-name').textContent(),/@Image1/);
    await page.locator('#imagePreview .remove-reference').click();
    assert.equal(await page.locator('#imagePreview .image-chip').count(),0);
    assert.equal(await page.evaluate(()=>referenceItems.filter(x=>x.characterId).length),2);
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#promptEditor').scrollIntoViewIfNeeded();
      await page.locator('#promptEditor .character-inline-chip img').last().evaluate(img=>img.decode());
      await page.screenshot({path:join(artifacts,'character-inline-'+width+'.png'),animations:'disabled'});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Character prompt must fit '+width);
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('.main-nav [data-section="cinema"]').click();
    assert.equal(await page.evaluate(()=>referenceItems.filter(x=>x.characterId).length),2);
    await page.locator('.main-nav [data-section="create"]').click();
    // Simulate switching from a WebP-capable model to OpenPix's JPEG/PNG contract.
    assert(await page.evaluate(()=>referenceItems.filter(x=>x.characterId).every(x=>x.file.type==='image/webp')));
    await page.evaluate(()=>{currentVideoModel().capabilities.image.formats=['jpg','jpeg','png'];currentVideoModel().capabilities.image.maxBytes=1024*1024;renderVideoReferenceControls(false);scheduleCharacters('video');});
    await page.waitForFunction(()=>referenceItems.filter(x=>x.characterId).length===2&&referenceItems.filter(x=>x.characterId).every(x=>x.file.type==='image/jpeg'));
    assert(await page.evaluate(async()=>{for(const item of referenceItems.filter(x=>x.characterId)){const bytes=new Uint8Array(await item.file.arrayBuffer());if(bytes[0]!==255||bytes[1]!==216||bytes[2]!==255||item.file.size>1024*1024)return false;}return true;}));
    await page.waitForFunction(()=>characterSubmissionReady('video'));
    const beforeCharacterPost=generationPosts;
    await page.locator('#generateBtn').click();
    await page.waitForFunction(()=>document.getElementById('genMsg').textContent.includes('Generation queued'));
    assert.equal(generationPosts,beforeCharacterPost+1);
    assert.match(characterVideoForm,/Character continuity references/);
    assert.match(characterVideoForm,/Ayaan \(@Image1, @Audio1\)/);
    assert.match(characterVideoForm,/Zara \(@Image2\)/);
    assert.match(characterVideoForm,/filename="ayaan-image.jpg"/);
    assert.match(characterVideoForm,/filename="zara-image.jpg"/);
    assert.match(characterVideoForm,/filename="ayaan-audio.wav"/);
    assert.equal(await page.locator('#prompt').inputValue(),'@ayaan @zara');
    await page.locator('#promptEditor').fill('No characters');
    await page.waitForFunction(()=>referenceItems.every(x=>!x.characterId)&&audioReferenceItems.every(x=>!x.characterId));
    assert.equal(await page.locator('#prompt').inputValue(),'No characters');
    assert.match(characterVideoForm,/name="characterContext"/);
    assert.match(characterVideoForm,/"prompt":"@ayaan and @zara talk"/);
    // The exact bug in the owner's recording: a legacy Reuse prompt from a
    // character job contains a provider appendix and two identical portraits.
    await page.evaluate(()=>{
      const common={model:currentVideoModel().id,mode:'reference-to-video',duration:4,aspect_ratio:'16:9',status:'completed',credits_cost:100};
      generations=[
        {...common,id:'history-legacy',prompt:'Ayaan sits on a chair next to @Image3.\n\nCharacter continuity references:\nAyaan (@Image2, @Audio1): Maintain this character’s identity and appearance from the saved portrait.'},
        {...common,id:'history-current',prompt:'@ayaan on @Image1',character_context:{version:1,prompt:'@ayaan on @Image1',characters:[{id:privateCharacters[0].id,alias:'ayaan',name:'Ayaan'}],imagePositions:[1]}}
      ];renderCreateGallery();
    });
    await page.locator('#createGallery button[onclick="reuseGeneration(\'history-legacy\')"]').click();
    await page.waitForFunction(()=>!videoReferenceRestoreInFlight&&referenceItems.filter(x=>x.characterId).length===1&&audioReferenceItems.filter(x=>x.characterId).length===1);
    assert.equal(await page.locator('#prompt').inputValue(),'@ayaan sits on a chair next to @Image1.');
    assert.equal(await page.locator('#promptEditor .character-inline-chip').textContent(),'@Ayaan');
    assert.equal(await page.locator('#imagePreview .image-chip').count(),1);
    assert.equal(await page.locator('#audioReferenceList audio').count(),0);
    assert.deepEqual(restoredHistoryFiles,['103']);
    assert.doesNotMatch(await page.locator('#createGallery').textContent(),/Character continuity references/);
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#promptEditor').scrollIntoViewIfNeeded();
      await page.locator('#promptEditor .character-inline-chip img').evaluate(img=>img.decode());
      await page.screenshot({path:join(artifacts,'character-reuse-'+width+'.png'),animations:'disabled'});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Reused character prompt must fit '+width);
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('#createGallery button[onclick="reuseGeneration(\'history-current\')"]').click();
    await page.waitForFunction(()=>!videoReferenceRestoreInFlight&&referenceItems.filter(x=>x.characterId).length===1&&audioReferenceItems.filter(x=>x.characterId).length===1);
    assert.equal(await page.locator('#prompt').inputValue(),'@ayaan on @Image1');
    assert.equal(await page.locator('#imagePreview .image-chip').count(),1);
    assert.deepEqual(restoredHistoryFiles,['103','103']);
    await page.locator('#promptEditor').fill('No characters');
    await page.waitForFunction(()=>referenceItems.every(x=>!x.characterId)&&audioReferenceItems.every(x=>!x.characterId));
    await page.setViewportSize({width:390,height:844});
    await page.getByRole('button',{name:'Choose characters'}).filter({visible:true}).click();
    await page.locator('#characterPickerCards img').first().evaluate(img=>img.decode());
    await page.screenshot({path:join(artifacts,'character-picker-mobile.png'),animations:'disabled'});
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#characterPicker').isVisible(),false);
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(()=>{
      config.imagePricing=[{id:'fixture_image',label:'Image fixture',cost:10,aspectRatios:['1:1'],capabilities:{image:{supported:true,max:3,roles:['image'],formats:['png'],maxBytes:4*1024*1024}}}];
      renderImageConfig();go('images');
    });
    await page.fill('#imagePrompt','@maya portrait');
    await page.waitForFunction(()=>imageReferenceItems.filter(x=>x.characterId).length===1);
    await page.locator('#imagePromptEditor .character-inline-chip').waitFor();
    assert.equal(await page.locator('#imagePromptEditor .character-inline-chip').textContent(),'@Maya');
    assert.equal(await page.locator('#imageGenPreview .image-chip').count(),0);
    assert.equal(await page.evaluate(()=>imageReferenceItems.filter(x=>x.characterId).length),1);
    await page.locator('#generateImageBtn').click();
    await page.waitForFunction(()=>document.getElementById('imageGenMsg').textContent.includes('Image generation queued'));
    assert.match(characterImageForm,/Maya \(@Image1\)/);
    assert.match(characterImageForm,/filename="maya-image.png"/);
    assert.match(characterImageForm,/"prompt":"@maya portrait"/);
    await page.evaluate(()=>{
      imageGenerations=[{id:'history-image',status:'completed',mode:'reference-to-image',model:'fixture_image',aspect_ratio:'1:1',credits_cost:10,
        prompt:'Maya portrait\n\nCharacter continuity references:\nMaya (@Image1): Maintain this character’s identity and appearance from the saved portrait.',
        reference_images:[{id:201,position:0,filename:'maya-image.webp',mime_type:'image/webp',url:'/assets/characters/maya.webp'}]}];
      renderImageGallery();
    });
    await page.locator('#imageGallery button[onclick="reuseImageGeneration(\'history-image\')"]').click();
    await page.waitForFunction(()=>imageReferenceItems.filter(x=>x.characterId).length===1);
    assert.equal(await page.locator('#imagePrompt').inputValue(),'@maya portrait');
    assert.equal(await page.locator('#imagePromptEditor .character-inline-chip').textContent(),'@Maya');
    assert.equal(await page.locator('#imageGenPreview .image-chip').count(),0);
    await page.evaluate(()=>go('characters'));
    await page.setViewportSize({width:390,height:900});
    await page.getByRole('button',{name:'+ New character',exact:true}).click();
    await page.screenshot({path:join(artifacts,'character-form-mobile.png'),animations:'disabled'});
    // Voice Studio's upload jobs must not call the quote endpoint or wait
    // for its result; test the actual create UI at multiple viewport widths.
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(()=>{config.voice={enabled:true};renderVoiceConfig();go('voices');});
    await page.locator('#voices.active').waitFor();
    await page.waitForFunction(()=>voiceOptions.voices?.length===1);
    await page.locator('[data-voice-tool="dubbing"]').click();
    await page.locator('#voiceFile').setInputFiles({name:'media.mp3',mimeType:'audio/mpeg',buffer:Buffer.from('mock media; backend unit test uses real MP3')});
    assert.equal(await page.getByRole('button',{name:'Check credits',exact:true}).count(),0);
    assert.equal(await page.locator('#voiceCost').textContent(),'Calculated on start');
    for(const width of [1440,768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#generateVoiceBtn').scrollIntoViewIfNeeded();
      await page.screenshot({path:join(artifacts,'voice-dubbing-one-click-'+width+'.png'),animations:'disabled'});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Dubbing must fit '+width);
      assert(await page.locator('#voiceHistory').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Voice history must fit '+width);
      if(width<=390){await page.locator('#voices .page-head').scrollIntoViewIfNeeded();await page.screenshot({path:join(artifacts,'voice-dubbing-top-'+width+'.png'),animations:'disabled'});}
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('connection was interrupted'));
    assert.equal(voiceRequests.length,1);assert.equal(voiceQuoteRequests.length,0);
    assert.equal(await page.locator('#voiceFile').evaluate(el=>el.files.length),1);
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('Queued.'));
    assert.equal(voiceRequests[0].body.requestKey,voiceRequests[1].body.requestKey);
    assert.equal(voiceRequests[1].filename,'media.mp3');assert.equal(voiceRequests[1].body.targetLanguage,'ur');
    await page.locator('#voiceFile').setInputFiles({name:'clip.mp4',mimeType:'video/mp4',buffer:Buffer.from('mock video')});
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('Queued.'));
    assert.equal(voiceRequests[2].filename,'clip.mp4');
    await page.locator('[data-voice-tool="voice-changer"]').click();
    await page.locator('#voiceFile').setInputFiles({name:'source.wav',mimeType:'audio/wav',buffer:Buffer.from('mock audio')});
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('Queued.'));
    assert.equal(voiceRequests[3].body.operation,'voice-changer');
    assert.equal(voiceQuoteRequests.length,0);
    // Even if a passive text estimate fails, Generate still works.
    await page.locator('[data-voice-tool="speech"]').click();
    await page.locator('#voiceText').fill('Hello world.');
    await page.waitForFunction(()=>document.getElementById('voiceCost').textContent==='Calculated on start');
    await page.waitForTimeout(650);
    assert.equal(voiceQuoteRequests.length,1);
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('Queued.'));
    assert.equal(voiceRequests[4].body.operation,'speech');
    await page.locator('[data-voice-tool="cloning"]').click();
    await page.locator('#cloneSpeechVoice').selectOption('12');
    await page.locator('#cloneSpeechText').fill('Hello from my own clone.');
    await page.locator('#cloneSpeechBtn').click();
    await page.waitForFunction(()=>document.getElementById('cloneSpeechMsg').textContent.includes('Cloned speech queued.'));
    assert.equal(voiceRequests[5].body.operation,'clone-speech');
    assert.equal(voiceQuoteRequests.length,1);

    // The shared recorder uses a real Chromium fake microphone, records a WAV,
    // hands it to existing file upload flows, and stops media tracks promptly.
    await page.evaluate(()=>{
      window.__micTracks=[];
      window.__getMic=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia=async options=>{const stream=await window.__getMic(options);window.__micTracks.push(...stream.getTracks());return stream;};
    });
    const record=async(kind,ms)=>{
      await page.locator('#'+kind+'RecordBtn').click();
      await page.waitForFunction(k=>document.getElementById(k+'RecordBtn').dataset.recording==='true',kind);
      await page.waitForTimeout(ms);
      await page.locator('#'+kind+'RecordBtn').click();
      await page.waitForFunction(k=>document.getElementById(k+'RecordStatus').textContent.includes('Recording ready'),kind);
      assert(await page.evaluate(()=>__micTracks.every(t=>t.readyState==='ended')));
    };
    // Cloning requires at least ten seconds; a short capture is rejected.
    await page.locator('#cloneRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('cloneRecordBtn').dataset.recording==='true');
    await page.waitForTimeout(700);
    await page.locator('#cloneRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('cloneRecordStatus').textContent.includes('at least 10 seconds'));
    assert.equal(await page.locator('#cloneVoiceFile').evaluate(el=>el.files.length),0);
    await record('clone',10400);
    await page.locator('#cloneRecordedPreview audio').waitFor({state:'visible'});
    await page.locator('#cloneVoiceName').fill('Recorded fixture');
    await page.screenshot({path:join(artifacts,'record-voice-clone-desktop.png'),animations:'disabled'});
    await page.setViewportSize({width:390,height:900});
    await page.locator('#cloneRecordBtn').scrollIntoViewIfNeeded();
    await page.screenshot({path:join(artifacts,'record-voice-clone-mobile.png'),animations:'disabled'});
    // This mock uses multipart for the clone; the direct-upload route has its own fixture.
    await page.evaluate(()=>{window.__uploadForRecorder=uploadReferencesDirect;uploadReferencesDirect=async()=>null;});
    await page.locator('#cloneVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('cloneVoiceMsg').textContent.includes('Clone queued.'));
    assert.deepEqual(recordedCloneRequests,['Recorded fixture']);
    assert.equal(await page.locator('#cloneRecordedPreview').isVisible(),false);
    await page.evaluate(()=>{uploadReferencesDirect=window.__uploadForRecorder;});
    await page.setViewportSize({width:1440,height:900});
    await page.locator('[data-voice-tool="dubbing"]').click();
    // Denial is actionable, upload remains available, no track is left running.
    await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=async()=>{throw new DOMException('Denied','NotAllowedError');};});
    await page.locator('#sourceRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('sourceRecordStatus').textContent.includes('Microphone access denied'));
    assert.equal(await page.locator('#voiceFile').isEnabled(),true);
    await page.evaluate(()=>{navigator.mediaDevices.getUserMedia=async options=>{const stream=await window.__getMic(options);window.__micTracks.push(...stream.getTracks());return stream;};});
    await record('source',1000);
    assert.equal(await page.locator('#voiceFile').evaluate(el=>el.files[0].name),'recorded-voice.wav');
    await page.locator('#sourceRecordedPreview audio').waitFor({state:'visible'});
    await page.screenshot({path:join(artifacts,'record-dubbing-desktop.png'),animations:'disabled'});
    for(const width of [768,390,320]){
      await page.setViewportSize({width,height:900});
      await page.locator('#sourceRecordBtn').scrollIntoViewIfNeeded();
      await page.screenshot({path:join(artifacts,'record-dubbing-'+(width===390?'mobile':width)+'.png'),animations:'disabled'});
      assert(await page.locator('#sourceRecordedPreview').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Recorded preview fits '+width);
    }
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('Queued.'));
    assert.equal(voiceRequests[6].body.operation,'dubbing');assert.equal(voiceRequests[6].filename,'recorded-voice.wav');
    assert.equal(await page.locator('#sourceRecordedPreview').isVisible(),false);
    await page.locator('[data-voice-tool="voice-changer"]').click();
    await record('source',1000);
    await page.locator('#sourceRecordedPreview button').click();
    assert.equal(await page.locator('#voiceFile').evaluate(el=>el.files.length),0);
    await record('source',1000);
    await page.locator('#generateVoiceBtn').click();
    await page.waitForFunction(()=>document.getElementById('voiceMsg').textContent.includes('Queued.'));
    assert.equal(voiceRequests[7].body.operation,'voice-changer');assert.equal(voiceRequests[7].filename,'recorded-voice.wav');
    // Leaving an active capture releases the mic and does not add a file.
    await page.locator('#sourceRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('sourceRecordBtn').dataset.recording==='true');
    await page.evaluate(()=>go('create'));
    assert(await page.evaluate(()=>__micTracks.every(t=>t.readyState==='ended')));
    assert.equal(await page.locator('#voiceFile').evaluate(el=>el.files.length),0);
    await page.setViewportSize({width:1440,height:900});
    await page.evaluate(()=>{
      $('prompt').value='';clearAudioReferenceItems();clearVideoReferenceItems();clearReferenceItems();
      currentVideoModel().capabilities.audio={supported:false,max:0};renderVideoReferenceControls(false);
    });
    assert.equal(await page.locator('#referenceRecordBtn').isVisible(),false);
    await page.evaluate(()=>{currentVideoModel().capabilities.audio={supported:true,max:2,roles:['audio_references'],formats:['wav','mp3'],maxSeconds:2};renderVideoReferenceControls(false);});
    await page.locator('#referenceRecordBtn').waitFor({state:'visible'});
    // Automatic stop respects the selected model's maximum duration.
    await page.locator('#referenceRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('referenceRecordBtn').dataset.recording==='true');
    await page.waitForFunction(()=>document.getElementById('referenceRecordStatus').textContent.includes('Recording ready'));
    assert.equal(await page.evaluate(()=>audioReferenceItems.length),1);
    assert(await page.evaluate(()=>audioReferenceItems[0].file.size<=44+2*48000));
    assert(await page.evaluate(()=>__micTracks.every(t=>t.readyState==='ended')));
    await page.locator('#audioReferenceList audio').waitFor({state:'visible'});
    await page.locator('#referenceRecordBtn').scrollIntoViewIfNeeded();
    await page.screenshot({path:join(artifacts,'record-video-reference-desktop.png'),animations:'disabled'});
    await page.evaluate(()=>go('cinema'));
    assert.equal(await page.locator('#referenceRecordBtn').isVisible(),true);
    await page.setViewportSize({width:390,height:900});
    await page.locator('#referenceRecordBtn').scrollIntoViewIfNeeded();
    await page.screenshot({path:join(artifacts,'record-cinema-reference-mobile.png'),animations:'disabled'});
    await record('reference',900);
    assert.equal(await page.evaluate(()=>audioReferenceItems.length),2);
    await page.locator('#referenceRecordBtn').click();
    await page.waitForFunction(()=>document.getElementById('referenceRecordStatus').textContent.includes('Remove an audio reference'));
    assert.equal(await page.evaluate(()=>audioReferenceItems.length),2);
    assert.deepEqual(errors, []);
    console.log('Video Tools, characters, one-click Voice Studio and shared microphone recording checks passed.');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
