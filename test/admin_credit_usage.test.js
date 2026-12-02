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
