'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const {renderAdminPage}=require('../src/page_assets');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 } });
  await page.addInitScript(() => {
    if (!crypto.randomUUID) Object.defineProperty(crypto, 'randomUUID', { value: () => '12345678-1234-4abc-8abc-123456789abc' });
  });
  const artifacts = 'artifacts/provider-admin-ui'; fs.mkdirSync(artifacts, { recursive: true });
  const errors = [], requests = [], writes = [];
  let api888Imports=0, longAiImport=null, pureamChecks=0, pureamImports=0, pureamEnabled=false;
  let renderTest = null, paidRequests = 0, eveSetupWrite = null;
  let settingsReads=0, staleNavRequests=0;
  const renderProof = { expiresAt: Date.now() + 5 * 60 * 1000, signature: 'fixture-proof' };
  page.on('pageerror', error => errors.push(error.message));
  const names = Array.from({ length: 35 }, (_, i) => ({ key: 'video:example_' + i, id: 'example_' + i,
    studio: 'video', vendor: 'Example provider', defaultName: 'Example model ' + i, name: '', hdEnhance: true }));
  const catalog = prefix => Array.from({ length: 75 }, (_, i) => ({ id: i, providerModelId: prefix + '-test-' + i,
    label: prefix + ' Model ' + i, mediaType: 'video', aspectRatios: ['16:9', '9:16'], resolutions: ['720p'], durations: [4, 15],
    ready: true, enabled: true, available: true, adapterSupported: true,
    pricing: { video_duration_pricing: [{ resolution: '720p', cost_per_second: 0.02 }] } }));
  const vercel = catalog('Vercel'), argo = catalog('Argo');
  const api888=[
    {...argo[0],providerModelId:'w3-c1',upstreamAvailable:false,upstreamStatus:'no_recent_success',api888:{billing:'job',sourceCny:4}},
    {...argo[1],providerModelId:'sd2.5-720p-full',upstreamAvailable:true,upstreamStatus:'available',api888:{billing:'job',sourceCny:6.3}}
  ];
  await page.route('http://cmmtools.test/**', async route => {
    const request = route.request(), url = new URL(request.url()), pathname = url.pathname;
    requests.push(pathname + url.search);
    const json = value => route.fulfill({ json: { ok: true, ...value } });
    if (pathname === '/admin-console') return route.fulfill({ contentType: 'text/html', body: renderAdminPage() });
    if(pathname==='/provider-admin.js'){staleNavRequests++;return route.fulfill({contentType:'application/javascript',body:'window.selectProviderSource = () => {};'});}
    if (pathname === '/admin/aivid/status') return json({ configured: false, apiKeyConfigured: false, endpoint: 'https://production-sfo.browserless.io', ttlDays: 1, login: { state: 'idle' } });
    if (pathname === '/admin/provider-settings' && request.method()==='GET' && ++settingsReads===1) return route.fulfill({status:503,json:{ok:false,error:'Temporary settings outage'}});
    if (pathname === '/admin/provider-settings') return json({ settings: { argolink: { enabled: true, apiKeyConfigured: true }, longai: { enabled: false, apiKeyConfigured: true }, allowProviderCharges: false } });
    if (pathname === '/admin/eveapis/setup') {
      if (request.method()==='POST')eveSetupWrite=request.postDataJSON();
      return json({configured:Boolean(eveSetupWrite),enabled:Boolean(eveSetupWrite?.enabled),
        models:[{label:'Wan 3.0',ready:Boolean(eveSetupWrite),rates:eveSetupWrite?{'480p':2.5}:{},billing:'videos'}]});
    }
    if (pathname === '/admin/longai/check') { assert.equal(request.method(), 'GET'); return json({ providerStatus: 401, elapsedMs: 125 }); }
    if (pathname === '/admin/longai/import') { assert.equal(request.method(), 'POST'); longAiImport = request.postDataJSON(); return json({ models: [] }); }
    if (pathname === '/admin/longai/video-tests') return json({
      source: 'snapshot', snapshotDate: '2026-11-08', keyConfigured: true,
      models: [{ id: 'seedance-2.0-mini', sellers: 1 }, { id: 'kling-video-o-1', sellers: 2 }, { id: 'zero-video', sellers: 0 }],
    });
    if (pathname === '/admin/longai/video-tests/model') {
      assert.equal(request.method(), 'GET');
      const id = url.searchParams.get('model');
      return json(id === 'seedance-2.0-mini' ? { id, status: 'visible', elapsedMs: 25, renderProof } :
        { id, status: 'not_visible', elapsedMs: 25 });
    }
    if (pathname === '/admin/longai/video-tests/renders') {
      if (request.method() === 'GET') return json({ tests: renderTest ? [renderTest] : [], paidEnabled: true });
      assert.equal(request.method(), 'POST');
      paidRequests++;
      const { id, model, confirmPaid, renderProof: submittedProof } = request.postDataJSON();
      assert.match(id, /^[a-f0-9-]{36}$/i);
      assert.equal(model, 'seedance-2.0-mini');
      assert.equal(confirmPaid, true);
      assert.deepEqual(submittedProof, renderProof);
      renderTest = { id, model, status: 'verified', taskId: 'fixture_task', diagnostic: 'Completed and verified a full MP4.' };
      return json({ test: { id, model, status: 'queued' } });
    }
    if(pathname==='/admin/huiqu/check')return json({accessibleModels:1,supportedModels:1,total:2});
    if(pathname==='/admin/huiqu/sync')return json({total:2,enabled:1});
    if(pathname==='/admin/huiqu/performance')return json({models:{}});
    if(pathname==='/admin/provider-models'&&url.searchParams.get('provider')==='huiqu')return json({models:[
      {id:100,label:'Wan 3.0 · Huiqu',providerModelId:'wan-fixture',publicModelId:'huiqu_fixture',available:true,ready:true,enabled:true,resolutions:['720p'],durations:[2,30],huiqu:{price:{priceCny:0.35,unit:'second'}},referenceCapabilities:{image:{max:10},video:{max:5},audio:{max:5}}},
      {id:101,label:'Official token model',providerModelId:'token-fixture',available:true,ready:false,enabled:true,setupReason:'Token billing requires verification',resolutions:['720p'],durations:[4,15],huiqu:{},referenceCapabilities:{}}
    ]});
    if (pathname === '/admin/puream/check') { assert.equal(request.method(),'POST'); pureamChecks++; return json({accessibleModels:1,supportedModels:1}); }
    if (pathname === '/admin/puream/sync') { assert.equal(request.method(),'POST'); pureamImports++; return json({total:1,enabled:Number(pureamEnabled)}); }
    if (pathname === '/admin/puream/models') {
      assert.equal(request.method(),'POST'); pureamEnabled=request.postDataJSON().enabled; return json({total:1});
    }
    if (pathname === '/admin/provider-models' && url.searchParams.get('provider') === 'puream') return json({models:[{
      id:1,label:'Wan 3.0 · Puream TEST',providerModelId:'puream-wan3-fixture',publicModelId:'puream_wan3_fixture',
      available:true,ready:true,enabled:pureamEnabled,puream:{tiers:{'480p':{durations:[2,4],unit:'second',priceCny:0.2475}}},
      referenceCapabilities:{image:{max:9},video:{max:5},audio:{max:3}}
    }]});
    if (pathname === '/admin/puream/performance') return json({models:{'puream_wan3_fixture':{successRate:100,samples:2,averageLatencyMs:1000}}});
    if (pathname === '/admin/provider-models' && url.searchParams.get('provider') === 'longai') return json({ models: [] });
    if (pathname === '/admin/model-names') {
      if(request.method()==='POST'){
        const body=request.postDataJSON();
        for(const row of names)if(Object.hasOwn(body.names||{},row.key))row.name=body.names[row.key];
      }
      return json({models:names});
    }
    if (pathname === '/admin/api888/sync') { api888Imports++; assert.equal(request.method(),'POST'); return json({total:2,ready:2}); }
    if (pathname === '/admin/provider-models') return json({ models: url.searchParams.get('provider') === 'vercel' ? vercel : url.searchParams.get('provider') === 'api888' ? api888 : argo });
    if (pathname === '/admin/vercel/models/0/price') {
      const body = request.postDataJSON(); writes.push(body); vercel[0].priceOverride = body.price; return json({});
    }
    if (pathname.startsWith('/admin/')) return json({ stats: { users: 1, generations: 0, active: 0, completed: 0 },
      models: [], providers: [], entries: [], boots: [], config: {}, web: { slowRequests: [], startedAt: new Date().toISOString() } });
    const file = path.join('public', pathname);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return route.fulfill({ path: file });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto('http://cmmtools.test/admin-console');
  await page.locator('#tokenInput').fill('fixture-admin');
  await page.getByRole('button', { name: 'Open dashboard', exact: true }).click();
  await page.locator('#adminApp').waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Provider', exact: true }).click();
  const retired=["aivid","argolink","higgsfield","wxksai","puream","huiqu","omnibiu","sluice","longai","vercel","smartaipi","novai"];
  const retained=["api888","vidancee","openpix","oairegbox","lumenon","eveapis","vgenv","vibi","fal"];
  assert.deepEqual((await page.locator('[data-source-key]').evaluateAll(nodes=>nodes.map(n=>n.dataset.sourceKey))).sort(),retained.sort());
  for(const key of retired){
    assert.equal(await page.locator('[data-source-key="'+key+'"]').count(),0);
    assert.equal(await page.locator('[data-provider-source="'+key+'"]').count(),0);
    assert.equal(await page.locator('#globalModelsVisible-'+key).count(),0);
    assert.equal(await page.locator('#providerSourceSelect option[value="'+key+'"]').count(),0);
  }
  assert.equal(await page.locator('[data-provider-source]:visible').count(),1);
  await page.locator('#provider-nav-status-api888').filter({hasText:'Settings unavailable'}).waitFor();
  await page.locator('#providerSettingsRetry').click();
  await page.locator('#provider-nav-status-api888').filter({hasText:'Needs setup'}).waitFor();
  assert.equal(staleNavRequests,0);
  await page.screenshot({path:path.join(artifacts,'connections-desktop.png'),fullPage:true});
  await page.getByRole('button', { name: /^888API Video/ }).click();
  await page.getByRole('button',{name:'Import models & prices',exact:true}).click();
  await page.locator('#api888ActionMsg').filter({hasText:'2 selected models imported · 2 priced and enabled.'}).waitFor();
  assert.equal(api888Imports,1);
  await page.getByText('Inspect all imported 888API models',{exact:true}).click();
  await page.locator('#api888ModelAudit').getByText(/Imported · Hidden in Studio \(888API: no recent success\)/).waitFor();
  assert.match(await page.locator('#api888ModelSummary').innerText(),/1 video \/ 0 image ready to offer/);
  assert.equal(requests.some(url=>url.includes('/v1/videos')),false);
  await page.locator('#api888ApiKey').fill('private-unsaved-fixture');
  await page.locator('[data-source-key="openpix"]').click();
  await page.locator('[data-source-key="api888"]').click();
  assert.equal(await page.locator('#api888ApiKey').inputValue(),'private-unsaved-fixture');
  await page.locator('#providerSourceSearch').fill('voice');
  assert.equal(await page.locator('[data-source-key]:visible').count(),1);
  await page.locator('#providerSourceSearch').fill('');
  assert.equal(await page.locator('[data-source-key]:visible').count(),retained.length);
  await page.locator('[data-source-key="eveapis"]').click();
  const eveCard=page.locator('[data-provider-source="eveapis"]');
  await eveCard.getByText('Saved key: not configured').waitFor();
  assert.equal(await eveCard.locator('#eveapisApiKey').getAttribute('type'),'password');
  await eveCard.locator('#eveapisApiKey').fill('fixture-eve-key');
  await eveCard.locator('#eveapisEnabled').check();
  await eveCard.getByRole('button',{name:'Save and check catalog'}).click();
  await eveCard.getByText('Wan 3.0 · 480p ¥2.5 per video').waitFor();
  assert.deepEqual(eveSetupWrite,{apiKey:'fixture-eve-key',enabled:true,clearKey:false,refresh:true});
  assert.equal(await eveCard.locator('#eveapisApiKey').inputValue(),'');
  assert.equal(await page.locator('[data-source-key="omnibiu"]').count(),0);
  assert.equal(await page.locator('[data-tab="longAiVideoTests"]').count(),0);
  assert.equal(await page.locator('[data-tab="aividHistory"]').count(),0);
  await page.getByRole('button', { name: 'Video Model Names', exact: true }).click();
  await page.locator('#provider-pager-names').filter({ hasText: 'of 35 models' }).waitFor();
  assert.equal(await page.locator('#modelNameStudio').inputValue(),'video');
  await page.locator('[data-key="video:example_0"]').fill('My saved model name');
  await page.getByRole('button',{name:'Save names',exact:true}).click();
  await page.locator('#modelNameMsg').filter({hasText:'Saved.'}).waitFor();
  assert.equal(names[0].name,'My saved model name');
  await page.locator('[data-key="video:example_0"]').locator('..').getByRole('button',{name:'Reset name',exact:true}).click();
  await page.getByRole('button',{name:'Save names',exact:true}).click();
  await page.locator('#modelNameMsg').filter({hasText:'Saved.'}).waitFor();
  assert.equal(names[0].name,'');
  assert.equal(await page.locator('#modelNameRows tr').count(), 10);
  await page.locator('[data-key="video:example_0"]').fill('My unsaved model name');
  await page.locator('#provider-pager-names').getByRole('button', { name: 'Next', exact: true }).click();
  await page.locator('#provider-pager-names').getByRole('button', { name: 'Previous', exact: true }).click();
  assert.equal(await page.locator('[data-key="video:example_0"]').inputValue(), 'My unsaved model name');
  assert.equal(await page.getByRole('tab',{name:'Vercel catalog',exact:true}).count(),0);
  assert.equal(await page.getByRole('tab',{name:'ArgoLink catalog',exact:true}).count(),0);
  await page.getByRole('tab',{name:'Advanced',exact:true}).click();
  await page.getByRole('tab',{name:'Connections',exact:true}).click();
  await page.setViewportSize({width:390,height:900});
  await page.locator('#providerSourceSelect').selectOption('api888');
  assert.equal(await page.locator('[data-provider-source="api888"]').isVisible(),true);
  assert.equal(await page.locator('#api888ApiKey').inputValue(),'private-unsaved-fixture');
  assert.equal(await page.locator('[data-provider-source]:visible').count(),1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  assert.equal(overflow, false);
  await page.screenshot({ path: path.join(artifacts, 'connections-mobile.png'), fullPage: true });
  await page.getByRole('tab', { name: 'Models', exact: true }).click();
  assert.equal(await page.locator('[data-key="video:example_0"]').count(), 1); // DOM edits survived navigation.
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  assert.deepEqual(errors, []);
  assert.equal(requests.some(url=>retired.some(key=>url.startsWith('/admin/'+key+'/'))),false);
  assert.equal(paidRequests,0);
  console.log('Provider desktop/mobile navigation, search, pagination, edit retention and price save passed.');
  await browser.close();
})().catch(error => { console.error(error); process.exit(1); });
