const { VercelQueue } = require('./vercel_queue.js');
const { Api888Queue } = require('./api888_queue.js');
const { FalImageQueue } = require('./fal_image_queue.js');
const { ArgoLinkQueue } = require('./argolink_queue.js');
const { HiggsfieldQueue } = require('./higgsfield_queue.js');
const { LongAiQueue } = require('./longai_queue.js');
const { PureamQueue } = require('./puream_queue.js');
const {OmniBiuQueue}=require('./omnibiu_queue');
const {EveApisQueue}=require('./eveapis_queue');
const {OpenPixQueue}=require('./openpix_queue');
const { HuiquQueue } = require('./huiqu_queue.js');
const { WxksaiQueue } = require('./wxksai_queue.js');
const { SluiceQueue } = require('./sluice_queue.js');
const { VidanceeQueue } = require('./vidancee_queue.js');
const { AividQueue } = require('./aivid_queue.js');
const { UpscaleQueue } = require('./upscale_queue.js');
const { getPool, dbConfigured } = require('./db.js');
const { VgenvClient, referenceImageDataUrl } = require('./provider/vgenv.js');
const { FalClient } = require('./provider/fal.js');
const { isH3Model, h3VgenvModel, h3VgenvTier, isLongH3Duration, H3_LONG_MAX_SECONDS, H3_SHORT_MAX_SECONDS } = require('./pricing.js');
const { quoteLongH3Video, validateLongVideoQuote, checkLongVideoCapabilities } = require('./vgenv_long_video.js');
const { isCinematicUpscale, cinematicUpscaleOptions } = require('./vgenv_cinematic.js');
const { beginCinematicUpscale, pollCinematicUpscale } = require('./vgenv_cinematic_upscale.js');
const { runVideoPoll } = require('./video_poll_budget.js');
const { TOOLS: VIDEO_TOOLS, validateSourceQuote } = require('./vgenv_video_tools.js');
const { SmartAipiClient } = require('./provider/smartaipi.js');
const { smartImageModel, smartImageSourcePrice } = require('./smartaipi_images.js');
const { VibiClient } = require('./provider/vibi.js');
const { providerAssetUrl } = require('./provider/assets.js');
const { providerPrompt, looksOutOfCredits } = require('./cartoon.js');
const { recordProviderStatus, readProviderStatus } = require('./provider_usage.js');
const { moveImageJobToArgo } = require('./image_failover.js');
const { logActivity, errorDetails } = require('./activity_log.js');
const { getProviderModelByPublicId } = require('./provider_models.js');
const { getProviderSettings } = require('./settings.js');
const {refundRetiredQueued,isRetiredProvider}=require('./retired_providers');
const { backendFailureMessage, submissionFailureMessage } = require('./provider_errors.js');
const { refundGeneration } = require('./generations.js');
const { sourceToCustomerCredits } = require('./billing.js');
const { saveVideoOutput } = require('./video_outputs.js');
const https = require('node:https');

// Plain HTTPS GET over IPv4 (follows up to 3 redirects), for hosts where
// fetch() cannot connect.
function downloadIPv4(url, { timeoutMs, maxBytes }, redirects = 0) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { family: 4, timeout: timeoutMs }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location && redirects < 3) {
        response.resume();
        return resolve(downloadIPv4(new URL(response.headers.location, url).href, { timeoutMs, maxBytes }, redirects + 1));
      }
      if (response.statusCode !== 200) { response.resume(); return reject(new Error('vgenv video download failed (HTTP ' + response.statusCode + ').')); }
      const chunks = []; let total = 0;
      response.on('data', chunk => { total += chunk.length; if (total > maxBytes) { request.destroy(new Error('vgenv video is too large to keep.')); return; } chunks.push(chunk); });
      response.on('end', () => resolve(Buffer.concat(chunks, total)));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('vgenv video download timed out.')));
    request.on('error', reject);
  });
}

// Customer message for a job the source accepted and then failed: its reason
// when it gives one, without links (vendor names are hidden before customers see it).
function failedMessage(reason) {
  const text = (typeof reason === 'string' ? reason : '').replace(/\bhttps?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().slice(0, 200).replace(/[.!]?$/, '.');
  return text.length > 1 ? 'Generation failed: ' + text + ' Credits were refunded.' : 'Generation failed during processing. Credits were refunded.';
}

function truthy(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value));
}

class GenerationWorker {
  constructor() {
    const credits = {
      isOut: key => Number(this.outOfCreditsUntil?.[key] || 0) > Date.now(),
      markOut: key => this.markOutOfCredits(key),
    };
    // Image Studio: AI Gateway and SmartAIPI first, ArgoLink when they run out of credits.
    this.imageFailover = { ...credits, move: async () => false };
    this.vercelQueue = new VercelQueue({ failover: this.imageFailover });
    this.api888Queue = new Api888Queue();
    this.falImageQueue = new FalImageQueue();
    // Video Studio: Seedance 2.5 renders on fal.ai while ArgoLink is out of credits.
    this.argoLinkQueue = new ArgoLinkQueue({ credits });
    // Video Studio: Wan 3.0 on the Higgsfield API.
    this.higgsfieldQueue = new HiggsfieldQueue();
    // Seedance Lite on Sluice.
    this.sluiceQueue = new SluiceQueue();
    this.longAiQueue = new LongAiQueue();
    this.wxksaiQueue = new WxksaiQueue();
    this.pureamQueue = new PureamQueue();
    this.huiquQueue = new HuiquQueue();
    this.oairegboxQueue = new (require('./oairegbox_queue').OairegboxQueue)();
    this.lumenonQueue = new (require('./lumenon_queue').LumenonQueue)();
    this.openpixQueue = new OpenPixQueue();
    this.omnibiuQueue = new OmniBiuQueue();
    this.eveapisQueue = new EveApisQueue();
    // Omni Flash on Vidancee.
    this.vidanceeQueue = new VidanceeQueue();
    this.aividQueue = new AividQueue();
    // Retired queues may recover accepted jobs but cannot claim new work or refresh their catalogs.
    for(const queue of [this.vercelQueue,this.argoLinkQueue,this.higgsfieldQueue,this.sluiceQueue,this.longAiQueue,this.wxksaiQueue,this.pureamQueue,this.huiquQueue,this.omnibiuQueue])queue.sourceEnabled=()=>false;
    this.aividQueue.retired=true;
    this.upscaleQueue = new UpscaleQueue();
    this.running = false;
    this.timer = null;
    this.stopped = false;
    this.smartImageLaneActive = false;
    this.smartImageTimer = null;
    this.smartImageRunning = false;
    this.lastTickStartedAt = null;
    this.lastTickFinishedAt = null;
    this.lastSmartTickStartedAt = null;
    this.lastSmartTickFinishedAt = null;
    this.lastSmartTickSucceededAt = null;
    this.smartImageAllowCharges = false;
    this.vgenv = null;
    this.vibi = null;
    this.smartAipi = null;
    this.smartAipiFingerprint = '';
    this.smartImageTasks = new Set();
    this.smartImageJobIds = new Set();
    this.smartAipiEnabled = false;
    this.smartAipiMaxInflight = 2;
    this.smartAipiModels = {};
    this.refundSmartImage = refundGeneration;
    this.vgenvFingerprint = '';
    this.vibiFingerprint = '';
    this.interval = Math.max(3000, Number(process.env.WORKER_POLL_MS || 5000));
    this.vgenvMaxInflight = 4;
    this.vibiMaxInflight = 4;
    this.vgenvEnabled = true;
    this.vibiEnabled = true;
    this.allowProviderCharges = false;
  }

  enabled() {
    return truthy(process.env.WORKER_ENABLED, true);
  }

  start() {
    if (!this.enabled()) return;
    if (!dbConfigured()) return;
    this.stopped = false;
    this.vercelQueue.start();
    this.api888Queue.start();
    this.falImageQueue.start();
    const {falCatalogStatus,queueFalCatalogSync,runFalCatalogSync}=require('./fal_catalog_jobs.js');
    const queueDailyCatalog=async()=>{
      try{
        const last=await falCatalogStatus();
        if(Date.now()-(Date.parse(last.requestedAt)||0)>=24*60*60*1000 && (await getProviderSettings()).falApiKey){
          await queueFalCatalogSync();
        }
      }catch(error){console.error('[worker] fal.ai catalog schedule failed:',error.message);}
    };
    const pollCatalog=async()=>{
      try{await runFalCatalogSync();}
      catch(error){console.error('[worker] fal.ai catalog queue failed:',error.message);}
      finally{if(!this.stopped)this.falCatalogPollTimer=setTimeout(pollCatalog,3000).unref();}
    };
    this.falCatalogPollTimer=setTimeout(pollCatalog,1000).unref();
    this.falSyncTimer=setTimeout(()=>{
      void queueDailyCatalog();
      this.falSyncInterval=setInterval(queueDailyCatalog,24*60*60*1000).unref();
    },60000).unref();
    // Once per start: re-fetch recent 888API videos that were saved incomplete.
    setTimeout(()=>Promise.resolve().then(()=>this.api888Queue.repairIncompleteVideos(getPool())).catch(()=>{}),30000).unref?.();
    this.argoLinkQueue.start();
    this.higgsfieldQueue.start();
    this.sluiceQueue.start();
    this.longAiQueue.start();
    this.wxksaiQueue.start();
    this.pureamQueue.start();
    this.huiquQueue.start();
    this.oairegboxQueue.start();
    this.lumenonQueue.start();
    this.openpixQueue.start();
    this.omnibiuQueue.start();
    this.eveapisQueue.start();
    this.vidanceeQueue.start();
    this.aividQueue.start();
    this.upscaleQueue.start();
    this.smartImageLaneActive = true;
    this.scheduleSmartImages(500);
    this.schedule(1200);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.smartImageTimer);
    this.vercelQueue.stop();
    this.api888Queue.stop();
    this.falImageQueue.stop();
    clearTimeout(this.falSyncTimer);clearInterval(this.falSyncInterval);clearTimeout(this.falCatalogPollTimer);
    this.argoLinkQueue.stop();
    this.higgsfieldQueue.stop();
    this.sluiceQueue.stop();
    this.longAiQueue.stop();
    this.wxksaiQueue.stop();
    this.pureamQueue.stop();
    this.huiquQueue.stop();
    this.oairegboxQueue.stop();
    this.lumenonQueue.stop();
    this.openpixQueue.stop();
    this.omnibiuQueue.stop();
    this.eveapisQueue.stop();
    this.vidanceeQueue.stop();
    this.aividQueue.stop();
    this.upscaleQueue.stop();
  }

  schedule(delay = this.interval) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), delay);
  }

  async tick() {
    if (this.running) return this.schedule();
    this.running = true;
    this.lastTickStartedAt = new Date().toISOString();
    try { await this.runOnce(); }
    catch (error) { console.error('Worker tick failed:', error); }
    finally { this.running = false; this.lastTickFinishedAt = new Date().toISOString(); this.schedule(); }
  }

  scheduleSmartImages(delay = this.interval) {
    if (this.stopped) return;
    clearTimeout(this.smartImageTimer);
    this.smartImageTimer = setTimeout(() => this.tickSmartImages(), delay);
  }

  async tickSmartImages() {
    if (this.smartImageRunning) return this.scheduleSmartImages();
    this.smartImageRunning = true;
    this.lastSmartTickStartedAt = new Date().toISOString();
    try { await this.runSmartImagesOnce(); this.lastSmartTickSucceededAt = new Date().toISOString(); }
    catch (error) { console.error('Image worker tick failed:', error); }
    finally {
      this.smartImageRunning = false;
      this.lastSmartTickFinishedAt = new Date().toISOString();
      this.scheduleSmartImages();
    }
  }

  async runSmartImagesOnce(db = getPool(), settings = null) {
    const current = settings || await getProviderSettings();
    this.applySmartImageSettings(current);
    await this.syncSmartImages(db);
    await this.submitSmartImages(db, Boolean(current.allowProviderCharges));
  }

  applySmartImageSettings(settings) {
    this.smartImageAllowCharges = Boolean(settings.allowProviderCharges);
    this.smartAipiEnabled = settings.smartAipiEnabled;
    this.smartAipiMaxInflight = settings.smartAipiMaxInflight;
    this.smartAipiModels = settings.smartAipiModels;
    const fingerprint = JSON.stringify([settings.smartAipiBaseUrl, settings.smartAipiApiKey]);
    if (fingerprint !== this.smartAipiFingerprint) {
      this.smartAipiFingerprint = fingerprint;
      this.smartAipi = settings.smartAipiApiKey ? new SmartAipiClient({baseUrl: settings.smartAipiBaseUrl, apiKey: settings.smartAipiApiKey}) : null;
    }
  }

  async refreshProviderSettings() {
    const settings = await getProviderSettings();
    if (!this.creditStatusLoaded && dbConfigured()) {
      // Out-of-credits marks survive a worker restart.
      const status = await readProviderStatus(getPool()).catch(() => ({}));
      this.outOfCreditsUntil = { ...(status.outOfCredits || {}), ...(this.outOfCreditsUntil || {}) };
      this.creditStatusLoaded = true;
    }
    this.vgenvMaxInflight = settings.vgenvMaxInflight;
    this.vibiMaxInflight = settings.vibiMaxInflight;
    this.vgenvEnabled = Boolean(settings.vgenvEnabled);
    this.vibiEnabled = Boolean(settings.vibiEnabled);
    this.allowProviderCharges = settings.allowProviderCharges;
    this.cinematicFal = settings.falEnabled && settings.falApiKey ? new FalClient({apiKey:settings.falApiKey}) : null;
    this.applySmartImageSettings(settings);

    const vgenvFingerprint = JSON.stringify([settings.vgenvBaseUrl, settings.vgenvApiKey]);
    if (vgenvFingerprint !== this.vgenvFingerprint) {
      this.vgenvFingerprint = vgenvFingerprint;
      this.vgenv = settings.vgenvApiKey
        ? new VgenvClient({
            baseUrl: settings.vgenvBaseUrl,
            apiKey: settings.vgenvApiKey,
          })
        : null;
    }

    const vibiFingerprint = JSON.stringify([settings.vibiBaseUrl, settings.vibiApiKey]);
    if (vibiFingerprint !== this.vibiFingerprint) {
      this.vibiFingerprint = vibiFingerprint;
      this.vibi = settings.vibiApiKey
        ? new VibiClient({baseUrl:settings.vibiBaseUrl,apiKey:settings.vibiApiKey})
        : null;
    }
  }

  async syncVgenv(db) {
    if (!this.vgenv && !this.cinematicFal) return;

    const [rows] = await db.query(
      "SELECT * FROM generations WHERE media_type='video' AND provider='vgenv' AND status IN ('submitted','processing') AND provider_job_id IS NOT NULL ORDER BY created_at ASC LIMIT 100"
    );

    const syncRender = async (row, upscale, operation) => {
      if (!this.vgenv) return;
      const video = await this.vgenv.getVideo(row.provider_job_id, { v3: h3VgenvModel(row.model) !== 'base' || Boolean(videoEditOptions(row)), long: isLongH3Duration(row.duration) });
      const costUnit = video.currency === 'CNY' ? 'cny' : video.currency === 'USD' ? 'usd' : row.provider_cost_unit || 'usd';
      if (video.status === 'succeeded') {
        if (!video.outputUrl) throw new Error('vgenv succeeded without an output URL.');
        if (upscale) return beginCinematicUpscale(db, row, upscale, operation, video, costUnit, this.allowProviderCharges ? this.cinematicFal : null);
        await db.execute(
          "UPDATE generations SET status='completed', provider_cost=COALESCE(?,provider_cost), provider_cost_unit=?, output_url=?, poster_url=NULL, completed_at=UTC_TIMESTAMP(), error_message=NULL, updated_at=UTC_TIMESTAMP() WHERE id=?",
          [video.price, costUnit, video.outputUrl, row.id]
        );
        logActivity({ level: 'info', category: 'provider', event: 'job.completed', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: 'Completed', details: { providerJobId: row.provider_job_id, price: video.price } });
      } else if (video.status === 'failed' || video.status === 'cancelled' || video.status === 'canceled') {
        logActivity({ level: 'error', category: 'provider', event: 'job.provider_failed', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: 'vgenv reported ' + video.status, details: video });
        await refundGeneration(
          row.id,
          'failed',
          backendFailureMessage({ message: video.error, code: video.errorCode }, failedMessage(video.error)),
          video.price
        );
        await db.execute('UPDATE generations SET provider_cost_unit=? WHERE id=?', [costUnit, row.id]);
      } else {
        await db.execute(
          "UPDATE generations SET status='processing', provider_cost=COALESCE(?,provider_cost), provider_cost_unit=?, started_at=COALESCE(started_at,UTC_TIMESTAMP()), updated_at=UTC_TIMESTAMP() WHERE id=?",
          [video.price, costUnit, row.id]
        );
      }
    };
    const logFailure = (row, error) => {
      console.error('vgenv status sync failed for', row.id, error.message);
      logActivity({ level: 'warn', category: 'provider', event: 'job.status_check_failed', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: 'Could not read video status; the existing job will be checked again.', details: { providerJobId: row.provider_job_id, code: error.name === 'TimeoutError' ? 'STATUS_TIMEOUT' : 'STATUS_READ_FAILED' } });
    };
    const syncRow = async row => {
      if (!cinematicUpscaleOptions(row)) return syncRender(row).catch(error => logFailure(row, error));
      // A large upscale download must not hold up ordinary vgenv polling.
      // Track it on the upscaler's existing shutdown drain and use its lock.
      const tasks = this.upscaleQueue.tasks;
      if (tasks.has(row.id) || tasks.size >= 4) return;
      tasks.add(row.id);
      void runVideoPoll(db, () => this.upscaleQueue.exclusive(db, row, async fresh => {
          const options = cinematicUpscaleOptions(fresh), operation = vgenvOperation(fresh);
          if (!options) return;
          if (operation.cinematicUpscale) return pollCinematicUpscale(db, fresh, options, operation.cinematicUpscale, this.cinematicFal);
          return syncRender(fresh, options, operation);
      })).catch(error => logFailure(row, error)).finally(() => tasks.delete(row.id));
    };
    // Bound read concurrency without increasing paid submission slots. A slow
    // job no longer prevents the other active jobs from being checked.
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, async () => {
      while (next < rows.length) await syncRow(rows[next++]);
    }));
  }

  // A restart while a video was being sent leaves it in 'submitting' with no
  // provider job. vgenv requests carry an idempotency key, so they are queued again.
  async recoverStaleSubmissions(db, staleMinutes = 5) {
    const [rows] = await db.query(
      "SELECT id, user_id, provider, generation_options, provider_operation FROM generations WHERE media_type='video' AND provider='vgenv' AND status='submitting' AND provider_job_id IS NULL AND refunded_at IS NULL AND updated_at < UTC_TIMESTAMP() - INTERVAL ? MINUTE LIMIT 20",
      [staleMinutes]
    );
    for (const row of rows) {
      if (row.provider === 'vgenv') {
        const operation = vgenvOperation(row);
        const approvedAt = operation.longQuoteApprovedAt || (videoEditOptions(row) && operation.editQuoteApprovedAt) || operation.videoSubmissionUncertainAt;
        if (approvedAt && Date.now() - approvedAt >= 30 * 60 * 1000) {
          await db.execute("UPDATE generations SET status='submit_error', error_message=?, updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_job_id IS NULL AND refunded_at IS NULL",
            ['Submission could not be confirmed. Contact admin before creating another request.', row.id]);
          logActivity({ level: 'warn', category: 'provider', event: 'job.submit_unconfirmed', userId: row.user_id, generationId: row.id, provider: row.provider, message: 'Video needs reconciliation after submission could not be confirmed.' });
          continue;
        }
        const [result] = await db.execute("UPDATE generations SET status='queued', updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_job_id IS NULL", [row.id]);
        if (result.affectedRows) logActivity({ level: 'warn', category: 'provider', event: 'job.requeued', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: 'Sending was interrupted (worker restart); queued again' });
      } else {
        logActivity({ level: 'warn', category: 'provider', event: 'job.submit_interrupted', userId: row.user_id, generationId: row.id, provider: row.provider, message: 'Sending was interrupted (worker restart); refunded' });
        await refundGeneration(row.id, 'submit_error', 'Generation was interrupted. Credits were refunded.', null);
      }
    }
  }

  // vgenv keeps finished videos in Alibaba Cloud storage in Shanghai, which is
  // too slow to stream from on every play (requests timed out after 10 s).
  // Each finished vgenv video is downloaded once and kept with the job, like
  // ArgoLink's; a failed copy is retried after 10 minutes.
  async copyVgenvVideos(db, { fetchImpl = fetch, timeoutMs = 5 * 60 * 1000, maxBytes = 300 * 1024 * 1024 } = {}) {
    const [rows] = await db.query(
      "SELECT id, user_id, output_url FROM generations WHERE media_type='video' AND provider='vgenv' AND status='completed' AND output_url LIKE 'https://%' ORDER BY completed_at DESC LIMIT 20"
    );
    this.vgenvCopyRetryAt = this.vgenvCopyRetryAt || new Map();
    let attempts = 0;
    for (const row of rows) {
      if (Number(this.vgenvCopyRetryAt.get(row.id) || 0) > Date.now()) continue;
      if (attempts++ >= 2) break;
      try {
        let data;
        try {
          const response = await fetchImpl(row.output_url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
          if (!response.ok) throw new Error('vgenv video download failed (HTTP ' + response.status + ').');
          if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('vgenv video is too large to keep.');
          data = Buffer.from(await response.arrayBuffer());
        } catch (first) {
          // fetch() can fail from the host where plain HTTPS over IPv4 works.
          if (/HTTP \d|too large/.test(first.message) || fetchImpl !== fetch) throw first;
          logActivity({ level: 'warn', category: 'provider', event: 'video.store_retry', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: 'fetch failed; retrying over IPv4', details: errorDetails(first) });
          data = await downloadIPv4(row.output_url, { timeoutMs, maxBytes });
        }
        if (!data.length || data.length > maxBytes) throw new Error('vgenv video download was empty or too large.');
        const conn = await db.getConnection();
        try {
          await conn.beginTransaction();
          const [[current]] = await conn.execute('SELECT output_url FROM generations WHERE id=? FOR UPDATE', [row.id]);
          if (!current || current.output_url !== row.output_url) { await conn.rollback(); continue; }
          await conn.execute('DELETE FROM generation_video_chunks WHERE generation_id=?', [row.id]);
          await conn.execute('DELETE FROM generation_video_outputs WHERE generation_id=?', [row.id]);
          const storedAt=await saveVideoOutput(conn, row.id, { data, mimeType: 'video/mp4' });
          await conn.execute("UPDATE generations SET output_url=?, updated_at=UTC_TIMESTAMP() WHERE id=?", [storedAt,row.id]);
          await conn.commit();
        } catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
        this.vgenvCopyRetryAt.delete(row.id);
        logActivity({ category: 'provider', event: 'video.stored', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: 'Video copied from vgenv (' + Math.round(data.length / 1024) + ' KB)' });
      } catch (error) {
        this.vgenvCopyRetryAt.set(row.id, Date.now() + 10 * 60 * 1000);
        logActivity({ level: 'warn', category: 'provider', event: 'video.store_failed', userId: row.user_id, generationId: row.id, provider: 'vgenv', message: error.message, details: errorDetails(error) });
      }
    }
  }

  async syncSmartImages(db) {
    // Synchronous image requests have no resumable provider job ID. Every pass
    // marks this worker's in-flight requests as alive; a claim that has not been
    // marked for 3 minutes belongs to a worker that exited mid-request.
    // Never resubmit an ambiguous request, which could charge the provider twice.
    if (this.smartImageJobIds.size) {
      await db.query(`UPDATE generations SET updated_at=UTC_TIMESTAMP() WHERE provider='smartaipi' AND status='processing' AND id IN (?)`,
        [[...this.smartImageJobIds]]);
    }
    const [rows] = await db.query(`SELECT id,status FROM generations WHERE provider='smartaipi' AND media_type='image'
      AND ((status='processing' AND updated_at < DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE))
        OR (status='submit_error' AND refunded_at IS NULL)) LIMIT 25`);
    for (const row of rows) {
      if (row.status === 'processing') {
        if (this.smartImageJobIds.has(row.id)) continue;
        const [claim] = await db.execute("UPDATE generations SET status='submit_error',error_message='Image generation was interrupted.',updated_at=UTC_TIMESTAMP() WHERE id=? AND status='processing' AND updated_at < DATE_SUB(UTC_TIMESTAMP(),INTERVAL 3 MINUTE)",[row.id]);
        if (!claim.affectedRows) continue;
      }
      await this.refundSmartImage(row.id,'submit_error','Image generation was interrupted. Credits were refunded.',null);
    }
  }

  async submitSmartImages(db, allowCharges = this.allowProviderCharges) {
    if (isRetiredProvider('smartaipi') || !allowCharges || !this.smartAipi || !this.smartAipiEnabled) return;
    // A connection-scoped lock keeps the global inflight limit consistent when
    // an isolated web worker and a standalone worker share this database.
    const conn = await db.getConnection();
    const claimed = [];
    let locked = false;
    try {
      const [[lock]] = await conn.query("SELECT GET_LOCK('cmm_smartaipi_images',0) AS acquired");
      locked = Number(lock?.acquired) === 1;
      if (!locked) return;
      const [[active]] = await conn.query("SELECT COUNT(*) AS total FROM generations WHERE provider='smartaipi' AND media_type='image' AND status IN ('submitting','submitted','processing')");
      let slots = Math.max(0, this.smartAipiMaxInflight - Number(active?.total || 0));
      if (!slots) return;
      const [queued] = await conn.query(`SELECT g.* FROM generations g
        JOIN users u ON u.id=g.user_id AND u.status='active'
        LEFT JOIN user_provider_access a ON a.user_id=g.user_id AND a.provider='smartaipi'
        WHERE g.provider='smartaipi' AND g.media_type='image' AND g.status='queued' AND COALESCE(a.enabled,1)=1
        ORDER BY g.queue_priority DESC,g.created_at ASC LIMIT 25`);
      for (const job of queued) {
        if (!slots) break;
        if (!smartImageModel(job.model) || !this.smartAipiModels[job.model]?.enabled || !(smartImageSourcePrice(this.smartAipiModels[job.model], job.image_quality || 'medium') > 0)) continue;
        const [claim] = await conn.execute("UPDATE generations SET status='processing',submitted_at=UTC_TIMESTAMP(),started_at=UTC_TIMESTAMP(),error_message=NULL,updated_at=UTC_TIMESTAMP() WHERE id=? AND provider='smartaipi' AND status='queued'",[job.id]);
        if (!claim.affectedRows) continue;
        claimed.push(job); slots -= 1;
      }
    } finally {
      try { if (locked) await conn.query("SELECT RELEASE_LOCK('cmm_smartaipi_images')"); }
      finally { conn.release(); }
      // Start every claimed job even if releasing the advisory lock failed.
      // The synchronous upstream requests run in the background so other
      // providers keep getting polled during a slow image render.
      for (const job of claimed) {
        const client = this.smartAipi;
        const task = this.processSmartImage(db, job, client).catch(error => {
          console.error('GPT image processing failed for', job.id, error.message);
        });
        this.smartImageTasks.add(task);
        this.smartImageJobIds.add(job.id);
        task.finally(() => { this.smartImageTasks.delete(task); this.smartImageJobIds.delete(job.id); });
      }
    }
  }

  async processSmartImage(db, job, client) {
    if (this.imageFailover.isOut('smartaipi') && await this.imageFailover.move(db, job)) return;
    let result;
    try {
      const [images] = await db.execute('SELECT image_data FROM generation_images WHERE generation_id=? ORDER BY position_index ASC',[job.id]);
      if (images.some(image => require('./object_storage.js').isBlobRef(image.image_data))) await require('./object_storage.js').hydrateBlobs(images,'image_data');
      // No automatic upstream retry: a timeout can still have incurred a charge.
      result = await client.generateImage({model:job.model,prompt:job.prompt,aspectRatio:job.aspect_ratio,quality:job.image_quality||'medium',
        images:images.map(image=>({data:image.image_data}))});
    } catch (error) {
      console.error('GPT image request failed for', job.id, error.message);
      logActivity({ level: 'error', category: 'provider', event: 'job.failed', userId: job.user_id, generationId: job.id, provider: 'smartaipi', message: error.message, details: errorDetails(error) });
      if (looksOutOfCredits(error)) {
        this.imageFailover.markOut('smartaipi');
        if (await this.imageFailover.move(db, job).catch(() => false)) return;
      }
      const message = error.code === 'IMAGE_ASPECT_RATIO_MISMATCH'
        ? 'The image service returned the wrong aspect ratio for your '+job.aspect_ratio+' image. Credits were refunded. Use Reuse prompt to try again.'
        : 'Image generation failed. Credits were refunded.';
      await this.refundSmartImage(job.id,'failed',backendFailureMessage(error, message),null);
      return;
    }
    // Cloud storage when enabled; the BLOB keeps a tag.
    const imageData = await require('./object_storage.js').offloadBlob('images/'+job.id, result.data, result.mimeType).catch(() => result.data);
    // Retry only local persistence, never the paid API operation.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let conn;
      try {
        conn = await db.getConnection();
        await conn.beginTransaction();
        const [rows] = await conn.execute('SELECT status,refunded_at FROM generations WHERE id=? FOR UPDATE',[job.id]);
        if (!rows[0] || rows[0].status !== 'processing' || rows[0].refunded_at) { await conn.rollback(); return; }
        await conn.execute('INSERT INTO generation_image_outputs (generation_id,mime_type,image_data) VALUES (?,?,?) ON DUPLICATE KEY UPDATE mime_type=VALUES(mime_type),image_data=VALUES(image_data)',[job.id,result.mimeType,imageData]);
        await conn.execute("UPDATE generations SET status='completed',output_url='db:image',completed_at=UTC_TIMESTAMP(),error_message=NULL,updated_at=UTC_TIMESTAMP() WHERE id=?",[job.id]);
        await conn.commit();
        logActivity({ category: 'provider', event: 'job.completed', userId: job.user_id, generationId: job.id, provider: 'smartaipi', message: 'Completed', details: { bytes: result.data.length } });
        return;
      } catch (error) {
        if (conn) await conn.rollback();
        if (attempt === 2) {
          console.error('GPT image storage failed for',job.id,error.message);
          await this.refundSmartImage(job.id,'failed','Generated image could not be saved. Credits were refunded.',null);
        }
      } finally { if (conn) conn.release(); }
    }
  }

  // Atlas Cloud, Yotta Labs and CreatePulse were removed. Jobs still open on them can no
  // longer be followed, so they are refunded (once; refundGeneration is idempotent).
  // Vidancee returns for Omni Flash; do not retire new Vidancee jobs.
  async retireRemovedSources(db) {
    await refundRetiredQueued(db,refundGeneration);
    // MiniMax H3 jobs queued under the old default source belong to vgenv.
    await db.execute("UPDATE generations SET provider='vgenv', updated_at=UTC_TIMESTAMP() WHERE provider IN ('vidancee','createpulse') AND model='minimax_h3' AND status='queued' AND refunded_at IS NULL");
    // Old Higgsfield (MCP) jobs were refunded when it was removed; 'higgsfield'
    // is the Higgsfield API source again, so only Atlas and Yotta are retired here.
    const [rows] = await db.query(`SELECT id FROM generations WHERE provider IN ('atlascloud','yotta','createpulse')
      AND status IN ('queued','submitting','submitted','processing') AND refunded_at IS NULL LIMIT 50`);
    for (const row of rows) {
      await refundGeneration(row.id, 'failed', 'This generation source was retired. Credits were refunded.', null)
        .catch(error => console.error('Refund for a retired source failed:', row.id, error.message));
    }
  }

  async imageCount(db, generationId) {
    const [[row]] = await db.query('SELECT COUNT(*) AS total FROM generation_images WHERE generation_id=?', [generationId]);
    return Number(row?.total || 0);
  }

  markOutOfCredits(key) {
    logActivity({ level: 'warn', category: 'provider', event: 'source.out_of_credits', provider: key, message: key + ' is out of credits; skipped for 10 minutes' });
    this.outOfCreditsUntil = { ...(this.outOfCreditsUntil || {}), [key]: Date.now() + 10 * 60 * 1000 };
    if (dbConfigured()) recordProviderStatus(getPool(), { outOfCredits: this.outOfCreditsUntil }).catch(() => {});
  }

  // Video jobs this queue runs: MiniMax H3 Base, Cinematic and Origin on vgenv.
  chooseProvider(job, vgenvSlots, access = {}) {
    if (!isH3Model(job.model)) return null;
    return access.vgenv !== false && this.vgenvEnabled && this.vgenv && vgenvSlots > 0 ? 'vgenv' : null;
  }

  async submitVgenv(db, job, imageCount) {
    if (!this.vgenv) throw new Error('MiniMax H3 provider is not configured.');
    const upscale = cinematicUpscaleOptions(job);
    if (isCinematicUpscale(job.model, job.resolution) && (!upscale || !this.cinematicFal)) {
      throw new Error('1080p upscaling is currently unavailable.');
    }
    const duration = Number(job.duration);
    const videoEdit = videoEditOptions(job);
    const maxDuration = videoEdit ? H3_SHORT_MAX_SECONDS : H3_LONG_MAX_SECONDS;
    if (!Number.isInteger(duration) || duration < 4 || duration > maxDuration) {
      throw new Error('MiniMax H3 duration must be an integer from 4 to ' + maxDuration + ' seconds.');
    }
    const long = isLongH3Duration(duration);
    const savedOperation = vgenvOperation(job);
    if (long && !savedOperation.longQuoteApprovedAt) {
      await checkLongVideoCapabilities(this.vgenv, job.mode === 'image-to-video');
    }

    let referenceImageUrls = [];
    if (job.mode === 'image-to-video' && imageCount > 0 && !long) {
      if (imageCount > 6) throw new Error('MiniMax H3 supports up to 6 reference images in this app.');
      let inline = false;
      try { inline = !videoEdit && JSON.parse(job.generation_options || '{}')?.vgenvImageTransport === 'inline-v1'; } catch {}
      if (inline) {
        try {
          const [images] = await db.execute('SELECT position_index,mime_type,image_data FROM generation_images WHERE generation_id=? ORDER BY position_index ASC',[job.id]);
          if (images.length !== imageCount) throw Object.assign(new Error('Reference image records are incomplete.'),{statusCode:400,code:'REFERENCE_IMAGE_MISSING'});
          await require('./object_storage.js').hydrateBlobs(images,'image_data');
          referenceImageUrls = images.map(image => referenceImageDataUrl(image.image_data));
        } catch (error) {
          error.recoveryStage = 'video.reference_preparation';
          throw error;
        }
      } else {
        const [images] = await db.execute(
          'SELECT position_index FROM generation_images WHERE generation_id=? ORDER BY position_index ASC',
          [job.id]
        );
        referenceImageUrls = images.map(image => providerAssetUrl(job.id, image.position_index));
      }
    }

    // Sound clips and a reference video (Video Studio only) are uploaded to
    // vgenv as assets. Their ids are saved on the job first, so a resend after
    // a restart reuses them and repeats the same request (same idempotency key).
    const { referenceImageAssetIds = [], referenceAudioAssetIds, referenceVideoAssetId, operation = savedOperation } = job.mode === 'image-to-video'
      ? await this.vgenvAssets(db, job, { includeImages: long }) : { referenceAudioAssetIds: [], referenceVideoAssetId: null };
    if (job.mode === 'image-to-video' && !referenceImageUrls.length && !referenceImageAssetIds.length && !referenceVideoAssetId) {
      throw new Error('MiniMax H3 needs a reference image or video for this job.');
    }

    if (videoEdit && (referenceImageUrls.length !== 1 || !referenceVideoAssetId || referenceAudioAssetIds.length)) {
      throw new Error('A video edit requires one image and one source video.');
    }
    const params = {
      // The base model the customer chose; the price was charged for it.
      model: h3VgenvModel(job.model),
      tier: h3VgenvTier(job.model),
      prompt: providerPrompt(job),
      duration,
      // The 1080p option is generated at 768p before upscaling.
      resolution: job.resolution === '480p' ? '480p' : '768p',
      aspectRatio: job.aspect_ratio,
      referenceImageUrls,
      referenceAudioAssetIds,
      referenceVideoAssetId,
      idempotencyKey: 'mehroz-' + job.id,
      ...(videoEdit ? { videoEdit } : {}),
    };
    if (long) {
      params.inputs = [
        ...referenceImageAssetIds.map((asset_id,position) => ({asset_id, role:'reference', position})),
        ...referenceAudioAssetIds.map((asset_id,position) => ({asset_id, role:'reference_audio', position})),
        ...(referenceVideoAssetId ? [{asset_id:referenceVideoAssetId, role:'reference_video', position:0}] : []),
      ];
      if (!operation.longQuoteApprovedAt) {
        // The customer reviewed a price before queueing. Check the exact
        // material combination before creating a paid long-video task.
        const quote = await quoteLongH3Video(this.vgenv, upscale ? { ...job, resolution:params.resolution } : job, { checkCapabilities:false, inputs:params.inputs });
        validateLongVideoQuote(quote, job);
        await db.execute('UPDATE generations SET provider_operation=?, updated_at=UTC_TIMESTAMP() WHERE id=?',
          [JSON.stringify({ ...operation, longQuoteApprovedAt: Date.now() }), job.id]);
      }
    }
    if (videoEdit && !operation?.editQuoteApprovedAt) {
      const quote = await this.vgenv.quoteVideoEdit(params);
      validateSourceQuote(quote, videoEdit.tool, Number(job.duration));
      await db.execute('UPDATE generations SET provider_operation=?, updated_at=UTC_TIMESTAMP() WHERE id=?',
        [JSON.stringify({ ...operation, editQuoteApprovedAt: Date.now() }), job.id]);
    }
    // Do not repeat preflight after ambiguous creation: recover the original
    // idempotent request instead of allowing a later quote to block recovery.
    const diagnostic = { model:params.model,tier:params.tier,duration:params.duration,
      resolution:params.resolution,aspectRatio:params.aspectRatio,
      images:referenceImageUrls.length,imageTransport:referenceImageUrls[0]?.startsWith('data:')?'inline':referenceImageUrls.length?'url':'none',audios:referenceAudioAssetIds.length,video:Boolean(referenceVideoAssetId) };
    if (!long && !videoEdit && params.model !== 'base' && !savedOperation.videoSubmissionUncertainAt &&
        typeof this.vgenv.quoteVideo === 'function') {
      logActivity({ category:'provider',event:'job.preflight_started',userId:job.user_id,generationId:job.id,provider:'vgenv',message:'Checking V3 model access and configuration (no generation charge).',details:diagnostic });
      try {
        const quote = await this.vgenv.quoteVideo(params);
        logActivity({ category:'provider',event:'job.preflight_passed',userId:job.user_id,generationId:job.id,provider:'vgenv',message:'Provider quote accepted.',details:{...diagnostic,...quote} });
      } catch (error) {
        error.recoveryStage = 'video.quote';
        const status=Number(error.statusCode);
        // A definitive preflight refusal is safe to refund; a temporary quote
        // outage alone is not proof that creation will fail.
        if ([400,401,402,403,413,422].includes(status)) throw error;
        logActivity({ level:'warn',category:'provider',event:'job.preflight_unavailable',userId:job.user_id,generationId:job.id,provider:'vgenv',message:'Quote unavailable; continuing to creation.',details:errorDetails(error) });
      }
    }
    logActivity({category:'provider',event:'job.provider_request_started',userId:job.user_id,generationId:job.id,provider:'vgenv',message:'Starting video creation request.',details:diagnostic});
    let result;
    try {
      result = await this.vgenv.generateVideo(params);
    } catch(error) {
      error.recoveryStage = error.recoveryStage || 'video.create';
      throw error;
    }

    try {
      await db.execute(
        "UPDATE generations SET provider='vgenv', status='submitted', provider_job_id=?, provider_cost=?, provider_cost_unit=?, submitted_at=UTC_TIMESTAMP(), updated_at=UTC_TIMESTAMP() WHERE id=?",
        [result.id, result.price, result.currency === 'CNY' ? 'cny' : 'usd', job.id]
      );
    } catch (error) {
      if (videoEdit) error.videoEditSubmissionUncertain = true;
      else if (long) error.longVideoSubmissionUncertain = true;
      else error.videoSubmissionUncertain = true;
      error.recoveryStage = 'video.save_receipt';
      throw error;
    }
  }

  // vgenv asset ids for a job's sound clips and reference video, uploading
  // only the files not uploaded before (kept in provider_operation.vgenvAssets).
  async vgenvAssets(db, job, { includeImages = false } = {}) {
    const [rows] = await db.execute(
      "SELECT position_index, media_kind, filename, mime_type, media_data FROM generation_media WHERE generation_id=? AND media_kind IN ('audio','video') ORDER BY position_index ASC",
      [job.id]
    );
    const media = Array.isArray(rows) ? rows : [];
    const { hydrateBlobs } = require('./object_storage.js');
    await hydrateBlobs(media, 'media_data');
    if (includeImages) {
      const [images] = await db.execute('SELECT position_index, filename, mime_type, image_data FROM generation_images WHERE generation_id=? ORDER BY position_index ASC', [job.id]);
      await hydrateBlobs(images, 'image_data');
      media.unshift(...images.map(row => ({ ...row, media_kind:'image', media_data:row.image_data })));
    }
    if (!media.length) return { referenceAudioAssetIds: [], referenceVideoAssetId: null };
    const op = vgenvOperation(job);
    const saved = op.vgenvAssets && typeof op.vgenvAssets === 'object' ? { ...op.vgenvAssets } : {};
    let uploaded = 0;
    for (const row of media) {
      const key = String(row.position_index);
      if (saved[key]) continue;
      saved[key] = await this.vgenv.uploadAsset({ data: row.media_data, mimeType: row.mime_type, fileName: row.filename || (row.media_kind + '-' + key) });
      uploaded++;
      await db.execute('UPDATE generations SET provider_operation=?, updated_at=UTC_TIMESTAMP() WHERE id=?', [JSON.stringify({ ...op, vgenvAssets: saved }), job.id]);
    }
    if (uploaded) logActivity({ category: 'provider', event: 'vgenv.assets_uploaded', userId: job.user_id, generationId: job.id, provider: 'vgenv', message: uploaded + ' reference file(s) uploaded to vgenv', details: { assets: saved } });
    return {
      ...(includeImages ? { referenceImageAssetIds: media.filter(r => r.media_kind === 'image').map(r => saved[String(r.position_index)]) } : {}),
      referenceAudioAssetIds: media.filter(r => r.media_kind === 'audio').map(r => saved[String(r.position_index)]),
      referenceVideoAssetId: media.filter(r => r.media_kind === 'video').map(r => saved[String(r.position_index)])[0] || null,
      operation: { ...op, vgenvAssets: saved },
    };
  }

  async syncVibi(db) {
    if (!this.vibiEnabled || !this.vibi) return;
    const [rows] = await db.query(
      "SELECT * FROM generations WHERE media_type='audio' AND provider='vibi' AND status IN ('submitted','processing') AND provider_job_id IS NOT NULL ORDER BY updated_at ASC LIMIT 50"
    );
    for (const row of rows) {
      try {
        const job = await require('./voice_worker').poll(this.vibi,row);
        if (job.status === 'completed' && job.outputUrl) {
          await require('./voice_studio_store').settle(db,row,job.creditsDeducted);
          await db.execute(
            "UPDATE generations SET status='completed', provider_cost=?, provider_cost_unit='credits', output_url=?, completed_at=UTC_TIMESTAMP(), error_message=NULL, updated_at=UTC_TIMESTAMP() WHERE id=?",
            [job.creditsDeducted,job.outputUrl,row.id]
          );
        } else if (job.status === 'failed') {
          await refundGeneration(row.id,'failed',backendFailureMessage(job.error, 'Voice generation failed during processing. Credits were refunded.'),job.creditsDeducted);
          await db.execute("UPDATE generations SET provider_cost_unit='credits' WHERE id=?",[row.id]);
        } else {
          await db.execute(
            "UPDATE generations SET status='processing', provider_cost=COALESCE(?,provider_cost), provider_cost_unit='credits', started_at=COALESCE(started_at,UTC_TIMESTAMP()), updated_at=UTC_TIMESTAMP() WHERE id=?",
            [job.creditsDeducted||null,row.id]
          );
        }
      } catch (error) {
        console.error('Vibi voice status sync failed for', row.id, error.message);
      }
    }
  }

  async submitVibiQueued(db) {
    if (!this.vibiEnabled || !this.vibi) return;
    await db.execute("UPDATE generations SET status='submit_error',error_message='Voice submission was interrupted. Contact support before retrying.',updated_at=UTC_TIMESTAMP() WHERE provider='vibi' AND media_type='audio' AND status='submitting' AND provider_job_id IS NULL AND updated_at<UTC_TIMESTAMP()-INTERVAL 10 MINUTE");
    const [[active]] = await db.query(
      "SELECT COUNT(*) AS total FROM generations WHERE media_type='audio' AND provider='vibi' AND status IN ('submitting','submitted','processing')"
    );
    let slots=Math.max(0,this.vibiMaxInflight-Number(active?.total||0));
    if(slots<=0)return;

    const [queued]=await db.query(
      "SELECT * FROM generations WHERE media_type='audio' AND provider='vibi' AND status='queued' ORDER BY queue_priority DESC,created_at ASC LIMIT 25"
    );
    for(const job of queued){
      if(slots<=0)break;
      const [claim]=await db.execute(
        "UPDATE generations SET status='submitting',error_message=NULL,updated_at=UTC_TIMESTAMP() WHERE id=? AND status='queued'",
        [job.id]
      );
      if(!claim.affectedRows)continue;
      try{
        const providerId=await require('./voice_worker').submit(this.vibi,db,job);
        await db.execute(
          "UPDATE generations SET status='submitted',provider_job_id=?,submitted_at=UTC_TIMESTAMP(),started_at=COALESCE(started_at,UTC_TIMESTAMP()),updated_at=UTC_TIMESTAMP() WHERE id=?",
          [providerId,job.id]
        );
        await db.execute('DELETE FROM voice_input_chunks WHERE generation_id=?',[job.id]);
        slots-=1;
      }catch(error){
        console.error('Vibi voice submission failed for',job.id,error.message);
        if(error.definitive){
          await refundGeneration(job.id,'failed',backendFailureMessage(error, 'Voice generation was rejected. Credits were refunded.'),null);
          await db.execute('DELETE FROM voice_input_chunks WHERE generation_id=?',[job.id]);
        }else{
          await db.execute("UPDATE generations SET status='submit_error',error_message='Voice submission is unconfirmed. Contact support before creating another request.',updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting'",[job.id]);
        }
        slots-=1;
      }
    }
  }

  async syncVibiClones(db){
    if(!this.vibiEnabled||!this.vibi)return;
    const [rows]=await db.query(
      "SELECT * FROM user_voice_clones WHERE provider='vibi' AND status='processing' AND provider_clone_id IS NOT NULL ORDER BY updated_at ASC LIMIT 50"
    );
    if(!rows.length)return;
    let remote=[];
    try{remote=await this.vibi.listClonedVoices()}catch(error){console.error('Vibi clone list failed:',error.message);return}
    const byId=new Map(remote.map(v=>[String(v.id),v]));
    for(const row of rows){
      const v=byId.get(String(row.provider_clone_id));if(!v)continue;
      const status=String(v.status||'processing').toLowerCase();
      if(status==='failed'){await require('./voice_studio_store').refundClone(db,row);continue;}
      await db.execute(
        "UPDATE user_voice_clones SET status=?,sample_audio_url=?,cover_url=?,error_message=?,updated_at=UTC_TIMESTAMP() WHERE id=?",
        [status==='done'?'done':(status==='failed'?'failed':'processing'),v.sample_audio_url||null,v.cover_url||null,status==='failed'?'Voice cloning failed.':null,row.id]
      );
    }
  }

  async submitVibiCloneQueue(db){
    if(!this.vibiEnabled||!this.vibi)return;
    await db.execute("UPDATE user_voice_clones SET status='submit_error',error_message='Clone submission was interrupted. Contact support before retrying.',updated_at=UTC_TIMESTAMP() WHERE provider='vibi' AND status='submitting' AND provider_clone_id IS NULL AND updated_at<UTC_TIMESTAMP()-INTERVAL 10 MINUTE");
    const [rows]=await db.query(
      "SELECT * FROM user_voice_clones WHERE provider='vibi' AND status='queued' ORDER BY created_at ASC LIMIT 3"
    );
    for(const row of rows){
      const [claim]=await db.execute(
        "UPDATE user_voice_clones SET status='submitting',updated_at=UTC_TIMESTAMP() WHERE id=? AND status='queued'",
        [row.id]
      );
      if(!claim.affectedRows)continue;
      try{
        const result=await this.vibi.cloneVoice({
          data:row.sample_data,
          filename:row.sample_filename,
          mimeType:row.sample_mime_type,
          voiceName:row.voice_name,
          languageTag:row.language_tag,
          gender:row.gender,
          needNoiseReduction:true,
          previewText:row.preview_text||'Hello',
        });
        if(!result.id)throw new Error('Voice cloning submission is unconfirmed.');
        await db.execute(
          "UPDATE user_voice_clones SET provider_clone_id=?,status=?,sample_data=NULL,error_message=NULL,updated_at=UTC_TIMESTAMP() WHERE id=?",
          [String(result.id||''),String(result.status||'processing').toLowerCase()==='done'?'done':'processing',row.id]
        );
      }catch(error){
        console.error('Vibi voice clone submission failed for',row.id,error.message);
        if(error.definitive)await require('./voice_studio_store').refundClone(db,row);
        else await db.execute("UPDATE user_voice_clones SET status='submit_error',error_message='Clone submission is unconfirmed. Contact support before retrying.',updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting'",[row.id]);
      }
    }
  }

  async runOnce() {
    const db = getPool();
    await this.refreshProviderSettings();

    await this.retireRemovedSources(db);
    await this.syncVgenv(db);
    // In the background: a slow download must not hold up the other jobs.
    if (!this.vgenvCopyRunning) {
      this.vgenvCopyRunning = true;
      this.copyVgenvVideos(db).catch(error => console.error('vgenv video copy failed:', error.message)).finally(() => { this.vgenvCopyRunning = false; });
    }
    if (!this.smartImageLaneActive) await this.syncSmartImages(db);
    await this.syncVibi(db);
    await this.syncVibiClones(db);

    if (!this.allowProviderCharges) return;

    if (!this.smartImageLaneActive) await this.submitSmartImages(db);
    await this.submitVibiQueued(db);
    await this.submitVibiCloneQueue(db);

    if (!(this.vgenvEnabled && this.vgenv)) return;

    await this.recoverStaleSubmissions(db);

    const [[active]] = await db.query(
      "SELECT COUNT(*) AS total FROM generations WHERE media_type='video' AND provider='vgenv' AND status IN ('submitting','submitted','processing')"
    );
    let vgenvSlots = Math.max(0, this.vgenvMaxInflight - Number(active?.total || 0));
    if (vgenvSlots <= 0) return;
    const [queued] = await db.query("SELECT * FROM generations WHERE media_type='video' AND provider='vgenv' AND status='queued' ORDER BY queue_priority DESC, created_at ASC LIMIT 25");

    const queuedUserIds=[...new Set(queued.map(job=>Number(job.user_id)).filter(Boolean))];
    const accessByUser=new Map();
    if(queuedUserIds.length){
      const [accessRows]=await db.query(
        'SELECT user_id,provider,enabled FROM user_provider_access WHERE user_id IN ('+
        queuedUserIds.map(()=>'?').join(',')+')',
        queuedUserIds
      );
      for(const row of accessRows){
        const userId=Number(row.user_id);
        if(!accessByUser.has(userId))accessByUser.set(userId,{});
        accessByUser.get(userId)[String(row.provider)]=Boolean(row.enabled);
      }
    }

    for (const job of queued) {
      if (vgenvSlots <= 0) break;
      const chosen = this.chooseProvider(job, vgenvSlots, accessByUser.get(Number(job.user_id)) || {});
      if (!chosen) continue;
      const count = job.mode === 'image-to-video' ? await this.imageCount(db, job.id) : 0;

      const [claim] = await db.execute(
        "UPDATE generations SET status='submitting', provider=?, error_message=NULL, updated_at=UTC_TIMESTAMP() WHERE id=? AND status='queued'",
        [chosen, job.id]
      );
      if (!claim.affectedRows) continue;
      await this.submitVideoJob(db, job, count);
      vgenvSlots -= 1;
    }
  }

  // Sends one queued MiniMax H3 job to vgenv; a refusal refunds it.
  async submitVideoJob(db, job, count) {
    logActivity({category:'provider',event:'job.preparing_submission',userId:job.user_id,generationId:job.id,provider:'vgenv',message:'Preparing generation settings and references.',details:{model:job.model,duration:job.duration,resolution:job.resolution,mode:job.mode,aspectRatio:job.aspect_ratio,imageCount:count}});
    try {
      await this.submitVgenv(db, job, count);
      logActivity({ category: 'provider', event: 'job.submitted', userId: job.user_id, generationId: job.id, provider: 'vgenv', message: 'Sent to vgenv (' + job.model + ', ' + job.duration + 's)' });
    } catch (error) {
      error.recoveryStage = error.recoveryStage || 'video.local_preparation';
      console.error('Generation submission failed for', job.id, error);
      logActivity({ level: 'error', category: 'provider', event: 'job.submit_failed', userId: job.user_id, generationId: job.id, provider: 'vgenv', message: error.message, details: errorDetails(error) });
      // Leave the reservation in place. Stale recovery can replay the same
      // assets and idempotency key to retrieve a task accepted before a timeout.
      if (error.videoEditSubmissionUncertain || error.longVideoSubmissionUncertain) return;
      if (error.videoSubmissionUncertain || vgenvOperation(job).videoSubmissionUncertainAt) {
        // Keep the original reservation and idempotency key. Save the first
        // ambiguous submission time so stale recovery cannot retry forever.
        await db.execute("UPDATE generations SET provider_operation=JSON_SET(CASE WHEN JSON_VALID(provider_operation) THEN provider_operation ELSE '{}' END,'$.videoSubmissionUncertainAt',COALESCE(JSON_EXTRACT(CASE WHEN JSON_VALID(provider_operation) THEN provider_operation ELSE '{}' END,'$.videoSubmissionUncertainAt'),?)),updated_at=UTC_TIMESTAMP() WHERE id=? AND status='submitting' AND provider_job_id IS NULL AND refunded_at IS NULL",[Date.now(),job.id]);
        return;
      }
      const fallback = (videoEditOptions(job) || isLongH3Duration(job.duration)) && [409, 502].includes(error.statusCode) &&
        error.message.endsWith('Credits were refunded.') ? error.message : undefined;
      await refundGeneration(job.id, 'submit_error', submissionFailureMessage(error, 'video', fallback), null, {diagnostic:errorDetails(error)});
    }
  }
}

module.exports = { GenerationWorker };

function videoEditOptions(job) {
  let options;
  try { options = JSON.parse(job.generation_options || '{}'); } catch { return null; }
  const id = options?.videoTool;
  if (options?.studio !== 'video-tools' || !Object.hasOwn(VIDEO_TOOLS, id)) return null;
  return {
    tool: id, replacement: VIDEO_TOOLS[id].replacement,
    motionStart: options.motionStart, preserveAudio: options.preserveAudio,
  };
}

function vgenvOperation(job) {
  try { return JSON.parse(job.provider_operation || '{}') || {}; } catch { return {}; }
}



