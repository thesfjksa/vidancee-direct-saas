'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {expireBatch}=require('../src/generation_retention');

const old='2026-12-31 11:59:59',boundary='2026-12-31 12:00:00',fresh='2027-01-02 11:59:59';
function fixture(t){
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec('CREATE TABLE generations(id TEXT PRIMARY KEY,user_id INTEGER,media_type TEXT,status TEXT,completed_at TEXT,updated_at TEXT,refunded_at TEXT)');
  const add=(id,user=1,media='video',status='completed',finish=old,update=fresh,refund=null)=>
    sql.prepare('INSERT INTO generations VALUES (?,?,?,?,?,?,?)').run(id,user,media,status,finish,update,refund);
  // Freeze the database clock at Jan 2, noon UTC. Only translate MySQL syntax.
  const db={execute:async(query,args)=>{
    if(query.startsWith('SELECT id FROM'))assert.match(query,/FOR UPDATE$/);
    const q=query.replaceAll('DATE_SUB(UTC_TIMESTAMP(),INTERVAL 48 HOUR)',"datetime('2027-01-02 12:00:00','-48 hours')").replace(' FOR UPDATE','');
    return [sql.prepare(q).all(...args)];
  }};
  const removed=[];
  const remove=Object.fromEntries(['video','image','audio'].map(media=>[media,async(user,id,{verify})=>{
    await verify(db,id);
    assert.equal(sql.prepare('DELETE FROM generations WHERE id=? AND user_id=? AND media_type=?').run(id,user,media).changes,1);
    removed.push(id);
  }]));
  return {db,sql,add,remove,removed};
}
test('all accounts and media expire strictly after 48h, including settled failures',async t=>{
  const {db,add,remove,removed}=fixture(t);
  add('a');add('b',2,'image');add('c',3,'audio');add('d',2,'image','failed');
  add('e',1,'video','submit_error',null,old,old);
  add('f',1,'video','completed',null,old);
  add('exact',1,'video','completed',boundary);
  add('recent',2,'image','completed',fresh);
  add('legacy',1,'video','completed',null,fresh);
  add('refund',1,'audio','failed',old,old,fresh);
  for(const state of ['queued','submitting','submitted','processing','submission_review','submit_error','unknown'])
    add(state,1,'video',state,old,old);
  assert.deepEqual(await expireBatch(db,'',remove),{deleted:6,errors:0,skipped:0,next:''});
  assert.deepEqual(removed,['a','b','c','d','e','f']);
  assert.equal((await expireBatch(db,'',remove)).deleted,0);
});
test('recheck under lock protects changed finish time, status, ownership and media type',async t=>{
  const {db,sql,add,remove,removed}=fixture(t);
  const changes={a:"status='processing'",b:"completed_at='"+fresh+"'",c:'user_id=99',d:"media_type='image'"};
  for(const key of Object.keys(changes))add(key);
  const original=remove.video;
  remove.video=async(user,id,options)=>{
    sql.exec("UPDATE generations SET "+changes[id]+" WHERE id='"+id+"'");
    return original(user,id,options);
  };
  assert.equal((await expireBatch(db,'',remove)).skipped,4);
  assert.deepEqual(removed,[]);
});
test('bounded batches advance past errors and retry next sweep',async t=>{
  const {db,add,remove}=fixture(t);
  for(let i=0;i<30;i++)add(String(100+i));
  const first=await expireBatch(db,'',{video:async()=>{throw Error('storage');}});
  assert.equal(first.errors,25);
  assert.equal((await expireBatch(db,first.next,remove)).deleted,5);
  assert.equal((await expireBatch(db,'',remove)).deleted,25);
});
