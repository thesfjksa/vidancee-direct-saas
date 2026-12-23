'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readNotice, writeNotice, activeNotice, SETTING, WINDOW_MS } = require('../src/backup_notice.js');

function fixture(){
  const data=new Map();
  const db={async execute(sql,args){
    assert.match(sql,/app_settings/);
    assert.equal(args[0],SETTING);
    if(sql.startsWith('SELECT'))return [data.has(SETTING)?[{setting_value:data.get(SETTING)}]:[]];
    assert.match(sql,/ON DUPLICATE KEY UPDATE/);
    data.set(args[0],args[1]);
    return [{affectedRows:1}];
  }};
  return {db,data};
}

test('legacy announcement persists only until its scheduled deadline unless overridden',async()=>{
  const {db}=fixture();
  const deadline=Date.parse('2026-12-24T03:11:00Z');
  assert.equal((await readNotice(db,deadline-1)).id,'cleanup-20261223');
  assert.equal(await readNotice(db,deadline),null);
  await writeNotice(db,false,deadline-1000);
  assert.equal(await readNotice(db,deadline-999),null,'explicit off overrides the initial announcement');
});

test('activation persists one global 12-hour deadline; resend gets a new identifier; disable persists',async()=>{
  const {db}=fixture();
  const start=Date.parse('2030-01-01T12:00:00Z');
  const first=await writeNotice(db,true,start);
  assert.equal(Date.parse(first.deadline),start+WINDOW_MS);
  assert.deepEqual(await readNotice(db,start+1),first);
  assert.equal(await readNotice(db,start+WINDOW_MS),null);
  const second=await writeNotice(db,true,start+1000);
  assert.notEqual(first.id,second.id);
  assert.equal(Date.parse(second.deadline),start+1000+WINDOW_MS);
  assert.deepEqual(await readNotice(db,start+2000),second);
  assert.equal(await writeNotice(db,false,start+3000),null);
  assert.equal(await readNotice(db,start+4000),null);
});

test('rejects invalid commands and does not publish malformed stored values',async()=>{
  const {db,data}=fixture();
  for(const value of [undefined,{},null,1,'true','false']){
    await assert.rejects(writeNotice(db,value),error=>error.statusCode===400);
  }
  assert.equal(data.size,0);
  for(const value of ['invalid','{}','null','{"id":"notice","deadline":"not-a-date"}']){
    data.set(SETTING,value);
    assert.equal(await readNotice(db),null);
  }
  assert.equal(activeNotice({id:'x',deadline:'y'}),null);
});

test('notice writes are inside the authenticated admin route; customer read piggybacks on authentication',()=>{
  const server=fs.readFileSync(path.join(__dirname,'../server.js'),'utf8');
  const adminBlock=server.slice(server.indexOf("if (routePath.startsWith('/admin/'))"));
  assert.ok(adminBlock.indexOf('if (!adminAuthorized(req))')>=0);
  assert.ok(adminBlock.indexOf('if (!adminAuthorized(req))')<adminBlock.indexOf("routePath==='/admin/generation-backup-notice'"));
  const dashboard=server.slice(server.indexOf("routePath==='/api/dashboard'"),server.indexOf("routePath==='/api/dashboard'")+2500);
  assert.match(dashboard,/await requireUser\(req\)[\s\S]*await backupNotice\.readNotice\(db\)/);
  assert.match(dashboard,/generationBackupNotice,/);
});
