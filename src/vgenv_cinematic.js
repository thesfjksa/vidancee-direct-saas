'use strict';

const { getCost, validateAspectRatio, isLongH3Duration } = require('./pricing.js');
const { dimensionsFor, planUpscale, upscaleCredits } = require('./enhance.js');
const { quoteLongH3Video } = require('./vgenv_long_video.js');

const MODEL = 'minimax_h3_cinematic';
const SOURCE = '768p';
const TARGET = '1080p';

function isCinematicUpscale(model, resolution) {
  return model === MODEL && String(resolution || '').trim().toLowerCase() === TARGET;
}

function cinematicUpscaleAvailable(access, fal) {
  return Boolean(access?.fal && fal?.active && Number(fal.customerCreditsPerUsd) > 0);
}

function upscalePlan(duration, aspectRatio, creditsPerUsd) {
  const upscale = planUpscale({ ...dimensionsFor(SOURCE, aspectRatio), seconds: duration }, TARGET);
  return { upscale, credits: upscaleCredits(upscale, creditsPerUsd) };
}

function cinematicVideoView(model, creditsPerUsd) {
  if (model.id !== MODEL || !(creditsPerUsd > 0)) return model;
  const source = model.resolutions.find(resolution => resolution.id === SOURCE);
  return { ...model, resolutions: [...model.resolutions, {
    id: TARGET, label: '1080p (upscaled)', upscaled: true,
    durations: source.durations.map(entry => ({
      ...entry, cost: isLongH3Duration(entry.seconds) ? null : entry.cost + upscalePlan(entry.seconds, '16:9', creditsPerUsd).credits,
    })),
  }] };
}

async function quoteCinematicUpscale(input, creditsPerUsd, client) {
  const duration = Number(input.duration);
  const aspectRatio = String(input.aspectRatio || input.aspect_ratio || '');
  validateAspectRatio(aspectRatio);
  const sourceCost = getCost(MODEL, duration, SOURCE);
  const long = isLongH3Duration(duration)
    ? await quoteLongH3Video(client, { ...input, model: MODEL, resolution: SOURCE }) : null;
  const renderCredits = long?.cost ?? sourceCost;
  const { upscale, credits } = upscalePlan(duration, aspectRatio, creditsPerUsd);
  return { cost: renderCredits + credits, isEstimate: false, long, cinematicUpscale: { upscale, renderCredits } };
}

function cinematicUpscaleOptions(job) {
  if (!isCinematicUpscale(job.model, job.resolution)) return null;
  try { return JSON.parse(job.generation_options || '{}')?.cinematicUpscale || null; }
  catch { return null; }
}

module.exports = { SOURCE, TARGET, isCinematicUpscale, cinematicUpscaleAvailable, cinematicVideoView, quoteCinematicUpscale, cinematicUpscaleOptions };
