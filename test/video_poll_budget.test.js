'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {runVideoPoll,videoPollLimit}=require('../src/video_poll_budget.js');
const {VercelQueue}=require('../src/vercel_queue.js');
const {Api888Queue}=require('../src/api888_queue.js');
const {OpenPixQueue}=require('../src/openpix_queue.js');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
test('different provider pollers share one FIFO connection budget and release it on failure',async()=>{
  const db={pool:{config:{connectionLimit:10}}};assert.equal(videoPollLimit(db),2);
  let active=0,peak=0;const releases=[],started=[];
  const jobs=Array.from({length:5},(_,i)=>runVideoPoll(db,async()=>{
    started.push(i);active++;peak=Math.max(peak,active);
    try{await new Promise((resolve,reject)=>releases.push(i===1?()=>reject(Error('temporary')):resolve));}
    finally{active--;}
  }));
  const all=Promise.allSettled(jobs);
  await turn();assert.deepEqual(started,[0,1]);releases[1]();await turn();assert.deepEqual(started,[0,1,2]);
  releases[0]();await turn();assert.deepEqual(started,[0,1,2,3]);releases[2]();await turn();
  assert.deepEqual(started,[0,1,2,3,4]);releases[3]();releases[4]();
  const result=await all;assert.equal(result[1].status,'rejected');assert.equal(peak,2);
});
test('actual provider queues share slots before acquiring job locks and recover after a failed poll',async()=>{
  const stamp=new Date(),rows=[{id:'a',submitted_at:stamp},{id:'b',submitted_at:stamp},{id:'c',submitted_at:stamp}];
  const db={pool:{config:{connectionLimit:10}},query:async()=>[rows],execute:async()=>[{}]};
  const a=new Api888Queue(),b=new OpenPixQueue(),started=[],finish=[];
  for(const q of [a,b]){
    q.log=()=>{};q.exclusive=async(_db,job,fn)=>fn(job);
    q.pollJob=async(_db,_client,job)=>{started.push(q.provider+job.id);await new Promise(resolve=>finish.push(resolve));};
  }
  await a.pollVideos(db,{});await b.pollVideos(db,{});await turn();
  assert.deepEqual(started,['api888a','api888b']);
  await a.pollVideos(db,{});assert.equal(a.pollTasks.size,3);
  for(let i=0;i<6;i++){finish[i]();await turn();}
  assert.equal(a.tasks.size,0);assert.equal(b.tasks.size,0);
  assert.deepEqual(started,['api888a','api888b','api888c','openpixa','openpixb','openpixc']);
});
test('successful shared pending status clears an obsolete warning',async()=>{
  const q=new VercelQueue(),writes=[];
  await q.markProcessing({execute:async(sql,params)=>writes.push({sql,params})},{id:'existing'});
  assert.match(writes[0].sql,/error_message=NULL/);
  assert.match(writes[0].sql,/refunded_at IS NULL/);
  assert.deepEqual(writes[0].params,['existing']);
});
test('888API restores an original task receipt without a new paid submission',async()=>{
  const q=new Api888Queue(),writes=[],reads=[];
  q.markProcessing=async()=>{};
  await q.pollJob({execute:async(sql,params)=>writes.push({sql,params})},{videoStatus:async id=>{reads.push(id);return {status:'pending'};}},{id:'existing',provider_job_id:'task_12345',provider_operation:null});
  assert.deepEqual(reads,['task_12345']);
  assert.deepEqual(JSON.parse(writes[0].params[0]),{requestId:'task_12345'});
});
