const customerApiStore = require('./customer_api_store.js');
const { hideVendors } = require('./vendor_names.js');
const crypto = require('node:crypto');
const { getPool } = require('./db.js');
const { logActivity } = require('./activity_log.js');
const { getPlanProfile } = require('./plans.js');
const { getImageCost, validateImageAspectRatio } = require('./image_pricing.js');
const { roundCredits, roundYuanCredits, applyPriceRate, priceRate } = require('./billing.js');
const { THUMB_WIDTH } = require('./image_thumbnails.js');
const { configuredStorage, offloadBlob, removeBlobs } = require('./object_storage.js');

function serializeImageGeneration(row) {
  let savedOptions;
  try { savedOptions = JSON.parse(row.generation_options || '{}'); } catch {}
  const context=require('./character_context').savedCharacterContext(savedOptions);
  let quality = null;
  if (row.provider === 'smartaipi') quality = row.image_quality || 'medium';
  if (['vercel', 'argolink', 'api888', 'falimg', 'openpix', 'lumenon'].includes(row.provider)) quality = row.image_quality || null;
  // Older fal image jobs saved the selected quality only in the provider quote.
  if (row.provider === 'falimg' && !quality) quality = savedOptions?.quality || null;
  return {
    id: row.id,
    media_type: 'image',
    mode: row.mode,
    model: row.model,
    aspect_ratio: row.aspect_ratio,
    imageSize: savedOptions?.imageSize || null,
    quality,
    prompt: context?.prompt ?? row.prompt,
    ...(context ? {character_context:context} : {}),
    status: row.status,
    credits_cost: Number(row.credits_cost),
    error_message: hideVendors(row.error_message),
    created_at: row.created_at,
    submitted_at: row.submitted_at,
    started_at: row.started_at,
    completed_at: row.completed_at,
    refunded_at: row.refunded_at,
    has_image: Boolean(row.output_url),
    image_url: row.output_url ? '/api/image-generations/' + row.id + '/media' : null,
    thumbnail_url: row.output_url ? '/api/image-generations/' + row.id + '/thumbnail?w=' + THUMB_WIDTH : null,
  };
}

async function createImageGenerationForUser(userId, input, options = {}) {
  const offloaded = [];
  const prompt = String(input.prompt || '').trim();
  const model = String(input.model || '');
  const aspectRatio = String(input.aspectRatio || input.aspect_ratio || '');
  const images = Array.isArray(input.images) ? input.images : [];

  if (!prompt) {
    const error = new Error('Prompt is required.');
    error.statusCode = 400;
    throw error;
  }
  if (prompt.length > 50000) {
    const error = new Error('Prompt is too long.');
    error.statusCode = 400;
    throw error;
  }
  if (options.dynamicModel) {
    const imageCapability=options.referenceCapabilities?.image || {};
    const supported=imageCapability.supported===true || Number(imageCapability.max||0)>0;
    const max=Math.max(0,Number(imageCapability.max||0));
    const min=Math.max(0,Number(imageCapability.min||0));
    if(images.length && !supported){
      const error=new Error('This image model does not accept reference images.');
      error.statusCode=400;
      throw error;
    }
    if(max>0 && images.length>max){
      const error=new Error('This image model accepts at most '+max+' reference image'+(max===1?'':'s')+'.');
      error.statusCode=400;
      throw error;
    }
    if(min>0 && images.length<min){
      const error=new Error('This image model requires at least '+min+' reference image'+(min===1?'':'s')+'.');
      error.statusCode=400;
      throw error;
    }
    require('./reference_limits').validateReferenceFiles(options.referenceCapabilities,{images});
  } else if (images.length > 6) {
    const error = new Error('A maximum of 6 reference images is allowed.');
    error.statusCode = 400;
    throw error;
  }

  if (options.dynamicModel) {
    if (!aspectRatio || aspectRatio.length > 30) {
      const error = new Error('Unsupported image aspect ratio.');
      error.statusCode = 400;
      throw error;
    }
  } else {
    validateImageAspectRatio(aspectRatio);
  }
  const dynamicCost = Number(options.costOverride);
  const hasDynamicCost = Number.isFinite(dynamicCost) && dynamicCost >= 0;
  let cost = hasDynamicCost ? (options.provider==='api888'?roundYuanCredits(dynamicCost):roundCredits(dynamicCost)) : getImageCost(model);
  const imageQuality = options.imageQuality || null;
  if (imageQuality !== null && !['low','medium','high'].includes(imageQuality)) {
    throw Object.assign(new Error('Unsupported image quality.'), { statusCode: 400 });
  }
  const provider = String(options.provider || 'atlascloud').slice(0, 40);
  const providerCost = Number(options.providerCost);
  const providerCostValue = Number.isFinite(providerCost) && providerCost >= 0 ? providerCost : null;
  const providerCostUnit = providerCostValue == null ? null : String(options.providerCostUnit || 'credits').slice(0, 20);
  const id = crypto.randomUUID();
  const mode = images.length ? 'reference-to-image' : 'text-to-image';

  const db = getPool();
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [users] = await conn.execute(
      'SELECT id, credits, status, plan_code, price_rate FROM users WHERE id=? FOR UPDATE',
      [userId],
    );
    const user = users[0];
    if (!user || user.status !== 'active') {
      const error = new Error('User account is unavailable.');
      error.statusCode = 403;
      throw error;
    }
    const apiReplay = await customerApiStore.beginRequest(conn, userId, options.apiRequest);
    if (apiReplay) {
      await conn.commit();
      return serializeImageGeneration(apiReplay);
    }
    cost = applyPriceRate(cost, priceRate(user));
    if (Number(user.credits) < cost) {
      const error = new Error('Not enough credits.');
      error.statusCode = 402;
      throw error;
    }

    const planProfile = getPlanProfile(user.plan_code);
    const [[activeRow]] = await conn.execute(
      "SELECT COUNT(*) AS total FROM generations WHERE user_id=? AND status IN ('queued','submitting','submitted','processing')",
      [userId],
    );
    if (Number(activeRow?.total || 0) >= planProfile.concurrency) {
      const error = new Error(
        planProfile.code
          ? planProfile.name + ' allows up to ' + planProfile.concurrency + ' simultaneous generations.'
          : 'Choose a plan to run more than one generation at a time.'
      );
      error.statusCode = 429;
      throw error;
    }

    const characterContext=require('./character_context').normalizeCharacterContext(input.characterContext,prompt,images.length);
    const generationOptions=characterContext?{...options.generationOptions,characterContext}:options.generationOptions;
    await conn.execute(
      `INSERT INTO generations
       (id,user_id,provider,media_type,queue_priority,mode,model,duration,aspect_ratio,prompt,status,credits_cost,provider_cost,provider_cost_unit,image_quality,generation_options)
       VALUES (?,?,?,'image',?,?,?,0,?,?,'queued',?,?,?,?,?)`,
      [
        id, userId, provider, planProfile.queuePriority, mode, model, aspectRatio,
        prompt, cost, providerCostValue, providerCostUnit, imageQuality,
        generationOptions?JSON.stringify(generationOptions):null,
      ],
    );

    const store = images.length ? await configuredStorage() : null;
    for (let i = 0; i < images.length; i += 1) {
      const image = images[i];
      // Cloud storage when enabled; the BLOB then keeps only a tag.
      const data = await offloadBlob('refs/' + id, image.data, image.mimeType, { store });
      if (data !== image.data) offloaded.push(data);
      await conn.execute(
        `INSERT INTO generation_images
         (generation_id,position_index,filename,mime_type,image_data)
         VALUES (?,?,?,?,?)`,
        [id, i, image.filename, image.mimeType, data],
      );
    }

    await conn.execute('UPDATE users SET credits=credits-? WHERE id=?', [cost, userId]);
    await conn.execute(
      `INSERT INTO credit_transactions (user_id,generation_id,amount,type,note,generation_provider,generation_model,generation_media_type)
       VALUES (?, ?, ?, 'generation_debit', ?, ?, ?, 'image')`,
      [userId, id, -cost, 'Reserved for image generation', provider, model],
    );

    await customerApiStore.completeRequest(conn, userId, options.apiRequest, id);
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    await removeBlobs(offloaded).catch(() => {});
    throw error;
  } finally {
    conn.release();
  }

  logActivity({ category: 'generation', event: 'image.created', userId, generationId: id, provider,
    message: model + ' · ' + aspectRatio + (imageQuality ? ' · ' + imageQuality : '') + ' · ' + cost + ' credits',
    details: { mode, prompt: prompt.slice(0, 500), referenceImages: images.length, options: options.generationOptions ? { ...options.generationOptions, model: options.generationOptions.model?.providerModelId } : null } });
  const [rows] = await db.execute('SELECT * FROM generations WHERE id=?', [id]);
  return serializeImageGeneration(rows[0]);
}

async function listUserImageGenerations(userId, limit = 60) {
  const db = getPool();
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 60));
  const [rows] = await db.query(
    "SELECT * FROM generations WHERE user_id=? AND media_type='image' ORDER BY created_at DESC LIMIT " + safeLimit,
    [userId],
  );
  const generations = rows.map(serializeImageGeneration);
  // Reference metadata (no image bytes) lets "Reuse prompt" restore references
  // without another request.
  const referenced = generations.filter(g => g.mode === 'reference-to-image').map(g => g.id);
  if (referenced.length) {
    const [refs] = await db.query(
      `SELECT gi.id, gi.generation_id, gi.position_index, gi.filename, gi.mime_type, LENGTH(gi.image_data) AS byte_length
       FROM generation_images gi JOIN generations g ON g.id = gi.generation_id
       WHERE g.user_id = ? AND gi.generation_id IN (?)
       ORDER BY gi.position_index ASC, gi.id ASC`,
      [userId, referenced],
    );
    const byGeneration = new Map();
    for (const ref of refs) {
      if (!byGeneration.has(ref.generation_id)) byGeneration.set(ref.generation_id, []);
      byGeneration.get(ref.generation_id).push({
        id: Number(ref.id),
        position: Number(ref.position_index),
        filename: ref.filename,
        mime_type: ref.mime_type,
        byte_length: Number(ref.byte_length || 0),
        url: '/api/generations/' + ref.generation_id + '/reference-images/' + ref.id,
      });
    }
    for (const g of generations) if (g.mode === 'reference-to-image') g.reference_images = byGeneration.get(g.id) || [];
  }
  return generations;
}

async function getUserImageGeneration(userId, id) {
  const db = getPool();
  const [rows] = await db.execute(
    "SELECT * FROM generations WHERE id=? AND user_id=? AND media_type='image' LIMIT 1",
    [id, userId],
  );
  return rows[0] || null;
}

async function deleteUserImageGeneration(userId, generationId, { verify } = {}) {
  const db = getPool();
  const conn = await db.getConnection();
  let offloadedTags = [];
  try {
    await conn.beginTransaction();
    const [rows] = await conn.execute(
      "SELECT id,status FROM generations WHERE id=? AND user_id=? AND media_type='image' FOR UPDATE",
      [generationId, userId],
    );
    const row = rows[0];
    if (!row) {
      const error = new Error('Image generation not found.');
      error.statusCode = 404;
      throw error;
    }
    if (!['completed','failed','submit_error'].includes(String(row.status))) {
      const error = new Error('This image generation is still in progress and cannot be deleted yet.');
      error.statusCode = 409;
      throw error;
    }

    if (verify) await verify(conn, generationId);

    await require('./credit_attribution.js').detachGenerationCredits(conn,generationId,userId);
    const [tagRows] = await conn.execute('SELECT image_data AS data FROM generation_images WHERE generation_id=? AND LENGTH(image_data)<512 UNION ALL SELECT image_data FROM generation_image_outputs WHERE generation_id=? AND LENGTH(image_data)<512 UNION ALL SELECT media_data FROM generation_media WHERE generation_id=? AND LENGTH(media_data)<512', [generationId, generationId, generationId]);
    offloadedTags = tagRows.map(r => r.data);
    await conn.execute('DELETE FROM generation_images WHERE generation_id=?', [generationId]);
    await conn.execute('DELETE FROM generation_media WHERE generation_id=?', [generationId]);
    // Explicit cleanup also works for legacy installs without foreign keys.
    await conn.execute('DELETE FROM generation_image_thumbnails WHERE generation_id=?', [generationId]);
    await conn.execute('DELETE FROM generation_image_outputs WHERE generation_id=?', [generationId]);
    await conn.execute(
      "DELETE FROM generations WHERE id=? AND user_id=? AND media_type='image'",
      [generationId, userId],
    );
    await conn.commit();
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
  await removeBlobs(offloadedTags).catch(() => {});
  return true;
}

module.exports = {
  serializeImageGeneration,
  createImageGenerationForUser,
  listUserImageGenerations,
  getUserImageGeneration,
  deleteUserImageGeneration,
};

