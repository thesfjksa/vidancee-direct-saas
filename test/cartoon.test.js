const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const cartoon = require('../src/cartoon.js');
// Modules capture the database helpers when first loaded, so the test database
// is installed before the worker and server are required.
let execute = async sql => { throw new Error('Unexpected test SQL: ' + sql); };
const db = { execute: (...a) => execute(...a), query: (...a) => execute(...a),
  async getConnection() { return { execute: db.execute, query: db.query, async beginTransaction() {}, async commit() {}, async rollback() {}, release() {} }; } };
const dbModule = require('../src/db.js');
Object.assign(dbModule, { dbConfigured: () => true, getPool: () => db, initDb: async () => true, dbHealth: async () => ({ connected: true }) });
const { GenerationWorker } = require('../src/worker_admin_settings.js');

const job = (extra = {}) => ({ id: 'j1', model: 'minimax_h3', duration: 10, aspect_ratio: '9:16', mode: 'text-to-video', prompt: 'A fox cub chases fireflies',
  generation_options: JSON.stringify({ studio: 'cartoon', cartoonStyle: 'anime' }), ...extra });

test('cartoon styles shape the provider prompt but not the stored prompt', () => {
  assert.equal(cartoon.isCartoonJob(job()), true);
  assert.equal(cartoon.isCartoonJob({ ...job(), generation_options: null }), false);
  assert.match(cartoon.providerPrompt(job()), /^Japanese anime style: .* Scene: A fox cub chases fireflies$/);
  assert.equal(cartoon.providerPrompt({ prompt: 'plain video', generation_options: '{}' }), 'plain video');
  assert.throws(() => cartoon.normalizeCartoonRequest({ cartoonStyle: 'oil', model: 'minimax_h3' }), /Choose a cartoon style/);
  assert.deepEqual(cartoon.normalizeCartoonRequest({ cartoonStyle: 'anime', model: 'minimax_h3_cinematic' }), { studio: 'cartoon', cartoonStyle: 'anime' });
  // Old Seedance ids are gone; Seedance Lite now uses sl_* (Sluice).
  assert.throws(() => cartoon.normalizeCartoonRequest({ cartoonStyle: 'clay', model: 'seedance_2.5' }), /supports Seedance Lite and MiniMax H3/);
  assert.throws(() => cartoon.normalizeCartoonRequest({ cartoonStyle: 'anime', model: 'argo_wan_3' }), /supports Seedance Lite and MiniMax H3/);
  assert.throws(() => cartoon.normalizeCartoonRequest({ cartoonStyle: 'anime', model: 'seedance_2_0_mini' }), /supports Seedance Lite and MiniMax H3/);
  assert.equal(cartoon.looksOutOfCredits(new Error('HTTP 402')), true);
  assert.equal(cartoon.looksOutOfCredits(new Error('Network timeout')), false);
  const config = cartoon.publicCartoonConfig(true, [{ id: 'seedance_2.5' }, { id: 'minimax_h3' }, { id: 'minimax_h3_cinematic' }]);
  assert.deepEqual(config.pricing.map(m => m.id), ['minimax_h3_cinematic']);
  assert.equal(config.styles.length, 5);
  assert.equal(JSON.stringify(config).includes('directive'), false);
});

test('the worker video queue runs MiniMax H3 on vgenv only', () => {
  const w = new GenerationWorker();
  Object.assign(w, { vgenvEnabled: true, vgenv: {} });
  assert.equal(w.chooseProvider(job(), 1), 'vgenv');
  assert.equal(w.chooseProvider(job(), 0), null); // no free slot
  assert.equal(w.chooseProvider(job(), 1, { vgenv: false }), null); // customer has no access
  assert.equal(w.chooseProvider(job({ model: 'seedance_2.5' }), 1), null); // Seedance Lite was removed
  w.stop?.();
});

test('Cartoon Studio jobs are accepted for its models only and keep the style on the job', async t => {
  process.env.PORT = '0'; process.env.HOST = '127.0.0.1'; process.env.WORKER_ENABLED = 'false'; process.env.ADMIN_TOKEN = 'cartoon-admin';
  const user = { id: 1, email: 'c@example.com', credits: 500, status: 'active', plan_code: 'pro', role: 'user' };
  const settings = new Map(Object.entries({ vgenv_api_key: 'vg', vgenv_enabled: 'true', allow_provider_charges: 'true' })
    .map(([k, v]) => [k, { setting_key: k, setting_value: v, is_secret: 0 }]));
  let inserted = null;
  execute = async (sql, args = []) => {
    if (sql.startsWith('CREATE')) return [[], []];
    if (/^(INSERT INTO|DELETE FROM) runtime_boots/.test(sql)) return [{ affectedRows: 1 }];
    if (sql.includes('SELECT setting_key')) return [[...settings.values()]];
    if (sql.startsWith('SELECT provider,enabled')) return [[]];
    if (sql.includes('FROM users WHERE id') ) return [[user]];
    if (sql.includes('COUNT(*) AS total FROM generations')) return [[{ total: 0 }]];
    if (sql.includes('INSERT INTO generations')) { inserted = args; return [{ affectedRows: 1 }]; }
    if (sql.startsWith('UPDATE users SET credits') || sql.includes('INSERT INTO credit_transactions')) return [{ affectedRows: 1 }];
    if (sql.includes('SELECT * FROM generations WHERE id')) return [[{ id: inserted[0], user_id: 1, mode: inserted[4], model: inserted[5], duration: inserted[6], resolution: inserted[7], aspect_ratio: inserted[8], prompt: inserted[9], status: 'queued', credits_cost: inserted[10], generation_options: inserted[13] }]];
    throw new Error('Unexpected test SQL: ' + sql);
  };
  const auth = require('../src/auth.js'); const originalAuth = { ...auth };
  auth.requireUser = async () => user; auth.userFromRequest = async () => user;
  const server = require('../server.js');
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); Object.assign(auth, originalAuth); });
  if (!server.listening) await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const post = async body => { const r = await fetch(origin + '/api/generations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };

  const config = await (await fetch(origin + '/api/config')).json();
  assert.equal(config.cartoon.enabled, true);
  assert.deepEqual(config.cartoon.styles.map(s => s.id), ['3d', 'anime', '2d', 'clay', 'comic']);
  assert.deepEqual(config.cartoon.pricing.map(m => m.id), ['minimax_h3_cinematic', 'minimax_h3_origin']);
  // Video Studio lists MiniMax H3 (ArgoLink and Higgsfield are not configured here); Seedance Lite is gone.
  assert.deepEqual(config.pricing.map(m => m.id), ['minimax_h3_cinematic', 'minimax_h3_origin']);
  assert.equal(config.pricing.some(m => m.id === 'seedance_2_0_mini'), false);

  assert.equal((await post({ prompt: 'A dragon', model: 'minimax_h3_cinematic', duration: 10, aspectRatio: '9:16', cartoonStyle: 'watercolor' })).status, 400);
  assert.equal((await post({ prompt: 'A dragon', model: 'seedance_2.5', duration: 10, aspectRatio: '9:16', cartoonStyle: 'clay' })).status, 400);
  assert.equal((await post({ prompt: 'A dragon', model: 'seedance_2.5', duration: 10, aspectRatio: '9:16' })).status, 400);
  assert.equal((await post({ prompt: 'A dragon', model: 'minimax_h3_origin_standard', duration: 4, resolution: '480p', aspectRatio: '9:16', cartoonStyle: 'clay' })).status, 404);
  assert.equal((await post({ prompt: 'A dragon', model: 'minimax_h3_origin_standard', duration: 4, resolution: '480p', aspectRatio: '9:16' })).status, 404);
  assert.equal((await post({ prompt: 'A dragon', model: 'cmmtools_origin_2_0', duration: 4, resolution: '480p', aspectRatio: '9:16', cartoonStyle: 'clay' })).status, 404);
  for(const cartoonStyle of [undefined,'anime']){
    const body={prompt:'A dragon',model:'minimax_beast',duration:10,resolution:'768p',aspectRatio:'9:16',cartoonStyle};
    assert.equal((await post(body)).status,404);
    const quote=await fetch(origin+'/api/model-cost',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...body,mediaType:'video'})});
    assert.equal(quote.status,404);
  }
  assert.equal(inserted, null);
  const ok = await post({ prompt: 'A dragon learns to fly', model: 'minimax_h3_cinematic', duration: 10, resolution: '768p', aspectRatio: '9:16', cartoonStyle: 'clay' });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.generation.prompt, 'A dragon learns to fly');
  assert.deepEqual(JSON.parse(inserted[13]), { studio: 'cartoon', cartoonStyle: 'clay', clientDevice:'desktop', vgenvImageTransport:'inline-v1' });
  assert.equal(inserted[2], 'vgenv');
  const previousJob = inserted;
  const mini = await post({ prompt: 'A dragon over the sea', model: 'seedance_2_0_mini', duration: 10, resolution: '768p', aspectRatio: '16:9' });
  assert.equal(mini.status, 404);
  assert.equal(inserted, previousJob); // A retired model cannot reserve new credits.
  assert.ok(require('../src/pricing.js').getCost('seedance_2_0_mini',10,'768p')>0); // Old queued jobs remain readable.

  // The same model from Video Studio: no cartoon style on the job, and it goes to vgenv too.
  const plain = await post({ prompt: 'A dragon over the sea', model: 'minimax_h3_cinematic', duration: 10, resolution: '768p', aspectRatio: '16:9' });
  assert.equal(plain.status, 201);
  const previousPlain=inserted;
  for(const model of ['cmmtools_origin_2_0','minimax_h3',require('../src/openpix_catalog').publicId('MiniMax-H3')]){
    const removed=await post({prompt:'A dragon',model,duration:4,resolution:'480p',aspectRatio:'16:9'});
    assert.equal(removed.status,404);
    assert.equal(inserted,previousPlain);
  }
  assert.equal(JSON.parse(inserted[13] || '{}').studio, undefined);

  // The long-video price is fetched before taking any customer credits.
  const { VgenvClient } = require('../src/provider/vgenv.js');
  const { priceRate, applyPriceRate, usdToCredits } = require('../src/billing.js');
  t.mock.method(VgenvClient.prototype, 'longVideoCapabilities', async () => ({ materialsEnabled:true }));
  const quotes = [];
  t.mock.method(VgenvClient.prototype, 'quoteLongVideo', async params => {
    quotes.push(params);
    return { price: 0.055, currency: 'USD' };
  });
  const longInput = { prompt:'A dragon above a valley',model:'minimax_h3_cinematic',duration:30,resolution:'480p',aspectRatio:'16:9',cartoonStyle:'clay' };
  const priceResponse = await fetch(origin+'/api/model-cost',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...longInput,mediaType:'video'})});
  assert.equal(priceResponse.status,200);
  const {cost} = await priceResponse.json();
  assert.equal(cost,applyPriceRate(Math.ceil(usdToCredits(0.055)),priceRate(user)));
  const old = inserted;
  assert.equal((await post({...longInput,maxCustomerCredits:cost-1})).status,409);
  assert.equal(inserted,old);
  assert.equal((await post({...longInput,maxCustomerCredits:cost})).status,201);
  assert.equal(inserted[6],30);
  assert.equal(inserted[10],cost);
  assert.equal(inserted[11],0.055);
  assert.equal(inserted[12],'usd');
  assert.deepEqual(JSON.parse(inserted[13]),{studio:'cartoon',cartoonStyle:'clay',longVideoCredits:Math.ceil(usdToCredits(0.055)),clientDevice:'desktop',vgenvImageTransport:'inline-v1'});
  assert.ok(quotes.every(q=>q.model==='cinematic'&&q.tier==='fast'&&q.duration===30&&q.resolution==='480p'));
  const latest=inserted;
  assert.equal((await post({...longInput,duration:31})).status,400);
  assert.equal(inserted,latest);
});

test('MiniMax H3 is rendered at the resolution the customer paid for', async () => {
  const worker = new GenerationWorker();
  const sent = [];
  worker.vgenv = { generateVideo: async params => { sent.push(params.resolution); return { id: 'vg1', price: 0.015 }; } };
  const db = { execute: async () => [{ affectedRows: 1 }] };
  const job = { id: 'h1', model: 'minimax_h3', duration: 10, aspect_ratio: '9:16', prompt: 'A fox', mode: 'text-to-video' };
  await worker.submitVgenv(db, { ...job, resolution: '480p' }, 0);
  await worker.submitVgenv(db, { ...job, resolution: '768p' }, 0);
  await worker.submitVgenv(db, { ...job, resolution: null }, 0);
  assert.deepEqual(sent, ['480p', '768p', '768p']);
});

test('MiniMax H3 is priced at its vgenv cost', () => {
  const { getCost } = require('../src/pricing.js');
  // $0.003/s x 10 s x Rs 280 = Rs 8.40 x 24 credits per rupee = 201.6, rounded up
  assert.equal(getCost('minimax_h3', 10, '768p'), 202);
  assert.equal(getCost('minimax_h3', 10, '480p'), 101);
});

test('finished vgenv videos are copied into CMM Tools storage once', async () => {
  const w = new GenerationWorker();
  const sql = [];
  const conn = { beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {},
    execute: async (text, args) => { sql.push([text, args]); if (text.startsWith('SELECT output_url')) return [[{ output_url: 'https://oss.example/v.mp4' }]]; return [{ affectedRows: 1 }]; } };
  const db = { query: async () => [[{ id: 'h1', user_id: 1, output_url: 'https://oss.example/v.mp4' }, { id: 'h2', user_id: 1, output_url: 'https://oss.example/w.mp4' }]], getConnection: async () => conn };
  const video = Buffer.alloc(1536 * 1024, 7);
  let calls = 0;
  const fetchImpl = async url => { calls++; if (url.endsWith('w.mp4')) return new Response('nope', { status: 403 }); return new Response(video, { status: 200 }); };
  await w.copyVgenvVideos(db, { fetchImpl });
  assert.equal(calls, 2);
  assert.ok(sql.some(([t, a]) => t.startsWith('INSERT INTO generation_video_outputs') && a[0] === 'h1' && a[2] === video.length));
  assert.equal(sql.filter(([t]) => t.startsWith('INSERT INTO generation_video_chunks')).length, 2);
  assert.ok(sql.some(([t, a]) => t.includes("output_url=?") && a[0] === 'db:video' && a[1] === 'h1'));
  // The failed one waits 10 minutes before the next try.
  await w.copyVgenvVideos(db, { fetchImpl });
  assert.equal(calls, 3);
});

test('MiniMax H3 jobs left half-sent by a restart are queued again', async () => {
  const w = new GenerationWorker();
  const sql = [];
  const db = { query: async () => [[{ id: 'a', user_id: 1, provider: 'vgenv' }]],
    execute: async (text, args) => { sql.push([text, args]); return [{ affectedRows: 1 }]; } };
  await w.recoverStaleSubmissions(db).catch(() => {});
  assert.ok(sql.some(([t, a]) => t.startsWith("UPDATE generations SET status='queued'") && a[0] === 'a'));
});
