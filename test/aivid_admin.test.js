'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

test('Retired AIVID diagnostics require admin auth and never expose session credentials', async t => {
  process.env.PORT = '0'; process.env.HOST = '127.0.0.1'; process.env.WORKER_ENABLED = 'false';
  process.env.ADMIN_TOKEN = 'aivid-test-admin';
  process.env.AIVID_BROWSERLESS_CONNECT_URL = 'wss://production-sfo.browserless.io/session/test?token=do-not-expose';
  process.env.AIVID_ENABLED = 'false';
  const dbModule = require('../src/db.js'), original = { ...dbModule };
  const settings = new Map();
  const execute = async (sql, args = []) => {
    if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
    if (sql.includes('RELEASE_LOCK')) return [[{}]];
    if (sql.startsWith('SELECT setting_key')) return [[...settings.values()]];
    if (sql.startsWith('INSERT INTO app_settings')) {
      settings.set(args[0], { setting_key: args[0], setting_value: args[1], is_secret: args[2] });
      return [{ affectedRows: 1 }];
    }
    return /^\s*SELECT/i.test(sql) ? [[]] : [{ affectedRows: 0 }];
  };
  const db = { query: execute, execute, getConnection: async () => ({ query: execute, release() {} }) };
  Object.assign(dbModule, { dbConfigured: () => true, getPool: () => db,
    initDb: async () => true, dbHealth: async () => ({ connected: true }) });
  const server = require('../server.js');
  t.after(async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    Object.assign(dbModule, original); delete process.env.AIVID_BROWSERLESS_CONNECT_URL;
  });
  if (!server.listening) await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await fetch(origin + '/admin/aivid/status')).status, 401);
  for (const route of ['/admin/aivid/generations/12345678-1234-1234-1234-123456789012/cancel','/admin/aivid/generations/12345678-1234-1234-1234-123456789012/delete','/admin/aivid/check-references','/admin/aivid/check', '/admin/aivid/settings', '/admin/aivid/rdp/pairing', '/admin/aivid/login', '/admin/aivid/login/12345678-1234-1234-1234-123456789012/finish', '/admin/aivid/login/12345678-1234-1234-1234-123456789012/cancel'])
    assert.equal((await fetch(origin + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const headers = { 'x-admin-token': 'aivid-test-admin', 'content-type': 'application/json' };
  const response = await fetch(origin + '/admin/aivid/status', { headers });
  assert.equal(response.status,410);
  assert.doesNotMatch(await response.text(),/do-not-expose/);
  const {AividBrowserlessClient}=require('../src/provider/aivid.js');
  const preflight=t.mock.method(AividBrowserlessClient.prototype,'preflight',async()=>{throw Error('retired provider must not be contacted');});
  for(const route of ['/admin/aivid/check','/admin/aivid/check-references','/admin/aivid/settings','/admin/aivid/rdp/pairing','/admin/aivid/login']){
    const result=await fetch(origin+route,{method:'POST',headers,body:JSON.stringify({apiKey:'private-browserless-test-key'})});
    assert.equal(result.status,410);assert.doesNotMatch(await result.text(),/private-browserless-test-key/);
  }
  assert.equal(preflight.mock.callCount(),0);
  assert.equal(settings.has('aivid_browserless_config'),false);
  for(const path of ['/aivid-interactive-studio','/rdp-studio','/api/windows-studio/config'])
    assert.equal((await fetch(origin+path)).status,410);
});
