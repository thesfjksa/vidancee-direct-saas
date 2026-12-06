const test = require('node:test');
const assert = require('node:assert/strict');
const usage = require('../src/provider_usage.js');

function fakeDb(statusJson) {
  const writes = [];
  return {
    writes,
    async query(sql, args) {
      if (sql.includes('FROM app_settings')) return [[statusJson == null ? undefined : { setting_value: statusJson }].filter(Boolean)];
      if (sql.includes('GROUP BY provider, provider_cost_unit')) return [[
        { provider: 'vercel', unit: 'usd-estimate', total: 0.42 }, { provider: 'vgenv', unit: 'usd', total: 1.5 }]];
      if (sql.includes('GROUP BY provider')) return [[
        { provider: 'vercel', jobs24h: 3, jobs30d: 10, completed30d: 8, failed30d: 2, active: 1, customerCredits30d: 2536 },
        { provider: 'vgenv', jobs24h: 0, jobs30d: 4, completed30d: 4, failed30d: 0, active: 0, customerCredits30d: 60 }]];
      throw new Error('Unexpected SQL ' + sql);
    },
    async execute(sql, args) { writes.push([sql, args]); return [{ affectedRows: 1 }]; },
  };
}

test('usage combines provider balances with 30-day consumption from job records', async () => {
  const db = fakeDb(JSON.stringify({ outOfCredits: { fal: Date.now() + 60000, vgenv: Date.now() - 1 } }));
  const fetchImpl = async url => {
    if (url.includes('ai-gateway') || url.includes('/v1/credits')) return Response.json({ balance: '95.50', total_used: '4.50' });
    if (url.endsWith('/dashboard/billing/subscription')) return Response.json({ hard_limit_usd: 50 });
    if (url.includes('/dashboard/billing/usage')) return Response.json({ total_usage: 1250 });
    if (url === 'https://argolink.io/v1/usage') return Response.json({ isValid: true, remaining: 12.34, unit: 'USD' });
    return new Response('nope', { status: 404 });
  };
  const settings = { falApiKey: 'f-key', argoLinkApiKey: 'a-key', vercelApiKey: 'v-key', smartAipiApiKey: 's-key', smartAipiBaseUrl: 'https://smart.example/v1' };
  const admin = { vercel: { active: true, configured: true }, vgenv: { active: true, configured: true } };
  const rows = await usage.providerUsage(db, settings, admin, { fetchImpl });
  const by = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.equal(rows.length, 15);
  assert.deepEqual(rows.map(r => r.key), ['argolink', 'higgsfield', 'sluice', 'longai', 'puream', 'huiqu', 'openpix', 'omnibiu', 'eveapis', 'vidancee', 'vercel', 'smartaipi', 'vgenv', 'fal', 'vibi']);
  assert.deepEqual([by.argolink.balance.remaining, by.argolink.balance.unit], [12.34, 'USD']);
  assert.match(by.vibi.balance.note, /does not report/);
  assert.equal(by.omnibiu.label,'OmniBiu');
  assert.equal(by.omnibiu.usage.jobs30d,0);
  assert.match(by.omnibiu.balance.note,/does not report/);
  assert.equal(by.eveapis.label,'EveAPIs');
  assert.equal(by.openpix.label, 'OpenPix');
  assert.equal(by.openpix.usage.jobs30d, 0);
  assert.match(by.openpix.balance.note, /does not report/);
  assert.equal(by.longai.label, 'LONG AI');
  assert.equal(by.longai.usage.jobs30d, 0);
  assert.equal(by.puream.usage.jobs30d, 0);
  assert.match(by.puream.balance.note,/does not report/);
  assert.deepEqual([by.vercel.balance.remaining, by.vercel.balance.used, by.vercel.balance.unit], [95.5, 4.5, 'USD']);
  assert.deepEqual([by.smartaipi.balance.remaining, by.smartaipi.balance.limit, by.smartaipi.balance.used], [37.5, 50, 12.5]);
  assert.ok(by.fal.balance.outOfCreditsUntil);
  assert.equal(by.vgenv.balance.outOfCreditsUntil, undefined);
  assert.match(by.vibi.balance.note, /does not report/);
  assert.equal(by.vercel.usage.completed30d, 8);
  assert.deepEqual(by.vercel.usage.sourceCost30d, [{ unit: 'usd-estimate', total: 0.42 }]);
  assert.equal(by.vgenv.usage.jobs30d, 4);
  assert.equal(by.vercel.active, true);
  assert.equal(by.smartaipi.active, false);
});

test('a provider without a billing route reports "not reported" instead of failing', async () => {
  const rows = await usage.providerUsage(fakeDb(null), { smartAipiApiKey: 's' }, {}, { fetchImpl: async () => new Response('x', { status: 404 }) });
  const smart = rows.find(r => r.key === 'smartaipi');
  assert.match(smart.balance.note, /does not report a balance/);
  assert.match(rows.find(r => r.key === 'vgenv').balance.note, /does not report/);
});

test('the worker merges status updates instead of overwriting them', async () => {
  const db = fakeDb(JSON.stringify({ vidancee: { credits: 5 } }));
  await usage.recordProviderStatus(db, { outOfCredits: { vidancee: 1 } });
  const saved = JSON.parse(db.writes[0][1][1]);
  assert.deepEqual(saved, { vidancee: { credits: 5 }, outOfCredits: { vidancee: 1 } });
  assert.equal(db.writes[0][1][0], usage.STATUS_KEY);
});
