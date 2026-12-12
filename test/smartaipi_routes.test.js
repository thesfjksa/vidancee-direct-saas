const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { SMART_IMAGE_MODELS, DEFAULT_SMART_CUSTOMER_CREDITS_PER_USD, SMART_IMAGE_PRICING_REVISION } = require('../src/smartaipi_images.js');
const model = SMART_IMAGE_MODELS[0].id;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');

test('retired SmartAIPI rejects new jobs and preserves private historical images', async t => {
  process.env.PORT = '0'; process.env.HOST = '127.0.0.1'; process.env.WORKER_ENABLED = 'false'; process.env.ADMIN_TOKEN = 'test-admin-only';
  const users = new Map([1, 2].map(id => [id, { id, email: 'test'+id+'@example.com', credits: 2000, status: 'active', plan_code: 'pro', role: 'user' }]));
  const values = new Map(); const jobs = new Map(); const outputs = new Map(); const access = new Map(); const transactions = []; const references = [];
  async function execute(sql, args = []) {
    if (sql.startsWith('CREATE')) return [[], []];
    if (sql.startsWith('INSERT IGNORE INTO app_settings')) return [{affectedRows:0}];
    if (sql.includes('INSERT INTO app_settings')) { values.set(args[0], { setting_key: args[0], setting_value: args[1], is_secret: args[2] }); return [{ affectedRows: 1 }]; }
    if (sql.includes('DELETE FROM app_settings')) { values.delete(args[0]); return [{ affectedRows: 1 }]; }
    if (sql.includes('SELECT setting_key')) return [[...values.values()]];
    if (sql.startsWith('SELECT provider,enabled')) return [[...(access.get(args[0]) || [])]];
    if (sql.includes('INSERT INTO user_provider_access')) { access.set(args[0], [{ provider: args[1], enabled: args[2] }]); return [{ affectedRows: 1 }]; }
    if (sql.includes('FROM users WHERE id=')) return [[users.get(Number(args[0]))].filter(Boolean)];
    if (sql.includes('COUNT(*)')) return [[{ total: 0 }]];
    if (sql.includes('INSERT INTO generations')) {
      const [id, user_id, provider, queue_priority, mode, model, aspect_ratio, prompt, credits_cost, provider_cost, provider_cost_unit, image_quality] = args;
      jobs.set(id, { id, user_id, provider, queue_priority, mode, model, aspect_ratio, prompt, credits_cost, provider_cost, provider_cost_unit, image_quality, status: 'queued', media_type: 'image' });
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('INSERT INTO credit_transactions')) { transactions.push(args); return [{ affectedRows: 1 }]; }
    if (sql.includes('INSERT INTO generation_images')) {
      const [generation_id, position_index, filename, mime_type, image_data] = args;
      references.push({ id: references.length + 1, generation_id, position_index, filename, mime_type, image_data });
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('FROM generation_images gi')) {
      const binary = sql.includes('gi.image_data') && !sql.includes('LENGTH(gi.image_data)');
      const owner = args[binary ? 2 : 1];
      const rows = references.filter(ref => ref.generation_id === args[0] && jobs.get(ref.generation_id)?.user_id === owner && (!binary || ref.id === args[1]));
      return [rows.map(ref => binary ? ref : { id: ref.id, position_index: ref.position_index, filename: ref.filename, mime_type: ref.mime_type })];
    }
    if (sql.startsWith('UPDATE users SET credits=credits-')) { users.get(args[1]).credits -= args[0]; return [{ affectedRows: 1 }]; }
    if (sql.includes('FROM generations WHERE id=')) {
      const row = jobs.get(args[0]); return [[row].filter(row => row && (args.length < 2 || row.user_id === args[1]))];
    }
    if (sql.includes('FROM generation_image_outputs')) return [[outputs.get(args[0])].filter(Boolean)];
    throw new Error('Unexpected test SQL: '+sql);
  }
  const db = { execute, query: execute, async getConnection() { return { execute, async beginTransaction() {}, async commit() {}, async rollback() {}, release() {} }; } };
  const dbModule = require('../src/db.js'); const originalDb = { ...dbModule };
  Object.assign(dbModule, { dbConfigured: () => true, getPool: () => db, initDb: async () => true, dbHealth: async () => ({ connected: true }) });
  const auth = require('../src/auth.js'); const originalAuth = { ...auth };
  const lookup = req => users.get(Number(req.headers['x-test-user'] || 1));
  auth.requireUser = async req => lookup(req); auth.userFromRequest = async req => lookup(req);
  const wakeModule = require('../src/worker_wakeup.js'), OriginalWakeup = wakeModule.WorkerWakeup;
  const originalWakeUrl = process.env.WORKER_WAKE_URL;
  process.env.WORKER_WAKE_URL = 'https://worker.example.com/live';
  let wakeCalls = 0, finishWake;
  wakeModule.WorkerWakeup = class extends OriginalWakeup {
    constructor(options) { super({ ...options, fetchImpl: async () => {
      wakeCalls++; return new Promise(resolve => { finishWake = resolve; });
    }}); }
  };
  const server = require('../server.js');
  t.after(async () => {
    finishWake?.(Response.json({ ok: true, service: 'mehroz-ai-worker', workerEnabled: true }));
    await new Promise(resolve => server.close(resolve)); Object.assign(dbModule, originalDb); Object.assign(auth, originalAuth);
    wakeModule.WorkerWakeup = OriginalWakeup;
    if(originalWakeUrl===undefined)delete process.env.WORKER_WAKE_URL;else process.env.WORKER_WAKE_URL=originalWakeUrl;
  });
  if (!server.listening) await once(server, 'listening');
  const origin = 'http://127.0.0.1:'+server.address().port;
  async function request(path, { admin = false, method = 'GET', body, user = 1 } = {}) {
    const response = await fetch(origin+path, { method, headers: { 'x-test-user': String(user), ...(admin ? { 'x-admin-token': 'test-admin-only' } : {}), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await request('/admin/smartaipi/check', { method: 'POST' })).status, 401);
  // A previously saved connection and explicit grant must not reactivate the source.
  values.set('smartaipi_api_key',{setting_key:'smartaipi_api_key',setting_value:'old-fixture-key',is_secret:0});
  values.set('smartaipi_enabled',{setting_key:'smartaipi_enabled',setting_value:'true',is_secret:0});
  access.set(1,[{provider:'smartaipi',enabled:2}]);
  const saved=await request('/admin/provider-settings',{admin:true,method:'POST',body:{smartAipiApiKey:'replacement-secret',smartAipiEnabled:true,allowProviderCharges:true}});
  assert.equal(saved.status,200);assert.equal(saved.data.settings.smartaipi,undefined);
  assert.equal(values.get('smartaipi_api_key').setting_value,'old-fixture-key');
  assert.doesNotMatch(JSON.stringify(saved),/old-fixture-key|replacement-secret/);
  assert.equal((await request('/admin/smartaipi/check',{admin:true,method:'POST'})).status,410);
  assert.equal((await request('/admin/users/1/providers',{admin:true,method:'POST',body:{providers:{smartaipi:true}}})).status,400);
  const config=await request('/api/config');
  assert.equal(config.data.imagePricing.some(m=>SMART_IMAGE_MODELS.some(spec=>spec.id===m.id)),false);
  const input={model,prompt:'A flower',aspectRatio:'3:2'};
  assert.ok([400,403,503].includes((await request('/api/image-generations',{method:'POST',body:input})).status));
  assert.ok([400,403,404,503].includes((await request('/api/model-cost',{method:'POST',body:{...input,mediaType:'image'}})).status));
  assert.equal(jobs.size,0);assert.equal(transactions.length,0);assert.equal(users.get(1).credits,2000);assert.equal(wakeCalls,0);
  // A previously completed image and its references remain accessible only to its owner.
  const id='6f9619ff-8b86-4011-b42d-00c04fc964ff';
  jobs.set(id,{id,user_id:1,provider:'smartaipi',media_type:'image',mode:'reference-to-image',model,prompt:'A flower',aspect_ratio:'3:2',image_quality:'high',status:'completed',output_url:'db:image',credits_cost:281.4});
  outputs.set(id,{mime_type:'image/png',image_data:png});
  references.push({id:1,generation_id:id,position_index:0,filename:'saved-reference.png',mime_type:'image/png',image_data:png});
  const detailPath='/api/image-generations/'+id;
  const detail=await request(detailPath);assert.equal(detail.status,200);
  const reference=detail.data.generation.reference_images[0];assert.equal(reference.filename,'saved-reference.png');
  assert.equal(reference.image_data,undefined);
  const ref=await fetch(origin+reference.url);assert.equal(ref.status,200);assert.deepEqual(Buffer.from(await ref.arrayBuffer()),png);
  assert.equal((await request(detailPath,{user:2})).status,404);
  assert.equal((await request(reference.url,{user:2})).status,404);
  const mediaPath=detailPath+'/media';const media=await fetch(origin+mediaPath);
  assert.equal(media.status,200);assert.equal(media.headers.get('content-type'),'image/png');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()),png);
  assert.equal((await request(mediaPath,{user:2})).status,404);
});
