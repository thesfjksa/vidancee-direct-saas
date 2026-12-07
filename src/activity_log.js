'use strict';

// Activity log: one row per action in the web app and the worker (requests,
// generations, provider calls and replies, refunds, Admin changes). Admin
// reads it in the Activity tab; a read-only support key can read it too.
// Writing never blocks or breaks the action being logged.
const crypto = require('node:crypto');
const os = require('node:os');
const { getPool, dbConfigured } = require('./db.js');

const SECRET_KEY = /(api[_-]?key|token|password|secret|authorization|cookie|signature|sig$)/i;
const MAX_DETAILS = 16 * 1024;
const KEEP_DAYS = 30;
let service = 'web';
let sink = null; // tests replace the writer
let lastWriteWarningAt = 0;
function reportWriteFailure(error) {
  const now = Date.now();
  if (now - lastWriteWarningAt < 60000) return;
  lastWriteWarningAt = now;
  const code = String(error?.code || 'WRITE_FAILED');
  console.warn('[activity] insert failed:', /^[A-Z0-9_]+$/.test(code) ? code : 'WRITE_FAILED');
}

function setActivityService(name) { service = String(name || 'web').slice(0, 20); }
function setActivitySink(fn) { sink = fn; }
function enabled() { return process.env.ACTIVITY_LOG !== 'off' || Boolean(sink); }

// Masks secrets, long base64 data and signed-link signatures before storing.
function redact(value, depth = 0) {
  if (value == null || depth > 6) return value;
  if (typeof value === 'string') {
    let s = value.replace(/([?&](sig|signature|token|key|[\w.-]*(signature|credential|security-token)[\w.-]*)=)[^&\s"]+/gi, '$1***');
    s = s.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer ***').replace(/\b(?:sk-|cmm_support_)[A-Za-z0-9_-]{12,}/g, '***');
    if (/^data:[^;]+;base64,/.test(s)) s = '[' + s.length + ' bytes of data]';
    else s = s.replace(/data:[^;\s"']+;base64,[A-Za-z0-9+/=]+/gi, '[image data removed]');
    if (/^[A-Za-z0-9+/=]{400,}$/.test(s)) s = '[' + s.length + ' bytes of data]';
    return s.length > 4000 ? s.slice(0, 4000) + '…' : s;
  }
  if (Buffer.isBuffer(value)) return '[' + value.length + ' bytes]';
  if (Array.isArray(value)) return value.slice(0, 50).map(v => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v ? '***' : redact(v, depth + 1);
    return out;
  }
  return value;
}

function serializeDetails(details) {
  if (details == null) return null;
  let text;
  try { text = JSON.stringify(redact(details)); } catch { text = JSON.stringify({ unserializable: true }); }
  return text.length > MAX_DETAILS ? JSON.stringify({ truncated: true, summary: text.slice(0, 4000) }) : text;
}

function errorDetails(error) {
  if (!error) return null;
  return { message: String(error.message || error).slice(0, 1000), statusCode: error.statusCode, providerStatus: error.providerStatus, providerMessage: error.providerMessage, providerRequestId: error.providerRequestId,
    detail: error.detail, code: error.code, recoveryStage: error.recoveryStage,
    requestMethod: error.requestMethod, failureType: error.failureType,
    networkCode: error.networkCode, attempts: error.attempts, timeoutMs: error.timeoutMs,
    cause: error.cause ? String(error.cause.code || '') + ' ' + String(error.cause.message || error.cause).slice(0, 300) : undefined, stack: String(error.stack || '').split('\n').slice(1, 4).join(' | ') };
}

// level: info | warn | error. category: auth, generation, provider, refund, admin, request, system...
function logActivity({ level = 'info', category, event, userId = null, generationId = null, provider = null, message = '', details = null } = {}) {
  if (!enabled()) return;
  const row = {
    service, level: ['info', 'warn', 'error'].includes(level) ? level : 'info',
    category: String(category || 'system').slice(0, 30), event: String(event || 'event').slice(0, 60),
    userId: userId == null || userId === '' ? null : Number(userId) || null,
    generationId: generationId ? String(generationId).slice(0, 36) : null,
    provider: provider ? String(provider).slice(0, 30) : null,
    message: redact(String(message || '')).slice(0, 500), details: serializeDetails(details),
  };
  try {
    if (sink) { sink(row); return; }
    if (!dbConfigured()) return;
    getPool().execute(
      `INSERT INTO activity_log (service,level,category,event,user_id,generation_id,provider,message,details,host)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [row.service, row.level, row.category, row.event, row.userId, row.generationId, row.provider, row.message, row.details, os.hostname().slice(0, 60)],
    ).catch(reportWriteFailure);
  } catch (error) { reportWriteFailure(error); }
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  return domain ? name.slice(0, 2) + '***@' + domain : email;
}

async function listActivity(db, { limit = 200, beforeId, sinceMinutes, level, category, provider, generationId, userId, q } = {}) {
  const where = [], args = [];
  if (beforeId) { where.push('a.id < ?'); args.push(Number(beforeId)); }
  if (sinceMinutes) { where.push('a.created_at >= UTC_TIMESTAMP() - INTERVAL ? MINUTE'); args.push(Math.min(60 * 24 * 30, Number(sinceMinutes))); }
  if (level) { where.push('a.level = ?'); args.push(String(level)); }
  if (category) { where.push('a.category = ?'); args.push(String(category)); }
  if (provider) { where.push('a.provider = ?'); args.push(String(provider)); }
  if (generationId) { where.push('a.generation_id = ?'); args.push(String(generationId)); }
  if (userId) { where.push('a.user_id = ?'); args.push(Number(userId)); }
  if (q) { where.push('(a.message LIKE ? OR a.event LIKE ? OR a.details LIKE ? OR a.provider LIKE ? OR a.generation_id LIKE ? OR u.email LIKE ?)'); const like = '%' + String(q).slice(0, 100) + '%'; args.push(like, like, like, like, like, like); }
  const n = Math.min(1000, Math.max(1, Number(limit) || 200));
  const [rows] = await db.query(
    `SELECT a.id,a.created_at,a.service,a.level,a.category,a.event,a.user_id,u.email,a.generation_id,a.provider,a.message,a.details
     FROM activity_log a LEFT JOIN users u ON u.id=a.user_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ${n}`, args);
  const entries = rows.map(r => ({ id: Number(r.id), at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at, service: r.service,
    level: r.level, category: r.category, event: r.event, userId: r.user_id == null ? null : Number(r.user_id), email: r.email || null,
    generationId: r.generation_id, provider: r.provider, message: r.message,
    details: (() => { try { return r.details ? JSON.parse(r.details) : null; } catch { return r.details; } })() }));
  // A generation can be refunded even if the best-effort Activity insert
  // failed. Show a read-only reconstruction, explicitly labelled as such.
  // Only augment the first page so normal numeric-ID pagination is unchanged.
  if (!beforeId && (!level || level === 'error') && (!category || category === 'provider')) {
    const filter = [
      "g.status IN ('failed','submit_error')",
      "COALESCE(g.completed_at,g.updated_at) >= UTC_TIMESTAMP() - INTERVAL 30 DAY",
      "NOT EXISTS (SELECT 1 FROM activity_log l WHERE l.generation_id=g.id AND l.level='error' AND l.event IN ('job.submit_failed','job.provider_failed','job.failed'))",
    ];
    const values = [];
    if (sinceMinutes) { filter.push('COALESCE(g.completed_at,g.updated_at) >= UTC_TIMESTAMP() - INTERVAL ? MINUTE'); values.push(Math.min(60*24*30, Number(sinceMinutes))); }
    if (provider) { filter.push('g.provider=?'); values.push(String(provider)); }
    if (generationId) { filter.push('g.id=?'); values.push(String(generationId)); }
    if (userId) { filter.push('g.user_id=?'); values.push(Number(userId)); }
    if (q) {
      filter.push("(g.id LIKE ? OR g.provider LIKE ? OR g.model LIKE ? OR g.error_message LIKE ? OR 'job.failure_record_recovered' LIKE ? OR u.email LIKE ? OR g.status LIKE ?)");
      const like='%'+String(q).slice(0,100)+'%'; values.push(like,like,like,like,like,like,like);
    }
    const [missing] = await db.query(`SELECT g.id,g.user_id,u.email,g.provider,g.model,g.status,g.duration,g.resolution,g.provider_job_id,g.error_message,g.refunded_at,g.provider_operation,COALESCE(g.completed_at,g.updated_at) AS failed_at
      FROM generations g LEFT JOIN users u ON u.id=g.user_id WHERE ${filter.join(' AND ')}
      ORDER BY failed_at DESC LIMIT ${Math.min(n,50)}`,values);
    for (const g of missing) {
      let diagnostic=null;
      try { diagnostic=JSON.parse(g.provider_operation||'{}')?.submissionFailure||null; } catch {}
      entries.push({id:'recovered:'+g.id,at:g.failed_at instanceof Date?g.failed_at.toISOString():g.failed_at,
        service:'generation-record',level:'error',category:'provider',event:'job.failure_record_recovered',
        userId:Number(g.user_id),email:g.email||null,generationId:g.id,provider:g.provider,
        message:redact(g.error_message||'Generation failed; original error was not recorded.'),
        details:{reconstructed:true,model:g.model,status:g.status,duration:g.duration,resolution:g.resolution,
          providerJobId:g.provider_job_id||null,refunded:Boolean(g.refunded_at),diagnostic:redact(diagnostic)}});
    }
    entries.sort((a,b)=>new Date(b.at)-new Date(a.at));
  }
  return entries;
}

async function pruneActivity(db) {
  await db.execute('DELETE FROM activity_log WHERE created_at < UTC_TIMESTAMP() - INTERVAL ? DAY LIMIT 50000', [KEEP_DAYS]).catch(() => {});
}

// Read-only support key: only its SHA-256 hash is stored.
const SUPPORT_KEY_SETTING = 'support_access_key_hash';
function newSupportKey() { return 'cmm_support_' + crypto.randomBytes(24).toString('base64url'); }
function hashSupportKey(key) { return crypto.createHash('sha256').update(String(key)).digest('hex'); }
function supportKeyMatches(supplied, storedHash) {
  if (!supplied || !storedHash) return false;
  const a = Buffer.from(hashSupportKey(supplied)), b = Buffer.from(String(storedHash));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { logActivity, errorDetails, redact, serializeDetails, listActivity, pruneActivity, maskEmail, setActivityService, setActivitySink,
  SUPPORT_KEY_SETTING, newSupportKey, hashSupportKey, supportKeyMatches, KEEP_DAYS };
