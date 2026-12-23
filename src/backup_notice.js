'use strict';
const { randomUUID } = require('node:crypto');

const SETTING = 'generation_backup_notice';
const WINDOW_MS = 12 * 60 * 60 * 1000;
// Preserve the currently published December notice until it expires or the
// owner first writes a new setting. An explicit null permanently overrides it.
const INITIAL = { id: 'cleanup-20261223', deadline: '2026-12-24T03:11:00.000Z' };

function activeNotice(value, now = Date.now()) {
  if (!value || typeof value.id !== 'string' || !value.id || typeof value.deadline !== 'string') return null;
  const end = Date.parse(value.deadline);
  return Number.isFinite(end) && end > now ? { id: value.id, deadline: new Date(end).toISOString() } : null;
}

async function readNotice(db, now = Date.now()) {
  const [[row]] = await db.execute('SELECT setting_value FROM app_settings WHERE setting_key=? AND is_secret=0', [SETTING]);
  if (!row) return activeNotice(INITIAL, now);
  let value;
  try { value = JSON.parse(row.setting_value); } catch { return null; }
  return activeNotice(value, now);
}

async function writeNotice(db, active, now = Date.now()) {
  if (typeof active !== 'boolean') throw Object.assign(new Error('active must be a boolean.'), { statusCode: 400 });
  const notice = active ? { id: randomUUID(), deadline: new Date(now + WINDOW_MS).toISOString() } : null;
  await db.execute(
    'INSERT INTO app_settings (setting_key, setting_value, is_secret) VALUES (?, ?, 0) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value), is_secret=0, updated_at=UTC_TIMESTAMP()',
    [SETTING, JSON.stringify(notice)],
  );
  return notice;
}

module.exports = { readNotice, writeNotice, activeNotice, SETTING, WINDOW_MS };
