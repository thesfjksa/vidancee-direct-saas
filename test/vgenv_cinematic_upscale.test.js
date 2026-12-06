'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { CREDITS_PER_USD, cnyToCredits } = require('../src/billing.js');
const { getCost, publicPricing } = require('../src/pricing.js');
const { cinematicUpscaleAvailable, cinematicVideoView, quoteCinematicUpscale } = require('../src/vgenv_cinematic.js');
const { beginCinematicUpscale, pollCinematicUpscale } = require('../src/vgenv_cinematic_upscale.js');
const { GenerationWorker } = require('../src/worker_admin_settings.js');

const model = 'minimax_h3_cinematic';
const input = { model, resolution: '1080p', duration: 5, aspectRatio: '16:9' };
const renderUrl = 'https://vgenv.example.test/original.mp4';
const receipt = { requestId: 'fal-request', statusUrl: 'https://queue.fal.run/status', responseUrl: 'https://queue.fal.run/result' };

test('only Cinematic adds an upscaled choice and quotes both stages together', async () => {
  const catalog = publicPricing();
  const cinematic = catalog.find(row => row.id === model);
  const base = catalog.find(row => row.id === 'minimax_h3');
  const view = cinematicVideoView(cinematic, CREDITS_PER_USD);
  assert.deepEqual(view.resolutions.map(row => row.id), ['480p', '768p', '1080p']);
  assert.equal(view.resolutions[2].label, '1080p (upscaled)');
  assert.equal(view.resolutions[2].durations.at(-1).cost, null);
  assert.equal(cinematicVideoView(cinematic, 0), cinematic);
  assert.equal(cinematicVideoView(base, CREDITS_PER_USD), base);
  assert.equal(cinematicUpscaleAvailable({ fal: false }, { active: true, customerCreditsPerUsd: CREDITS_PER_USD }), false);

  const quote = await quoteCinematicUpscale(input, CREDITS_PER_USD);
  assert.equal(quote.cinematicUpscale.renderCredits, getCost(model, 5, '768p'));
  assert.equal(quote.cinematicUpscale.upscale.input.target_resolution, '1080p');
  assert.equal(quote.cost, view.resolutions[2].durations.find(d => d.seconds === 5).cost);
  const long = await quoteCinematicUpscale({ ...input, duration: 30 }, CREDITS_PER_USD, {
    longVideoCapabilities: async () => ({ materialsEnabled:true }),
    quoteLongVideo: async selection => {
      assert.deepEqual(selection, { model: 'cinematic', tier: 'fast', duration: 30, resolution: '768p', aspectRatio: '16:9', inputs: [] });
      return { price: 1, currency: 'CNY' };
    },
  });
  assert.equal(long.long.cost, cnyToCredits(1));
  assert.equal(long.cost, cnyToCredits(1) + Math.ceil(30 * 0.0072 * CREDITS_PER_USD));
});

test('worker revalidates the 768p render quote without including the upscale credits in the provider limit', async t => {
  const worker = new GenerationWorker();
  t.after(() => worker.stop());
  worker.cinematicFal = {};
  worker.vgenv = {
    longVideoCapabilities: async () => ({ materialsEnabled:true }),
    quoteLongVideo: async body => {
      assert.equal(body.resolution, '768p');
      return { price: 0.20, currency: 'USD' };
    },
    generateVideo: async () => assert.fail('A higher source price must block generation'),
  };
  const job = { id: 'local', model, resolution: '1080p', duration: 30, aspect_ratio:'16:9', mode: 'text-to-video',
    generation_options: JSON.stringify({ longVideoCredits: 1000, cinematicUpscale: { refundableCredits: 1200 } }) };
  await assert.rejects(worker.submitVgenv({}, job, 0), /price changed/);
  let sent;
  worker.vgenv.quoteLongVideo = async () => ({ price: 0.10, currency: 'USD' });
  worker.vgenv.generateVideo = async params => { sent = params; return { id: 'vg-task', price: 0.10, currency:'USD' }; };
  await worker.submitVgenv({ execute: async () => [{ affectedRows:1 }] }, job, 0);
  assert.equal(sent.resolution, '768p');
  assert.equal(sent.duration, 30);
  assert.equal(sent.model, 'cinematic');
});

function jobStore() {
  const row = { id:'local', user_id: 2, provider_cost_unit:'cny', status:'submitted', credits_cost:500 };
  const writes = [];
  const execute = async (sql, args = []) => {
    if (sql.startsWith('SELECT')) return [[row]];
    writes.push([sql, args]);
    if (sql.startsWith("UPDATE generations SET status='processing'")) {
      row.status = 'processing';
      row.stage = JSON.parse(args[2]).cinematicUpscale;
    } else if (sql.startsWith('UPDATE generations SET provider_operation=')) {
      row.stage = JSON.parse(args[0]).cinematicUpscale;
    } else if (sql.startsWith("UPDATE generations SET status='completed'")) row.status = 'completed';
    return [{ affectedRows:1 }];
  };
  const conn = { beginTransaction:async()=>{}, commit:async()=>{}, rollback:async()=>{}, release:()=>{}, execute };
  return { row, writes, db: { execute, getConnection: async () => conn } };
}
const sourceVideo = { outputUrl:renderUrl, price:0.15 };

test('saves one upstream receipt and publishes only the verified 1080p output', async t => {
  t.mock.method(require('../src/object_storage.js'), 'configuredStorage', async () => null);
  t.mock.method(require('../src/google_drive.js'), 'configuredDrive', async () => null);
  const { row, db, writes } = jobStore();
  const { cinematicUpscale: settings } = await quoteCinematicUpscale(input, CREDITS_PER_USD);
  const data = Buffer.alloc(100);
  data.write('tkhd', 4);
  data.writeUInt32BE(1920 * 65536,84);
  data.writeUInt32BE(1080 * 65536,88);
  let posts = 0;
  const fal = {
    submit: async (path, payload) => {
      posts++;
      assert.equal(row.stage.receipt, undefined);
      assert.equal(path, settings.upscale.path);
      assert.equal(payload.video_url, renderUrl);
      assert.equal(payload.target_resolution, '1080p');
      return receipt;
    },
    check: async op => {
      assert.deepEqual(op, receipt);
      return { state:'done', url:'https://fal.example.test/upscaled.mp4' };
    },
    download: async () => ({ mimeType:'video/mp4', data }),
  };
  await beginCinematicUpscale(db, row, settings, {longQuoteApprovedAt:123}, sourceVideo, 'cny', fal);
  assert.equal(row.status, 'processing');
  assert.doesNotMatch(writes[0][0], /output_url/);
  assert.deepEqual(row.stage.receipt, receipt);
  assert.equal(JSON.parse(writes[1][1][0]).longQuoteApprovedAt, 123);

  // A new process has only the persisted receipt.
  await pollCinematicUpscale(db, row, settings, JSON.parse(JSON.stringify(row.stage)), fal);
  assert.equal(posts, 1);
  assert.equal(row.status, 'completed');
  assert.ok(writes.some(([sql]) => sql.startsWith('INSERT INTO generation_video_outputs')));
  assert.deepEqual(writes.at(-1)[1], ['db:video', settings.upscale.usd * 7, row.id]);
});

test('an interrupted, failed or undersized upscale delivers the original and refunds the exact stored surcharge once', async () => {
  for (const state of ['no receipt', 'failed', 'undersized']) {
    const { row, db, writes } = jobStore();
    row.status = 'processing';
    const { cinematicUpscale } = await quoteCinematicUpscale(input, CREDITS_PER_USD);
    const settings = { ...cinematicUpscale, refundableCredits: 250.55 };
    const stage = { startedAt:Date.now(), sourceUrl:renderUrl, ...(state==='no receipt'?{}:{ receipt }) };
    const fal = {
      check: async () => {
        assert.notEqual(state, 'no receipt');
        return state==='failed'?{state:'failed'}:{state:'done',url:'https://fal.example.test/small.mp4'};
      },
      download: async () => ({ data:Buffer.alloc(100) }),
    };
    await pollCinematicUpscale(db, row, settings, stage, fal);
    await pollCinematicUpscale(db, row, settings, stage, fal);
    assert.equal(writes.length, 3);
    assert.deepEqual(writes[0][1].slice(0,3), ['768p',renderUrl,250.55]);
    assert.match(writes[0][1][3], /250.55 credits were refunded/);
    assert.deepEqual(writes[1][1], [250.55,2]);
    assert.deepEqual(writes[2][1], [2,row.id,250.55,'1080p upscaling refund']);
  }
});
