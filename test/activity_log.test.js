const test = require('node:test');
const assert = require('node:assert/strict');
const log = require('../src/activity_log.js');

test('activity entries mask secrets, signed links and media data', () => {
  const rows = [];
  log.setActivitySink(row => rows.push(row));
  log.logActivity({ level: 'error', category: 'provider', event: 'argolink.status', userId: '7', generationId: 'g1', provider: 'argolink',
    message: 'failed https://cmmtools.site/provider-outputs/g1?sig=abcdef0123',
    details: { argoLinkApiKey: 'argo-secret', authorization: 'Bearer x', nested: { password: 'p', ok: 1 },
      image: 'data:image/png;base64,' + 'A'.repeat(500), body: { start_image: { url: 'https://cmmtools.site/provider-assets/g1/0?sig=deadbeef' } }, error: { code: 'generation_failed', retryable: true } } });
  log.setActivitySink(null);
  const [row] = rows;
  assert.deepEqual([row.level, row.category, row.event, row.userId, row.generationId, row.provider], ['error', 'provider', 'argolink.status', 7, 'g1', 'argolink']);
  assert.match(row.message, /sig=\*\*\*$/);
  const details = JSON.parse(row.details);
  assert.equal(details.argoLinkApiKey, '***');
  assert.equal(details.authorization, '***');
  assert.deepEqual(details.nested, { password: '***', ok: 1 });
  assert.match(details.image, /^\[\d+ bytes of data\]$/);
  assert.equal(details.body.start_image.url, 'https://cmmtools.site/provider-assets/g1/0?sig=***');
  assert.equal(log.redact('https://s.example/1.png?X-Amz-Credential=abc&X-Amz-Signature=def&w=1'), 'https://s.example/1.png?X-Amz-Credential=***&X-Amz-Signature=***&w=1');
  assert.deepEqual(details.error, { code: 'generation_failed', retryable: true });
  assert.equal(JSON.stringify(rows).includes('argo-secret'), false);
});

test('logging is off in tests unless a sink is set, and never throws', () => {
  assert.equal(process.env.ACTIVITY_LOG, 'off');
  assert.doesNotThrow(() => log.logActivity({ event: 'x', details: { self: (() => { const o = {}; o.o = o; return o; })() } }));
});

test('the support key is stored only as a hash and compared safely', () => {
  const key = log.newSupportKey();
  assert.match(key, /^cmm_support_[A-Za-z0-9_-]{32}$/);
  const hash = log.hashSupportKey(key);
  assert.notEqual(hash, key);
  assert.equal(log.supportKeyMatches(key, hash), true);
  assert.equal(log.supportKeyMatches(key + 'x', hash), false);
  assert.equal(log.supportKeyMatches('', hash), false);
  assert.equal(log.supportKeyMatches(key, ''), false);
  assert.equal(log.maskEmail('tonya@example.com'), 'to***@example.com');
});

test('missing provider failures are reconstructed from generation records', async () => {
  const calls=[];
  const db={query:async (sql,args)=>{
    calls.push({sql,args});
    if(calls.length===1)return [[]];
    return [[{id:'generation-1',user_id:7,provider:'vgenv',model:'minimax_h3_origin',status:'submit_error',duration:10,resolution:'480p',provider_job_id:null,error_message:'Generation could not be submitted. Credits were refunded.',refunded_at:'2026-12-08',failed_at:new Date('2026-12-08T00:00:00Z'),provider_operation:JSON.stringify({submissionFailure:{code:'UNSUPPORTED',recoveryStage:'video.quote'}})}]];
  }};
  const rows=await log.listActivity(db,{generationId:'generation-1',level:'error',provider:'vgenv'});
  assert.equal(rows.length,1);
  assert.equal(rows[0].event,'job.failure_record_recovered');
  assert.equal(rows[0].details.providerJobId,null);
  assert.equal(rows[0].details.diagnostic.code,'UNSUPPORTED');
  assert.deepEqual(calls[1].args,['vgenv','generation-1']);
  assert.match(calls[1].sql,/NOT EXISTS/);
});
test('recovered entries do not interfere with numeric cursor pagination', async () => {
  let calls=0;
  const db={query:async()=>{calls++;return [[]];}};
  assert.deepEqual(await log.listActivity(db,{beforeId:123}),[]);
  assert.equal(calls,1);
});
test('diagnostics redact bearer credentials and remain valid JSON when truncated', () => {
  assert.equal(log.redact('Authorization: Bearer abc123'), 'Authorization: Bearer ***');
  const large=Array.from({length:20},()=> 'x '.repeat(1500));
  assert.equal(JSON.parse(log.serializeDetails(large)).truncated,true);
});

test('Activity search includes customer email and generation status in recovered failures', async () => {
  const calls=[];
  const db={query:async(sql,args)=>{calls.push({sql,args});return [[]];}};
  await log.listActivity(db,{q:'customer@example.test'});
  assert.match(calls[0].sql,/u.email LIKE/);
  assert.match(calls[1].sql,/u.email LIKE/);
  assert.match(calls[1].sql,/g.status LIKE/);
  assert.equal(calls[0].args.length,6);
  assert.equal(calls[1].args.length,7);
});
