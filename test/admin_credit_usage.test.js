const test=require('node:test');
const assert=require('node:assert/strict');
const {creditUsageRange,creditUsage}=require('../src/admin_credit_usage');
const now=Date.parse('2026-12-01T19:05:00Z');
test('Pakistan date rollover, inclusive week and month',()=>{
  assert.deepEqual(creditUsageRange('today',null,now),{start:'2026-12-02',end:'2026-12-02',today:'2026-12-02',fromUtc:'2026-12-01 19:00:00',toUtc:'2026-12-02 19:00:00'});
  assert.equal(creditUsageRange('week',null,now).start,'2026-11-26');
  assert.equal(creditUsageRange('month',null,now).start,'2026-12-01');
  assert.equal(creditUsageRange('date','2024-02-29',now).toUtc,'2024-02-29 19:00:00');
  for(const date of ['2026-02-30','2026-12-03','bad',''])assert.throws(()=>creditUsageRange('date',date,now),RangeError);
  assert.throws(()=>creditUsageRange('bad',null,now),RangeError);
});
test('ledger daily totals, decimal precision, refunds, empty days and date bounds',async()=>{
  const range=creditUsageRange('week',null,now);
  const db={execute:async(sql,params)=>{
    if(/JOIN users u/.test(sql)||/AS usage_rows/.test(sql))return [[]];
    assert.match(sql,/created_at>=\? AND created_at<\?/);
    assert.match(sql,/type IN \('generation_debit','generation_refund'\)/);
    assert.deepEqual(params,[range.fromUtc,range.toUtc]);
    return [[{day:'2026-11-26',deducted:'12.3456',refunded:'2.1000'},{day:'2026-12-02',deducted:'0',refunded:'3.0000'}]];
  }};
  const result=await creditUsage(db,range);
  assert.equal(result.days.length,7);
  assert.deepEqual(result.days[0],{date:'2026-11-26',deducted:12.3456,refunded:2.1,net:10.2456});
  assert.deepEqual(result.days[1],{date:'2026-11-27',deducted:0,refunded:0,net:0});
  assert.equal(result.days[6].net,-3);
  assert.deepEqual(result.totals,{deducted:12.3456,refunded:5.1,net:7.2456});
});

test('top users, provider-qualified models, all generation counts and unattributed credits',async()=>{
  const range=creditUsageRange('today',null,now);
  const bounds=[range.fromUtc,range.toUtc];
  const db={execute:async(sql,params)=>{
    if(/JOIN users u/.test(sql)){
      assert.deepEqual(params,bounds);assert.match(sql,/\) AS spending\s+WHERE spending\.deducted-spending\.refunded>0/);assert.match(sql,/ORDER BY spending\.deducted-spending\.refunded DESC,spending\.userId ASC LIMIT 3/);assert.doesNotMatch(sql,/HAVING deducted/);
      return [[{userId:7,email:'test@example.com',deducted:'12.5',refunded:'2.2'}]];
    }
    if(/AS usage_rows/.test(sql)){
      assert.deepEqual(params,[...bounds,...bounds]);assert.match(sql,/LEFT JOIN generations/);assert.match(sql,/UNION ALL/);
      return [[
        {provider:'a',model:'shared',mediaType:'video',generations:'5',completed:'3',deducted:'10.1000',refunded:'2.2'},
        {provider:'b',model:'shared',mediaType:'video',generations:'4',completed:'4',deducted:'2.4',refunded:'0'},
        {provider:'a',model:'free',mediaType:'image',generations:'2',completed:'2',deducted:'0',refunded:'0'},
        {provider:null,model:null,mediaType:null,generations:'0',completed:'0',deducted:'0',refunded:'1'}
      ]];
    }
    return [[{day:range.start,deducted:'12.5',refunded:'3.2'}]];
  }};
  const result=await creditUsage(db,range);
  assert.deepEqual(result.topUsers,[{userId:'7',email:'test@example.com',deducted:12.5,refunded:2.2,net:10.3}]);
  assert.equal(result.models.length,4);
  assert.equal(result.models.filter(r=>r.model==='shared').length,2);
  assert.deepEqual(result.providers[0],{provider:'a',generations:7,completed:5,deducted:10.1,refunded:2.2,net:7.9});
  assert.equal(result.providers[2].provider,null);
  assert.equal(result.providers[2].net,-1);
  assert.equal(Math.round(result.providers.reduce((n,r)=>n+r.net,0)*10000),Math.round(result.totals.net*10000));
});

test('ledger totals remain available if a breakdown query fails',async()=>{
  const range=creditUsageRange('today',null,now);
  const db={execute:async sql=>{
    if(/JOIN users u/.test(sql))throw new Error('SQL regression test');
    return [[{day:range.start,deducted:'25.5',refunded:'3.25'}]];
  }};
  const result=await creditUsage(db,range);
  assert.deepEqual(result.totals,{deducted:25.5,refunded:3.25,net:22.25});
  assert.equal(result.breakdownError,true);
  assert.deepEqual(result.models,[]);
});

test('credit usage executes against MySQL with grouped rankings and refunds',{skip:!process.env.CREDIT_USAGE_MYSQL_TEST},async()=>{
  const mysql=require('mysql2/promise');
  const db=await mysql.createConnection(process.env.CREDIT_USAGE_MYSQL_TEST);
  const schema='credit_usage_regression_'+process.pid+'_'+Date.now();
  let created=false;
  try{
    await db.query('CREATE DATABASE '+schema);created=true;
    await db.query('USE '+schema);
    await db.query('CREATE TABLE users (id BIGINT PRIMARY KEY,email VARCHAR(190))');
    await db.query('CREATE TABLE generations (id CHAR(36) PRIMARY KEY,user_id BIGINT NOT NULL,provider VARCHAR(40),model VARCHAR(80),media_type VARCHAR(20),status VARCHAR(30),created_at DATETIME)');
    await db.query('CREATE TABLE credit_transactions (user_id BIGINT,generation_id CHAR(36),amount DECIMAL(12,4),type VARCHAR(40),created_at DATETIME)');
    await db.query("INSERT INTO users VALUES (1,'a@example.com'),(2,'b@example.com'),(3,'c@example.com'),(4,'d@example.com'),(5,'e@example.com')");
    await db.query("INSERT INTO generations VALUES ('a',1,'openpix','shared','video','completed','2026-12-02 01:00:00'),('b',2,'other','shared','video','failed','2026-12-02 02:00:00'),('c',1,'openpix','free','image','completed','2026-12-02 03:00:00')");
    await db.query("INSERT INTO credit_transactions VALUES (1,'a',-20,'generation_debit','2026-12-02 01:00:00'),(1,'a',5,'generation_refund','2026-12-02 02:00:00'),(2,'b',-8,'generation_debit','2026-12-02 02:00:00'),(2,'b',8,'generation_refund','2026-12-02 03:00:00'),(3,NULL,-10,'generation_debit','2026-12-02 03:00:00'),(4,NULL,-5,'generation_debit','2026-12-02 04:00:00'),(5,NULL,-2,'generation_debit','2026-12-02 04:00:00'),(1,NULL,999,'topup','2026-12-02 05:00:00'),(1,NULL,-100,'generation_debit','2026-12-02 19:00:00')");
    const {ensureCreditAttribution,detachGenerationCredits}=require('../src/credit_attribution');
    await ensureCreditAttribution(db);
    await ensureCreditAttribution(db);
    const result=await creditUsage(db,creditUsageRange('today',null,now));
    assert.equal(result.breakdownError,undefined);
    assert.deepEqual(result.topUsers.map(r=>[r.userId,r.net]),[['1',15],['3',10],['4',5]]);
    assert.deepEqual(result.totals,{deducted:45,refunded:13,net:32});
    assert.equal(result.models.filter(r=>r.model==='shared').length,2);
    assert.equal(result.providers.find(r=>r.provider==='openpix').generations,2);
    assert.equal(result.providers.find(r=>r.provider===null).net,17);
    assert.equal(result.providers.reduce((n,r)=>n+r.net,0),result.totals.net);
    // A provider failover must survive the normal delete path.
    await db.query("UPDATE generations SET provider='final-provider',model='final-model' WHERE id='a'");
    await db.beginTransaction();
    await detachGenerationCredits(db,'a',1);
    await db.query("DELETE FROM generations WHERE id='a'");
    await db.commit();
    const after=await creditUsage(db,creditUsageRange('today',null,now));
    assert.equal(after.breakdownError,undefined);
    assert.deepEqual(after.totals,result.totals);
    assert.deepEqual(after.models.find(r=>r.model==='final-model'),{provider:'final-provider',model:'final-model',mediaType:'video',generations:0,completed:0,deducted:20,refunded:5,net:15});
    assert.equal(after.providers.find(r=>r.provider===null).net,17);
    // A new ledger entry can retain its attribution even without a live job.
    await db.query("INSERT INTO credit_transactions (user_id,generation_id,amount,type,created_at,generation_provider,generation_model,generation_media_type) VALUES (1,NULL,-4,'generation_debit','2026-12-02 06:00:00','new-provider','new-model','audio')");
    const latest=await creditUsage(db,creditUsageRange('today',null,now));
    assert.equal(latest.providers.find(r=>r.provider==='new-provider').net,4);
  }finally{try{if(created)await db.query('DROP DATABASE '+schema);}finally{await db.end();}}
});
