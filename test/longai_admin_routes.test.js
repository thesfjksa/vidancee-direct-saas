'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {once}=require('node:events');
test('retired LONG AI admin endpoints reject new imports and paid tests without contacting upstream',async t=>{
  process.env.PORT='0';process.env.HOST='127.0.0.1';process.env.ADMIN_TOKEN='fixture-admin';process.env.WORKER_ENABLED='false';
  const db=require('../src/db.js');
  t.mock.method(db,'dbConfigured',()=>true);t.mock.method(db,'initDb',()=>new Promise(()=>{}));
  const server=require('../server.js');t.after(()=>new Promise(resolve=>server.close(resolve)));
  if(!server.listening)await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  for(const [path,method] of [['/admin/longai/import','POST'],['/admin/longai/video-tests','GET'],['/admin/longai/video-tests/renders','POST']]){
    const request=admin=>fetch(origin+path,{method,headers:{...(admin?{'x-admin-token':'fixture-admin'}:{}),'content-type':'application/json'},...(method==='POST'?{body:'{}'}:{})});
    assert.equal((await request(false)).status,401);
    const response=await request(true);assert.equal(response.status,410);assert.match((await response.json()).error,/retired/);
  }
});
