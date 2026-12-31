'use strict';

const { customerError } = require('./provider_errors.js');
const { hideNewSourceInMessage, customerNewLabel, customerNewModelId } = require('./new_brand.js');

// Customers never see which companies run CMM Tools' models. Provider error
// messages are passed through this before they reach a customer or Claude;
// the activity log and Admin keep the real names.
const VENDORS = /\b(?:888[\s-]*API(?:\.xin)?|API[\s-]*888|Vercel\s+AI\s+Gateway|AI\s+Gateway|Vercel|ArgoLink|Argo\s*Link|Vidancee|CreatePulse|Create\s*Pulse|vgenv|SmartAIPI|Smart\s*AIPI|fal\.ai|fal|Vibi|Gemini|ByteDance|Alibaba\s+Cloud|aliyuncs?|Yotta\s*Labs|Yotta|Higgsfield|OmniBiu(?:\.com)?|EveAPIs(?:\.com)?|Sluice|getsluice(?:\.com)?|Oairegbox|NOV AI|Novai|Lumenon(?:\.ai)?|Luminon|Luminance|Open\s*Pix(?:\.cc)?|Aivid|Long\s*AI|Huiqu(?:\s*Cloud)?|Piream|Puream|Browserless|AIToolsFlow|WXKSAI|API888)\b/gi;

// Raw source errors (Chinese text, "Request failed (HTTP 400)") are replaced
// with the maintenance notice first (provider_errors.js customerError).
function hideVendors(text) {
  if (typeof text !== 'string' || !text) return text;
  return customerError(hideNewSourceInMessage(text))
    .replace(/(?:https?:\/\/)?(?:www\.)?(?:(?:(?:newapi|api)\.)?oairegbox\.cc|nov\.ai\.vn|lumenon\.ai|openpix\.cc|eveapis\.com)(?:\/[^\s<>"']*)?/gi, 'the generation service')
    .replace(/\b(?:CREATEPULSE|VIDANCEE|VGENV|ARGOLINK|SMARTAIPI|VERCEL|FAL|VIBI|GEMINI|YOTTA|HIGGSFIELD|SLUICE|OAIREGBOX|NOVAI|LUMENON|LUMINON|OPENPIX|AIVID|LONGAI|HUIQU|EVEAPIS|OMNIBIU|PUREAM|BROWSERLESS|AITOOLSFLOW)_[A-Z0-9_]+\b/gi, 'service setting')
    .replace(/\bAPI888_[A-Z_]+\b/g, 'service setting')
    .replace(/\bapi888_(?=[a-z0-9])/gi, '')
    // WXKSAI is branded as Dope for customers, including historical failures
    // already stored in the database before the white-label rollout.
    .replace(/\bwxksai_([a-z0-9_]+)/gi, (_, suffix) => 'dope_' + suffix)
    .replace(/wxksai/gi, 'Dope')
    // "This 888API model" reads better as "This model" than with a stand-in.
    .replace(/\b(?:888[\s-]*API|API[\s-]*888)\s+(?=(?:model|image|video|audio|output|references?|task|request|operation|key|token|balance)\b)/gi, '')
    .replace(/^[a-z]/, c => c.toUpperCase())
    .replace(VENDORS, 'the generation service')
    .replace(/the generation service(?:\s+the generation service)+/gi, 'the generation service')
    .replace(/\b(?:the|a|an|our)\s+the generation service/gi, 'the generation service')
    .replace(/the generation service(?:'s)? storage/gi, 'storage')
    .replace(/(^|[.!?]\s+)the generation service/g, (m, start) => start + 'The generation service');
}

// Model names are shown as-is (they name models such as Gemini), but never
// carry the 888API source name, even when Admin typed it into a label.
function hideApi888Name(text) {
  if (typeof text !== 'string' || !text) return text;
  return text.replace(/\s*[(\[]?\s*\b(?:888[\s-]*API|API[\s-]*888)\b\s*[)\]]?\s*/gi, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^[·\-–|:\s]+|[·\-–|:\s]+$/g, '');
}

// Hides vendor names in error/message fields of a JSON body (never in prompts).
const MESSAGE_KEYS = new Set(['error', 'message', 'error_message', 'errorMessage', 'note', 'reason', 'failure_reason', 'failureReason', 'detail', 'details', 'status_message', 'statusMessage']);
const SOURCE_LABEL = /\b(?:Oairegbox|Lumenon(?:\.ai)?|Luminon|Luminance|Open\s*Pix(?:\.cc)?|EveAPIs(?:\.com)?|VGenV|888[\s-]*API|API[\s-]*888|Vidancee|CreatePulse|ArgoLink|Aivid|Higgsfield|SmartAIPI|OmniBiu|Sluice|Vibi|Huiqu|LongAI|Vercel(?: AI Gateway)?|fal\.ai|WXKSAI)\b/gi;
function hideSourceLabel(value) {
  return customerNewLabel(value).replace(SOURCE_LABEL, '').replace(/\(\s*\)|\[\s*\]/g,'').replace(/^[·\-–|:\s]+|[·\-–|:\s]+$/g,'').replace(/\s{2,}/g,' ').trim() || 'Generation service';
}
function hideVendorsInBody(body, depth = 0) {
  if (!body || typeof body !== 'object' || depth > 6) return body;
  if (Array.isArray(body)) { for (const item of body) hideVendorsInBody(item, depth + 1); return body; }
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === 'string') {
      if (MESSAGE_KEYS.has(key)) body[key] = hideVendors(value);
      else if (['id','model','model_id','modelId','publicModelId'].includes(key)) body[key] = customerNewModelId(value);
      else if (key==='label') body[key] = hideSourceLabel(value);
      else if (['provider','provider_name','source','generation_provider'].includes(key)&&/^eveapis$/i.test(value)) body[key]='final';
      else if (['provider','provider_name','source','generation_provider'].includes(key)&&/^omnibiu$/i.test(value)) body[key]='newmodel';
      else if (['provider','provider_name','source'].includes(key)&&/^(?:puream|pure\s*ream|纯梦)$/i.test(value)) body[key]='new';
      else if (['code','error_code','errorCode'].includes(key)&&/(?:puream|pure\s*ream|纯梦|oairegbox|novai|lumenon|luminon|openpix|eveapis|vgenv|api888|aivid|argolink|vidancee|vercel|vibi|huiqu|longai|omnibiu|sluice|higgsfield|smartaipi|wxksai)/i.test(value)) body[key]='SERVICE_ERROR';
    }
    else if (value && typeof value === 'object') hideVendorsInBody(value, depth + 1);
  }
  return body;
}

module.exports = { hideVendors, hideVendorsInBody, hideApi888Name };
