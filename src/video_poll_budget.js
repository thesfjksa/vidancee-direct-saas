'use strict';
// Each poll may hold an advisory-lock connection, a write transaction and a
// short-lived settings/read connection. Reserve space for other worker work.
// A FIFO budget per pool prevents different provider queues from collectively
// taking every connection before any of their jobs can finish.
const budgets=new WeakMap();
function videoPollLimit(db){
  const n=Number(db?.pool?.config?.connectionLimit??process.env.DB_POOL_SIZE??10);
  const size=Number.isSafeInteger(n)&&n>0?n:10;
  return Math.max(1,Math.floor((size-2)/3));
}
function runVideoPoll(db,work){
  let state=budgets.get(db);
  if(!state){state={active:0,waiting:[]};budgets.set(db,state);}
  return new Promise((resolve,reject)=>{
    state.waiting.push({work,resolve,reject});
    function pump(){
      while(state.active<videoPollLimit(db)&&state.waiting.length){
        const next=state.waiting.shift();state.active++;
        Promise.resolve().then(next.work).then(next.resolve,next.reject).finally(()=>{state.active--;pump();});
      }
    }
    pump();
  });
}
module.exports={runVideoPoll,videoPollLimit};
