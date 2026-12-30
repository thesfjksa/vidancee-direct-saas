const { getPool } = require('./db.js');
const { argoMediaModels } = require('./argolink_models.js');
const { api888MediaModels, isListedApi888Model, LISTED_API888_MODELS } = require('./api888_models.js');
const { hideApi888Name } = require('./vendor_names.js');
const { higgsfieldMediaModels, higgsfieldReferenceCapabilities } = require('./higgsfield_models.js');
const { sluiceMediaModels } = require('./sluice_models.js');
const { vidanceeMediaModels, vidanceeReferenceCapabilities } = require('./vidancee_models.js');
const { modelFamily } = require('./model_families.js');
const { modelReady, normalizePriceOverride, mediaModels, quoteGateway, publishedImageTiers, applyModelFixups, promptLimit } = require('./vercel_models.js');
const LISTED_API888_VIDEO_SQL = " AND media_type='video' AND CAST(provider_model_id AS BINARY) IN ("+LISTED_API888_MODELS.map(()=>'?').join(',')+")";

function safeJson(value, fallback = {}) {
  if (!value) return fallback;
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function humanizeModelId(value) {
  return String(value || '')
    .replace(/^hf[_:-]?/i, '')
    .replace(/[\/_:.+-]+/g, ' ')
    .replace(/\b(ai|api)\b/gi, m => m.toUpperCase())
    .replace(/\b\w/g, m => m.toUpperCase())
    .replace(/\s+/g, ' ')
    .trim() || 'AI Model';
}

function slug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90);
}

function canonicalPublicModelId(providerModelId, label = '', mediaType = 'video') {
  const base = slug(providerModelId || label);
  // Reuse existing public IDs only for the plain/base product. Variants keep
  // distinct neutral IDs so a provider catalog with Fast/Pro/etc. does not
  // collapse multiple sellable models into one customer option.
  if (/^(?:bytedance_)?seedance_2_5$/.test(base)) return 'seedance_2.5';
  if (/^(?:bytedance_)?seedance_2_0_(?:fast|mini)$/.test(base)) return 'seedance_2.0_fast';
  if (/^(?:minimax_)?(?:h3|hailuo_?3)$/.test(base)) return 'minimax_h3';
  return 'ai_' + (base || mediaType + '_model');
}

function normalizeNumberList(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out.sort((a, b) => a - b);
}

function normalizeStringList(values) {
  const seen = new Set();
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const s = String(value == null ? '' : value).trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function normalizeDiscoveredModel(model) {
  const mediaType = model.mediaType === 'image' ? 'image' : 'video';
  const providerModelId = String(model.providerModelId || '').trim();
  if (!providerModelId) throw new Error('providerModelId is required.');
  const label = String(model.label || humanizeModelId(providerModelId)).trim().slice(0, 191);
  const options = {
    ...(model.options && typeof model.options === 'object' ? model.options : {}),
    durations: normalizeNumberList(model.options?.durations),
    resolutions: normalizeStringList(model.options?.resolutions),
    aspectRatios: normalizeStringList(model.options?.aspectRatios),
  };
  return {
    providerModelId: providerModelId.slice(0, 191),
    publicModelId: String(model.publicModelId || canonicalPublicModelId(providerModelId, label, mediaType)).slice(0, 100),
    label,
    mediaType,
    toolName: String(model.toolName || '').slice(0, 191),
    inputSchema: JSON.stringify(model.inputSchema || {}),
    optionsJson: JSON.stringify(options),
  };
}

async function syncProviderModels(provider, discoveredModels, connection = null, { preserveExisting = false } = {}) {
  const models = Array.isArray(discoveredModels) ? discoveredModels : [];
  const normalized = models.filter(model=>provider!=='api888'||(model.mediaType==='video'&&isListedApi888Model(model.providerModelId)))
    .map(normalizeDiscoveredModel);
  const conn = connection || await getPool().getConnection();
  try {
    if (!connection) await conn.beginTransaction();
    if (!preserveExisting) await conn.execute('UPDATE provider_models SET available=0 WHERE provider=?', [provider]);

    for (const model of normalized) {
      await conn.execute(
        `INSERT INTO provider_models
          (provider,provider_model_id,public_model_id,label,media_type,tool_name,input_schema,options_json,enabled,available,last_seen_at)
         VALUES (?,?,?,?,?,?,?,?,?,1,UTC_TIMESTAMP())
         ON DUPLICATE KEY UPDATE
           public_model_id=VALUES(public_model_id),
           label=VALUES(label),
           tool_name=VALUES(tool_name),
           input_schema=VALUES(input_schema),
           options_json=VALUES(options_json),
           available=1,
           last_seen_at=UTC_TIMESTAMP(),
           updated_at=UTC_TIMESTAMP()`,
        [
          String(provider),
          model.providerModelId,
          model.publicModelId,
          model.label,
          model.mediaType,
          model.toolName,
          model.inputSchema,
          model.optionsJson,
          // WXKSAI / Dope is explicitly Admin opt-in. Insert disabled
          // atomically so newly discovered models cannot briefly be offered
          // to paying customers between the import and post-import review.
          // The owner has approved New models as default-on; later Admin
          // switches are preserved by the duplicate-key update above.
          provider==='wxksai'?0:1,
        ],
      );
    }

    if (!connection) await conn.commit();
  } catch (error) {
    if (!connection) await conn.rollback();
    throw error;
  } finally {
    if (!connection) conn.release();
  }

  return listProviderModels(provider, { db: connection || getPool() });
}

const positiveNumber=value=>Number.isFinite(Number(value))&&Number(value)>0;
// Sources whose models are priced locally from a USD catalog (quoteGateway).
const PRICED_SOURCES=['vercel','argolink','higgsfield','sluice','vidancee','api888','falimg','longai','wxksai','puream','huiqu','openpix','omnibiu','eveapis'];
const { customerModelId, storedModelId, customerModelLabel } = require('./dope_brand.js');
const { customerNewModelId, storedNewModelId, customerNewLabel } = require('./new_brand.js');
const { isRetiredModel } = require('./retired_models.js');
const isPricedSource=provider=>PRICED_SOURCES.includes(provider);

// Higgsfield rows take their endpoints and reference rules from the current code.
function higgsfieldFields(options) {
  const referenceCapabilities=higgsfieldReferenceCapabilities();
  return {higgsfield:higgsfieldMediaModels()[0].options.higgsfield,referenceCapabilities,mediaRoles:referenceCapabilities.image.roles};
}

function serializeProviderModel(row, { includeInternal = true } = {}) {
  const options = safeJson(row.options_json, {});
  const base = {
    id: Number(row.id),
    publicModelId: row.public_model_id,
    label: row.provider === 'wxksai' ? customerModelLabel(row.label) : row.label,
    mediaType: row.media_type,
    enabled: Boolean(row.enabled),
    available: Boolean(row.available),
    durations: normalizeNumberList(options.durations),
    resolutions: normalizeStringList(options.resolutions),
    aspectRatios: normalizeStringList(options.aspectRatios),
    defaultDuration: Number.isFinite(Number(options.defaultDuration)) ? Number(options.defaultDuration) : null,
    defaultResolution: options.defaultResolution ? String(options.defaultResolution) : null,
    defaultAspectRatio: options.defaultAspectRatio ? String(options.defaultAspectRatio) : null,
    tools: Array.isArray(options.tools) ? options.tools : [],
    mediaRoles: Array.isArray(options.mediaRoles) ? options.mediaRoles : [],
    modes: Array.isArray(options.modes) ? options.modes : [],
    defaultMode: options.defaultMode ? String(options.defaultMode) : null,
    referenceCapabilities: options.referenceCapabilities && typeof options.referenceCapabilities === 'object'
      ? options.referenceCapabilities
      : {},
    catalogVerified: options.catalogVerified === true,
    lastSeenAt: row.last_seen_at,
    ...(isPricedSource(row.provider)?{
      adapterSupported:options.adapterSupported===true, setupReason:options.setupReason||'',
      gatewayType:options.gatewayType,pricing:options.pricing||{},priceOverride:safeJson(row.price_override,null),
      inputLimits:options.inputLimits||{},supportedOperations:options.supportedOperations||[],
      eligibility:options.eligibility||null,fps:options.fps||24,
      qualities:options.qualities||[],defaultQuality:options.defaultQuality,
      imageSizes:options.imageSizes||[],defaultImageSize:options.defaultImageSize,
      supportsAudio:options.supportsAudio===true,
    }:{}),
    ...(row.provider==='api888'?{api888:options.api888||{}}:{}),
    ...(row.provider==='wxksai'?{wxksai:options.wxksai||{}}:{}),
    ...(row.provider==='puream'?{puream:options.puream||{}}:{}),
    ...(row.provider==='eveapis'?{eveapis:options.eveapis||{}}:{}),
    ...(row.provider==='omnibiu'?{omnibiu:options.omnibiu||{}}:{}),
    ...(row.provider==='openpix'?{openpix:options.openpix||{}}:{}),
    ...(row.provider==='huiqu'?{huiqu:options.huiqu||{}}:{}),
    ...(row.provider==='falimg'?{falImage:options.falImage||{}}:{}),
    ...(row.provider==='argolink'?{argoFrame:options.argoFrame||'aspect_ratio',pixelSizes:options.pixelSizes||{},adaptiveFrames:options.adaptiveFrames===true}:{}),
    ...(row.provider==='higgsfield'?higgsfieldFields(options):{}),
    ...(row.provider==='sluice'?{sluice:options.sluice||{},referenceCapabilities:options.referenceCapabilities}:{}),
    ...(row.provider==='vidancee'?{vidancee:options.vidancee||{},referenceCapabilities:options.referenceCapabilities||vidanceeReferenceCapabilities(4)}:{}),
  };
  if (includeInternal) {
    base.provider = row.provider;
    base.providerModelId = row.provider_model_id;
    base.toolName = row.tool_name;
    base.inputSchema = safeJson(row.input_schema, {});
  }
  if(row.provider==='openpix'&&row.media_type==='video'&&require('./openpix_catalog').isMuse(row.provider_model_id)){
    base.adapterSupported=false;base.available=false;base.setupReason='Retired by administrator; existing jobs remain recoverable.';
  }
  if(row.provider==='openpix'&&row.media_type==='video'&&base.adapterSupported){
    const caps=require('./openpix_catalog').referenceCapabilities(row.provider_model_id);
    if(caps)base.referenceCapabilities=caps;
    if(row.provider_model_id==='kling-v4.0-flash'){
      // Apply the new selection contract immediately even to old synced rows.
      const spec=require('./openpix_catalog').contract(row.provider_model_id);
      base.durations=spec.durations;
      base.defaultDuration=spec.defaultDuration;
      base.aspectRatios=spec.aspectRatios;
      base.supportedOperations=['reference-to-video'];
      base.openpix={...base.openpix,...spec};
    }
  }
  if(row.provider==='openpix'&&row.provider_model_id==='MiniMax-H3'&&row.media_type==='video'&&base.adapterSupported){
    if(!require('./openpix_catalog').fixedH3Price(base)){
      base.adapterSupported=false;
      base.setupReason='MiniMax H3 requires verified per-video pricing. Refresh the OpenPix catalog.';
    }
    // The old synced row already contains the long-duration tiers. Prefer the
    // supported long pair immediately, without changing access or price data.
    const spec=require('./openpix_catalog').contract(row.provider_model_id);
    if(base.durations.includes(spec.defaultDuration)&&base.resolutions.includes(spec.defaultResolution)&&
      base.openpix?.resolutionDurations?.[spec.defaultResolution]?.includes(spec.defaultDuration)){
      base.defaultDuration=spec.defaultDuration;
      base.defaultResolution=spec.defaultResolution;
    }
  }
  if(row.provider==='openpix'&&[require('./openpix_catalog').FAST_LINE_D,require('./openpix_catalog').MINI_LINE_E].includes(row.provider_model_id)&&row.media_type==='video'&&base.adapterSupported){
    const {contract,fixedFastDPrice,fixedMiniEPrice,MINI_LINE_E,DISCOUNT_GROUP}=require('./openpix_catalog');
    const mini=row.provider_model_id===MINI_LINE_E;
    if(!(mini?fixedMiniEPrice(base)&&base.openpix?.group===DISCOUNT_GROUP:fixedFastDPrice(base))){
      base.adapterSupported=false;
      base.setupReason='Seedance 2.0 route requires verified per-video pricing and group. Refresh the OpenPix catalog.';
    }else{
      const spec=contract(row.provider_model_id);
      base.durations=spec.durations;
      base.resolutions=spec.resolutions;
      base.aspectRatios=spec.aspectRatios;
      base.defaultDuration=spec.defaultDuration;
      base.defaultResolution=spec.defaultResolution;
      base.defaultAspectRatio='16:9';
      base.supportedOperations=['text-to-video','reference-to-video'];
      base.supportsAudio=false;
      base.openpix={...base.openpix,...spec};
    }
  }
  if(row.provider==='openpix'&&row.provider_model_id==='seedance-2.5-line-h'&&row.media_type==='video'&&base.adapterSupported){
    const {contract,fixedFlashDPrice,SEEDANCE_GROUP}=require('./openpix_catalog');
    if(!fixedFlashDPrice(base)||base.openpix?.group!==SEEDANCE_GROUP){base.adapterSupported=false;base.setupReason='Flash D requires verified per-video pricing and Seedance group. Refresh OpenPix catalog.';}
    else{const spec=contract(row.provider_model_id);Object.assign(base,{durations:spec.durations,resolutions:spec.resolutions,aspectRatios:spec.aspectRatios,defaultDuration:30,defaultResolution:'720p',defaultAspectRatio:'16:9',supportedOperations:['text-to-video','reference-to-video'],supportsAudio:false,openpix:{...base.openpix,...spec}});}
  }
  if(row.provider==='vercel')applyModelFixups(base);
  if(row.provider==='wxksai' && row.media_type==='video' && base.adapterSupported) {
    // Existing imports were persisted as text-only. Apply the now-verified V1
    // reference contract on read, without requiring a risky DB re-import,
    // changing user permissions, source prices, or enabling any model.
    const { wxksaiReferenceCapabilities } = require('./wxksai_models.js');
    base.referenceCapabilities = wxksaiReferenceCapabilities(row.provider_model_id);
    base.mediaRoles = [
      ...base.referenceCapabilities.image.roles,
      ...base.referenceCapabilities.video.roles,
      ...base.referenceCapabilities.audio.roles,
    ];
    base.supportedOperations = ['text-to-video', 'reference-to-video'];
  }
  if(row.provider==='falimg'&&row.media_type==='image'&&base.enabled&&base.available){
    require('./fal_images.js').applySavedGptEdit(base,row.provider_model_id);
  }
  if(row.provider==='api888'){
    // Owner selected this exact, newly reviewed Story Studio image SKU.
    // Rehydrate an already account-visible/enabled imported row without
    // granting access to an absent, disabled or unavailable model.
    if(row.provider_model_id==='gpt-image-2.6'&&row.media_type==='image'&&
      base.enabled&&base.available&&!base.adapterSupported){
      const reviewed=api888MediaModels({data:[{id:'gpt-image-2.6',type:'image'}]})[0];
      if(reviewed?.options.adapterSupported){Object.assign(base,reviewed.options);base.label=reviewed.label;}
    }
    // The catalog table is a historical/account-scoped snapshot. Shipping a new
    // verified 888API input mapping must not require the administrator to write
    // to MySQL just to expose audio/video upload controls. In particular,
    // Hostinger can suspend writes when its database crosses the disk quota.
    // Rehydrate ONLY already-supported, currently-present model rows using
    // the current audited local request contract. Never change row.enabled,
    // row.available, account access, provider price, or unsupported models.
    if(base.adapterSupported&&(row.media_type==='video'||row.media_type==='image')){
      const latest=api888MediaModels({data:[{id:row.provider_model_id,type:row.media_type}]})[0];
      // A model the current code no longer supports stops being offered.
      if(latest&&latest.options.adapterSupported===false){
        base.adapterSupported=false;
        base.setupReason=latest.options.setupReason||'This 888API model is temporarily unavailable.';
      }
      // Names and image ratios also follow the current code, not the import.
      if(latest?.options.adapterSupported&&latest.mediaType===row.media_type){
        base.label=latest.label;
        base.aspectRatios=latest.options.aspectRatios;
        base.defaultAspectRatio=latest.options.defaultAspectRatio;
      }
      if(latest?.options.adapterSupported&&latest.mediaType==='video'){
        const latestOptions=latest.options;
        base.referenceCapabilities=latestOptions.referenceCapabilities;
        base.mediaRoles=latestOptions.mediaRoles;
        base.aspectRatios=latestOptions.aspectRatios;
        base.defaultAspectRatio=latestOptions.defaultAspectRatio;
        base.supportedOperations=latestOptions.supportedOperations;
        base.api888={...base.api888,
          imageField:latestOptions.api888.imageField,
          videoField:latestOptions.api888.videoField,
          audioField:latestOptions.api888.audioField,
          ...(require('./api888_mini_wool').isMiniWool(row.provider_model_id)?{secondsField:latestOptions.api888.secondsField}:{})};
        if(require('./api888_mini_wool').isMiniWool(row.provider_model_id)||require('./api888_reviewed_references').spec(row.provider_model_id))base.inputLimits=latestOptions.inputLimits;
        if(require('./api888_reviewed_references').spec(row.provider_model_id)?.needsLivePrice&&base.api888.priceSource!=='888api-public-default'){
          for(const kind of ['video','audio'])base.referenceCapabilities[kind]={supported:false,max:0,min:0,roles:[]};
          base.referenceCapabilities.totalMax=base.referenceCapabilities.image.max;
          base.mediaRoles=base.referenceCapabilities.image.roles;
        }
      }
    }
    base.ready=Boolean(base.adapterSupported&&base.api888.sourceCny>0);
    if(!base.ready&&!base.setupReason)base.setupReason='888API model requires a verified contract and price.';
    return base;
  }
  if(isPricedSource(row.provider)){base.ready=modelReady(base);if(!base.ready&&!base.setupReason)base.setupReason='Configure USD pricing or account eligibility before generation.';}
  // Token-billed GPT Image models are priced from OpenAI's published per-image table.
  if(row.provider==='vercel'&&!base.priceOverride&&!positiveNumber(base.pricing?.image)&&!(base.pricing?.image_dimension_quality_pricing||[]).length&&publishedImageTiers(base.providerModelId).length)base.publishedPrices=true;
  return base;
}

async function listProviderModels(provider, { mediaType = '', enabledOnly = false, availableOnly = false, db = getPool() } = {}) {
  const clauses = ['provider=?'];
  const params = [String(provider)];
  if (mediaType === 'video' || mediaType === 'image') {
    clauses.push('media_type=?');
    params.push(mediaType);
  }
  if (enabledOnly) clauses.push('enabled=1');
  if (availableOnly) clauses.push('available=1');
  const [rows] = await db.query(
    `SELECT * FROM provider_models WHERE ${clauses.join(' AND ')} ORDER BY media_type, label, id`,
    params,
  );
  return rows.filter(row=>(provider!=='api888'||isListedApi888Model(row.provider_model_id))&&
    (provider!=='eveapis'||require('./eveapis_models').isListedEveModel(row.provider_model_id)))
    .map(row => serializeProviderModel(row));
}

async function getProviderModelByPublicId(provider, publicModelId, mediaType, { allowRetired = false } = {}) {
  const db = getPool();
  const api888=provider==='api888';
  const [rows] = await db.execute(
    `SELECT * FROM provider_models
     WHERE provider=? AND public_model_id=? AND media_type=? AND enabled=1 AND available=1${api888?LISTED_API888_VIDEO_SQL:''}
     ORDER BY updated_at DESC LIMIT 1`,
    [String(provider), provider === 'wxksai' ? storedModelId(publicModelId) : provider==='puream' ? storedNewModelId(String(publicModelId)) : String(publicModelId), String(mediaType), ...(api888?LISTED_API888_MODELS:[])],
  );
  const row=rows[0];
  if(api888&&(!row||row.media_type!=='video'||!isListedApi888Model(row.provider_model_id)))return null;
  const found=row ? serializeProviderModel(row) : null;
  return found && (allowRetired || !isRetiredModel(found)) ? found : null;
}

async function quarantineProviderUtilityModels(provider) {
  const models = await listProviderModels(provider);
  const bad = models.filter(model => {
    const hay = [
      model?.providerModelId,
      model?.label,
      model?.toolName,
    ].filter(Boolean).join(' ').toLowerCase();
    return /\b(analysis|analy[sz]e|predictor|virality|preset|presets|action|actions|jobs?|history|balance|credits?|status|workflow|template|templates)\b/.test(hay)
      && !/\b(seedance|kling|veo|sora|wan|hailuo|minimax|grok|omni|nano banana|seedream|flux|recraft|ideogram|gpt image|imagen|soul|qwen|pixverse|runway|luma|pika)\b/.test(hay.replace(/[._/-]+/g, ' '));
  });
  if (!bad.length) return 0;

  const db = getPool();
  for (const model of bad) {
    await db.execute(
      'UPDATE provider_models SET available=0, updated_at=UTC_TIMESTAMP() WHERE id=? AND provider=?',
      [Number(model.id), String(provider)],
    );
  }
  return bad.length;
}

async function setProviderModelEnabled(provider, id, enabled) {
  const db = getPool();
  const api888=provider==='api888';
  const [result] = await db.execute(
    'UPDATE provider_models SET enabled=?, updated_at=UTC_TIMESTAMP() WHERE id=? AND provider=?'+(api888?LISTED_API888_VIDEO_SQL:''),
    [enabled ? 1 : 0, Number(id), String(provider), ...(api888?LISTED_API888_MODELS:[])],
  );
  if (!result.affectedRows) {
    const error = new Error('Provider model not found.');
    error.statusCode = 404;
    throw error;
  }
  const [rows] = await db.execute('SELECT * FROM provider_models WHERE id=? AND provider=? LIMIT 1', [Number(id), String(provider)]);
  return serializeProviderModel(rows[0]);
}

function isPlausibleCustomerModel(model) {
  if (model?.catalogVerified === true) return true;

  const hay = [
    model?.providerModelId,
    model?.publicModelId,
    model?.label,
  ].filter(Boolean).join(' ').toLowerCase().replace(/[._/-]+/g, ' ');

  const knownFamily = /\b(seedance|kling|veo|sora|wan|hailuo|minimax|grok|omni flash|nano banana|seedream|flux|recraft|ideogram|gpt image|imagen|soul|qwen|pixverse|runway|luma|pika)\b/.test(hay);
  if (knownFamily) return true;

  // Never surface MCP workflow/utility tools as sellable creative models.
  if (/\b(analysis|predictor|virality|preset|presets|action|actions|jobs?|history|balance|credits?|status|workflow|template|templates)\b/.test(hay)) {
    return false;
  }

  return false;
}

function normalizedReferenceCapabilities(model) {
  const raw = model.referenceCapabilities && typeof model.referenceCapabilities === 'object'
    ? model.referenceCapabilities
    : {};
  const roles = Array.isArray(model.mediaRoles) ? model.mediaRoles.map(String) : [];

  const imageRoles = roles.filter(role => ['image','image_references','input_images','start_image','end_image','reference_image'].includes(role));
  const videoRoles = roles.filter(role => ['video','video_references','input_videos','reference_video'].includes(role));
  const audioRoles = roles.filter(role => ['audio','audio_references','input_audio','reference_audio'].includes(role));

  const normalizeKind = (kind, inferredRoles) => {
    const source = raw[kind] && typeof raw[kind] === 'object' ? raw[kind] : {};
    const kindRoles = Array.isArray(source.roles) && source.roles.length
      ? source.roles.map(String)
      : inferredRoles;
    const max = Math.max(0, Number(source.max || 0));
    const min = Math.max(0, Number(source.min || 0));
    const requiredRoles = Array.isArray(source.requiredRoles) ? source.requiredRoles.map(String) : [];
    return {
      supported: source.supported === true || kindRoles.length > 0 || max > 0,
      max,
      min,
      roles: [...new Set(kindRoles)],
      requiredRoles: [...new Set(requiredRoles)],
      ...(source.maxBytes?{maxBytes:source.maxBytes}:{}),
      ...(source.formats?{formats:source.formats}:{}),
      ...(source.needsImage?{needsImage:true}:{}),
      ...(source.minSeconds?{minSeconds:source.minSeconds}:{}),
      ...(source.maxSeconds?{maxSeconds:source.maxSeconds}:{}),
      ...(source.maxTotalSeconds?{maxTotalSeconds:source.maxTotalSeconds}:{}),
    };
  };

  const image = normalizeKind('image', imageRoles);
  const video = normalizeKind('video', videoRoles);
  const audio = normalizeKind('audio', audioRoles);
  const totalMax = Math.max(0, Number(raw.totalMax || 0));

  return {
    textOnly: Boolean(raw.textOnly) || (!image.supported && !video.supported && !audio.supported),
    totalMax,
    ...(raw.videoAudioMax>0?{videoAudioMax:Number(raw.videoAudioMax)}:{}),
    image,
    video,
    audio,
  };
}

// 888API's yuan rate (per second or per request) in customer credits.
function api888RateCredits(model) {
  const { CREDITS_PER_CNY, roundCredits } = require('./billing.js');
  const cny = Number(model.api888?.sourceCny);
  return cny > 0 ? roundCredits(cny * CREDITS_PER_CNY) : null;
}

function publicVideoModel(model) {
  // These providers bill every output second, but unlike 888API their public
  // catalog did not identify that fact. Let the picker quote the cheapest
  // supported base resolution instead of mislabeling a per-second model as
  // fixed-price. Per-clip price tables always take precedence.
  const pricing=model.pricing||{};
  const secondPriced=model.provider!=='api888'&&(
    model.wxksai?.pricingMode==='second'||
    Boolean(model.priceOverride?.perSecond)||
    (Array.isArray(pricing.video_duration_pricing)&&
      pricing.video_duration_pricing.some(row=>Number(row.cost_per_second)>0)&&
      !pricing.video_duration_prices?.length)
  );
  // Only advertise a constant price when the catalog explicitly supplies a
  // flat clip price for every allowed duration. Do not infer flat pricing
  // from identical quotes at merely two sample durations.
  const clipTiers=Array.isArray(pricing.video_duration_prices)?pricing.video_duration_prices:[];
  const constantClipPrice=!secondPriced&&clipTiers.length>0&&model.durations.length>0&&
    model.durations.every(seconds=>clipTiers.some(t=>Number(t.duration)===Number(seconds)))&&
    clipTiers.every(t=>Number(t.cost)>0&&Math.abs(Number(t.cost)-Number(clipTiers[0].cost))<1e-9);
  const durations = model.durations.length ? model.durations : [0];
  const durationEntries = durations.map(seconds => ({
    seconds,
    label: seconds > 0 ? seconds + ' sec' : 'Default',
    cost: null,
  }));

  const resolutions = model.resolutions.map(resolution => ({
    id: resolution,
    label: resolution,
    durations: model.openpix?.resolutionDurations?.[resolution] ? durationEntries.filter(d=>model.openpix.resolutionDurations[resolution].includes(d.seconds)) : model.puream?.tiers?.[resolution] ? durationEntries.filter(d=>model.puream.tiers[resolution].durations.includes(d.seconds)) : durationEntries,
  }));

  return {
    id: model.provider === 'wxksai' ? customerModelId(model.publicModelId) : model.provider==='puream' ? customerNewModelId(model.publicModelId) : model.publicModelId,
    label: model.provider === 'wxksai' ? customerModelLabel(model.label) : model.provider==='puream' ? customerNewLabel(model.label) : model.provider==='huiqu' ? model.label.replace(/ · Huiqu$/,'') : hideApi888Name(model.label),
    dynamicCost: true,
    defaultResolution: model.defaultResolution || (resolutions[0]?.id || null),
    resolutions,
    ...(model.referenceCapabilities?.image?.minPixels?{autoFitImages:true}:{}),
    durations: durationEntries,
    aspectRatios: model.aspectRatios,
    defaultAspectRatio: model.defaultAspectRatio || null,
    defaultDuration: model.defaultDuration || null,
    promptMaxChars: promptLimit(model),
    capabilities: normalizedReferenceCapabilities(model),
    ...(model.provider==='api888'?{
      billingMode:model.api888?.billing==='second'?'per_second':'per_request',
      billingRateCredits:api888RateCredits(model),
    }:{}),
    ...(secondPriced?{billingMode:'per_second'}:constantClipPrice?{billingMode:'per_request'}:{}),
    ...(model.eveapis?{billingMode:model.eveapis.billing==='seconds'?'per_second':'per_request'}:{}),
    ...(model.omnibiu?{billingMode:model.omnibiu.unit==='second'?'per_second':'per_request'}:{}),
    ...(model.puream?{billingMode:Object.values(model.puream.tiers).every(t=>t.unit==='successful_video')?'per_request':Object.values(model.puream.tiers).every(t=>t.unit==='second')?'per_second':undefined}:{}),
    ...(isPricedSource(model.provider)?{modes:model.modes,defaultMode:model.defaultMode,supportsAudio:model.supportsAudio}:{}),
    // A duration-specific clip price is still per video, not a per-second rate.
    billingCategory:model.provider==='api888'?(model.api888?.billing==='second'?'per_second':model.api888?.billing?'per_video':'unknown'):
      model.eveapis?(model.eveapis.billing==='seconds'?'per_second':model.eveapis.billing==='videos'?'per_video':'unknown'):
      model.omnibiu?(model.omnibiu.unit==='second'?'per_second':model.omnibiu.unit?'per_video':'unknown'):
      model.puream?(Object.values(model.puream.tiers).length&&Object.values(model.puream.tiers).every(t=>t.unit==='second')?'per_second':Object.values(model.puream.tiers).length&&Object.values(model.puream.tiers).every(t=>t.unit==='successful_video')?'per_video':'unknown'):
      secondPriced?'per_second':clipTiers.length&&clipTiers.every(t=>Number(t.cost)>0)?'per_video':'unknown',
  };
}

function publicImageModel(model) {
  return {
    id: model.publicModelId,
    label: hideApi888Name(model.label),
    cost: null,
    dynamicCost: true,
    aspectRatios: model.aspectRatios,
    defaultAspectRatio: model.defaultAspectRatio || null,
    promptMaxChars: promptLimit(model),
    capabilities: normalizedReferenceCapabilities(model),
    ...(model.provider==='api888'?{
      billingMode:'per_request',
      billingRateCredits:api888RateCredits(model),
    }:{}),
    ...(isPricedSource(model.provider)?{qualities:model.qualities,defaultQuality:model.defaultQuality,imageSizes:model.imageSizes,defaultImageSize:model.defaultImageSize}:{}),
  };
}

// Every AI Gateway image price is computed locally, so the page receives the
// full table up front and shows the cost instantly instead of asking the
// server on each change. Edit estimates add a "|reference" suffix. A missing key
// falls back to the /api/model-cost request.
function imageCostTable(model,creditsPerUsd) {
  const table={},estimates=[];
  const referencePricing=Boolean(model.pricing?.reference_image_dimension_quality_pricing?.length);
  for (const aspectRatio of model.aspectRatios||[]) {
    for (const quality of model.qualities?.length?model.qualities:['']) {
      for (const imageSize of model.imageSizes?.length?model.imageSizes:['']) {
        for (const previewHasReferences of referencePricing?[false,true]:[false]) {
          try {
            const quote=quoteGateway(model,{aspectRatio,quality:quality||undefined,imageSize:imageSize||undefined,previewHasReferences},creditsPerUsd);
            const key=aspectRatio+'|'+quality+'|'+imageSize+(previewHasReferences?'|reference':'');
            if (Number.isFinite(Number(quote.cost))) {table[key]=Number(quote.cost);if(quote.isEstimate)estimates.push(key);}
          } catch {}
        }
      }
    }
  }
  return {costTable:table,costEstimates:estimates,...(referencePricing?{referencePricing}: {})};
}

// One entry per model: models already in the list keep their place and later
// copies of the same model (see model_families.js) are left out.
function addMissingImageModels(list, extra) {
  const key = model => modelFamily(model?.label);
  const taken = new Set(list.map(key));
  return [...list, ...extra.filter(model => !taken.has(key(model)))];
}

// transform (optional) adjusts each model before it is published, e.g. the
// 720p/1080p view of ArgoLink video models.
async function publicProviderCatalog(provider, { creditsPerUsd, transform } = {}) {
  const models = (await listProviderModels(provider, { enabledOnly: true, availableOnly: true }))
    .filter(model=>provider!=='api888'||model.mediaType==='video')
    .filter(isPlausibleCustomerModel).filter(model=>!isRetiredModel(model))
    .filter(model=>!isPricedSource(provider)||model.ready)
    .map(model => transform ? transform(model) : model).filter(model => model.mediaType !== 'video' || model.resolutions.length);
  const withCosts = model => provider==='api888' ? publicImageModel(model) : isPricedSource(provider) && creditsPerUsd
    ? { ...publicImageModel(model), ...imageCostTable(model,creditsPerUsd) } : publicImageModel(model);
  return {
    video: models.filter(model => model.mediaType === 'video').map(publicVideoModel),
    image: models.filter(model => model.mediaType === 'image').map(withCosts),
  };
}

async function setGatewayPrice(id,value) {
  const db=getPool();
  const [rows]=await db.execute("SELECT * FROM provider_models WHERE id=? AND provider='vercel' LIMIT 1",[Number(id)]);
  if(!rows[0])throw Object.assign(new Error('Provider model not found.'),{statusCode:404});
  const price=normalizePriceOverride(value,rows[0].media_type);
  await db.execute("UPDATE provider_models SET price_override=?,updated_at=UTC_TIMESTAMP() WHERE id=? AND provider='vercel'",[price?JSON.stringify(price):null,Number(id)]);
  const [updated]=await db.execute("SELECT * FROM provider_models WHERE id=? AND provider='vercel' LIMIT 1",[Number(id)]);
  return serializeProviderModel(updated[0]);
}

async function ensureGatewayCatalog() {
  const db=getPool();
  const conn=await db.getConnection();let locked=false;
  try {
    const [[lock]]=await conn.query("SELECT GET_LOCK('cmm_vercel_catalog_seed',10) AS acquired");
    locked=Number(lock?.acquired)===1;if(!locked)return;
    const [[count]]=await conn.query("SELECT COUNT(*) AS total FROM provider_models WHERE provider='vercel'");
    if(!Number(count.total))await syncProviderModels('vercel',mediaModels(require('./provider/vercel_catalog.json')));
  } finally {if(locked)await conn.query("SELECT RELEASE_LOCK('cmm_vercel_catalog_seed')");conn.release();}
}

// First start: ArgoLink's models come from the bundled catalog snapshot until
// an admin syncs the live catalog.
async function ensureArgoCatalog() {
  const db=getPool();
  const conn=await db.getConnection();let locked=false;
  try {
    const [[lock]]=await conn.query("SELECT GET_LOCK('cmm_argolink_catalog_seed',10) AS acquired");
    locked=Number(lock?.acquired)===1;if(!locked)return;
    const [[count]]=await conn.query("SELECT COUNT(*) AS total FROM provider_models WHERE provider='argolink'");
    if(!Number(count.total))await syncProviderModels('argolink',argoMediaModels(require('./provider/argolink_catalog.json')));
  } finally {if(locked)await conn.query("SELECT RELEASE_LOCK('cmm_argolink_catalog_seed')");conn.release();}
}

// First start: Higgsfield's Wan 3.0 is listed but stays hidden until an admin
// syncs its prices. Yotta Labs was replaced by Higgsfield; its model rows are
// switched off so they are never listed or started again.
async function ensureHiggsfieldCatalog() {
  const db=getPool();
  const conn=await db.getConnection();let locked=false;
  try {
    const [[lock]]=await conn.query("SELECT GET_LOCK('cmm_higgsfield_catalog_seed',10) AS acquired");
    locked=Number(lock?.acquired)===1;if(!locked)return;
    await conn.query("UPDATE provider_models SET enabled=0,available=0 WHERE provider='yotta' AND (enabled=1 OR available=1)");
    const [[count]]=await conn.query("SELECT COUNT(*) AS total FROM provider_models WHERE provider='higgsfield'");
    if(!Number(count.total)){
      // Customer Sources switches saved for the earlier Higgsfield connection do not apply to this one.
      await conn.query("DELETE FROM user_provider_access WHERE provider='higgsfield'");
      await syncProviderModels('higgsfield',higgsfieldMediaModels());
    }
  } finally {if(locked)await conn.query("SELECT RELEASE_LOCK('cmm_higgsfield_catalog_seed')");conn.release();}
}

// Sluice's catalogue is public: the live one is read on start (the bundled
// snapshot until it answers), and an admin can sync it again.
async function ensureSluiceCatalog(fetchCatalog) {
  let live=null;
  try{live=await fetchCatalog();}catch(error){console.error('Sluice catalogue unavailable; keeping the saved one:',error.message);}
  const db=getPool();
  const conn=await db.getConnection();let locked=false;
  try {
    const [[lock]]=await conn.query("SELECT GET_LOCK('cmm_sluice_catalog_seed',10) AS acquired");
    locked=Number(lock?.acquired)===1;if(!locked)return;
    if(live){await syncProviderModels('sluice',sluiceMediaModels(live));return;}
    const [[count]]=await conn.query("SELECT COUNT(*) AS total FROM provider_models WHERE provider='sluice'");
    if(!Number(count.total))await syncProviderModels('sluice',sluiceMediaModels(require('./provider/sluice_catalog.json')));
  } finally {if(locked)await conn.query("SELECT RELEASE_LOCK('cmm_sluice_catalog_seed')");conn.release();}
}

// Vidancee has no catalogue: its models and prices are in the code and
// are written on every start, so a price change ships with a deploy.
async function ensureVidanceeCatalog() {
  const db=getPool();
  const conn=await db.getConnection();let locked=false;
  try {
    const [[lock]]=await conn.query("SELECT GET_LOCK('cmm_vidancee_catalog_seed',10) AS acquired");
    locked=Number(lock?.acquired)===1;if(!locked)return;
    await syncProviderModels('vidancee',vidanceeMediaModels());
  } finally {if(locked)await conn.query("SELECT RELEASE_LOCK('cmm_vidancee_catalog_seed')");conn.release();}
}

async function ensureApi888Catalog(){
  const db=getPool();
  const [[count]]=await db.execute("SELECT COUNT(*) AS total FROM provider_models WHERE provider='api888'");
  if(!Number(count.total)){
    await syncProviderModels('api888',api888MediaModels());
    // Documentation is not proof of account access. Only a successful live
    // authenticated catalog sync may make a model available for sale.
    await db.execute("UPDATE provider_models SET available=0 WHERE provider='api888'");
  }
}

module.exports = {
  // Exported for regression tests: stale saved 888API rows must be blocked at read time.
  serializeProviderModel,
  publicVideoModel,
  ensureApi888Catalog,
  ensureSluiceCatalog,
  ensureVidanceeCatalog,
  ensureArgoCatalog,
  ensureHiggsfieldCatalog,
  isPricedSource,
  setGatewayPrice,
  ensureGatewayCatalog,
  safeJson,
  humanizeModelId,
  canonicalPublicModelId,
  syncProviderModels,
  listProviderModels,
  getProviderModelByPublicId,
  setProviderModelEnabled,
  quarantineProviderUtilityModels,
  publicProviderCatalog,
  addMissingImageModels,
};

