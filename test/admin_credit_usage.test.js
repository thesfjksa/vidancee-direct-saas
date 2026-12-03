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
      assert.deepEqual(params,bounds);assert.match(sql,/ORDER BY deducted-refunded DESC,u.id ASC LIMIT 3/);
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
