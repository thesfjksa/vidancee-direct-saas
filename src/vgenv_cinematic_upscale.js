'use strict';

const { CNY_PER_USD } = require('./billing.js');
const { mp4Dimensions, SHORT_SIDE } = require('./enhance.js');
const { checkOutputUrl } = require('./provider/vercel.js');
const { saveVideoOutput } = require('./video_outputs.js');
const { logActivity } = require('./activity_log.js');
const { SOURCE, TARGET } = require('./vgenv_cinematic.js');

const UPSCALE_TIMEOUT_MS = 3 * 60 * 60 * 1000;

function log(job, event, message, details, level = 'info') {
  logActivity({ level, category: 'provider', provider: 'vgenv', generationId: job.id, userId: job.user_id, event, message, details });
}

async function beginCinematicUpscale(db, job, settings, operation, video, costUnit, fal) {
  const url = checkOutputUrl(video.outputUrl);
  const stage = { startedAt: Date.now(), sourceUrl: url };
  const [claimed] = await db.execute(
    "UPDATE generations SET status='processing',provider_cost=COALESCE(?,provider_cost),provider_cost_unit=?,provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status IN ('submitted','processing') AND refunded_at IS NULL",
    [video.price, costUnit, JSON.stringify({ ...operation, cinematicUpscale: stage }), job.id],
  );
  if (!claimed.affectedRows) return;
  if (!fal) return finishAtSource(db, job, settings, stage);

  // Persist the submission attempt before calling fal. If its receipt cannot
  // be saved, use the existing 768p render and never submit a duplicate.
  let receipt;
  try {
    receipt = await fal.submit(settings.upscale.path, { ...settings.upscale.input, video_url: url });
  } catch (error) {
    log(job, 'cinematic_upscale.submit_failed', 'Could not start 1080p upscaling', { providerStatus: error.providerStatus }, 'warn');
    return finishAtSource(db, job, settings, stage);
  }
  await db.execute(
    "UPDATE generations SET provider_operation=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='processing' AND refunded_at IS NULL",
    [JSON.stringify({ ...operation, cinematicUpscale: { ...stage, receipt } }), job.id],
  );
  log(job, 'cinematic_upscale.accepted', '1080p upscaling accepted', { requestId: receipt.requestId });
}

async function pollCinematicUpscale(db, job, settings, stage, fal) {
  if (!stage.receipt || Date.now() - stage.startedAt > UPSCALE_TIMEOUT_MS) return finishAtSource(db, job, settings, stage);
  // A temporary settings change can be reverted. Keep the known receipt and
  // let it resume when the key returns, with the same overall timeout.
  if (!fal) return;

  const result = await fal.check(stage.receipt);
  if (result.state === 'pending') return;
  if (result.state === 'failed') return finishAtSource(db, job, settings, stage);

  const output = await fal.download(result.url);
  const size = mp4Dimensions(output.data);
  if (!size || Math.min(size.width, size.height) < SHORT_SIDE[TARGET]) return finishAtSource(db, job, settings, stage);
  const upscaleCost = settings.upscale.usd * (job.provider_cost_unit === 'cny' ? CNY_PER_USD : 1);
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[current]] = await conn.execute('SELECT status,refunded_at FROM generations WHERE id=? FOR UPDATE', [job.id]);
    if (current?.status !== 'processing' || current.refunded_at) { await conn.rollback(); return; }
    const outputUrl = await saveVideoOutput(conn, job.id, output);
    await conn.execute(
      "UPDATE generations SET status='completed',output_url=?,provider_cost=COALESCE(provider_cost,0)+?,completed_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP(),error_message=NULL WHERE id=?",
      [outputUrl, upscaleCost, job.id],
    );
    await conn.commit();
    log(job, 'cinematic_upscale.completed', '1080p video saved', size);
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}

async function finishAtSource(db, job, settings, stage) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[current]] = await conn.execute('SELECT user_id,status,refunded_at,credits_cost FROM generations WHERE id=? FOR UPDATE', [job.id]);
    if (current?.status !== 'processing' || current.refunded_at) { await conn.rollback(); return; }
    const refund = Math.max(0, Math.min(Number(settings.refundableCredits) || 0, Number(current.credits_cost)));
    const message = '1080p upscaling could not finish. Your video is available in 768p.' +
      (refund > 0 ? ' ' + refund + ' credits were refunded.' : '');
    await conn.execute(
      "UPDATE generations SET status='completed',resolution=?,output_url=?,credits_cost=credits_cost-?,error_message=?,completed_at=UTC_TIMESTAMP(),updated_at=UTC_TIMESTAMP() WHERE id=?",
      [SOURCE, stage.sourceUrl, refund, message, job.id],
    );
    if (refund > 0) {
      await conn.execute('UPDATE users SET credits=credits+? WHERE id=?', [refund, current.user_id]);
      await conn.execute("INSERT INTO credit_transactions (user_id,generation_id,amount,type,note) VALUES (?,?,?,'generation_refund',?)",
        [current.user_id, job.id, refund, '1080p upscaling refund']);
    }
    await conn.commit();
    log(job, 'cinematic_upscale.fallback', 'Delivered the 768p render', { refundedCredits: refund }, 'warn');
  } catch (error) { await conn.rollback(); throw error; }
  finally { conn.release(); }
}

module.exports = { beginCinematicUpscale, pollCinematicUpscale };
