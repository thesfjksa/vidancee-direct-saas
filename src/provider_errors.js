'use strict';

// Some sources answer failures in Chinese (888API: "输入图片触发安全策略，请更换图片后重试").
// Customers get a plain English sentence instead; the activity log keeps the
// original text for the admin.
const BACKEND_PAYMENT_FAILURE = 'Generation failed due to Backend payment failure, please contact admin';
const VGENV_BALANCE_REJECTION = 'Insufficient balance. Please recharge before generating.';
const BALANCE_CODE = /^(?:insufficient_(?:balance|credits|funds|quota)|balance_insufficient|credits_exhausted|out_of_credits|payment_required)$/i;
const BALANCE_MESSAGE = /\b(?:insufficient|not enough|no remaining|out of|no more) (?:account |available |api )?(?:balance|credits|funds|quota)\b|\b(?:balance|credits|quota) (?:is |are )?(?:insufficient|exhausted|depleted|too low|zero)\b|\bpayment required\b|余额不足|额度不足|积分不足|余额已耗尽/i;

// Call this only with a provider response from an actual generation request.
function backendPaymentFailure(error) {
  if (!error) return false;
  if (Number(error.providerStatus ?? error.statusCode) === 402) return true;
  const values = [
    error, error.message, error.code, error.providerMessage, error.detail,
    error.providerResponse?.detail, error.providerResponse?.error,
    error.providerResponse?.message,
  ];
  return values.some(value => {
    const code = typeof value === 'object' ? value?.code : value;
    const message = typeof value === 'object' ? value?.message : value;
    return BALANCE_CODE.test(String(code || '').trim()) || BALANCE_MESSAGE.test(String(message || ''));
  });
}

function backendFailureMessage(error, fallback) {
  return backendPaymentFailure(error) ? BACKEND_PAYMENT_FAILURE : fallback;
}

const HAN = /[㐀-鿿]/;
const MAINTENANCE = 'Model under maintenance. Please choose another model';
// The source has switched the model off or has no capacity for it, e.g.
// "请改用其他模型" (please use another model), "无可用渠道" (no channel),
// "该渠道不支持模型: …" (channel dropped the model) or
// "2.5需要临时修复…" (model pulled for a temporary fix).
const MODEL_DOWN = /改用其他模型|不支持模型|临时修复|换其他模型|其他模型|无可用渠道|没有可用|暂无可用|模型不可用|模型.{0,6}(维护|下线|停用|不存在|不支持)|维护中|已下线|已停用|no available channel|model.{0,24}(not found|unavailable|disabled|does not exist|not supported|offline|maintenance)/i;
const KNOWN = [
  // Some models refuse reference images showing a real person, e.g.
  // "输入图片被识别为可能包含真人，请更换参考图片。"
  [/真人|人脸|real (person|human)/i, 'This model does not accept reference images that show a real person. Please use a different image'],
  // Safety / moderation. 888API says "input image" even for text-to-video
  // jobs without images, so the advice names both.
  [/安全策略|安全审核|内容安全|审核|敏感|违规|不合规|色情|涉黄|涉政|暴力|moderation|safety|sensitive content|nsfw|content[ _-]*(?:policy|filter|violation|blocked|restricted|rejected)|policy[ _-]*(?:violation|violated)|violat(?:es?|ed|ion).{0,30}(?:policy|guidelines)/i, 'The safety filter blocked this video. Please change your prompt or images and try again'],
  [MODEL_DOWN, MAINTENANCE],
  [/频繁|限流|繁忙|并发|排队|too many requests|rate limit/i, 'The service is busy right now. Please try again in a few minutes'],
  [/超时|timed? ?out/i, 'The video took too long to generate. Please try again'],
  // One-off glitches at the source that it asks us to resubmit, e.g.
  // "网络波动异常，请重新提交" (network blip) or "系统异常，请重新提交".
  // Our own connection to the source dropped before it took the job,
  // e.g. "888API request interrupted. Paid operations are not retried …".
  [/重新提交|重试|网络波动|网络异常|系统异常|服务异常|内部错误|internal (server )?error|request interrupted|could not connect/i, 'The video failed because of a temporary error. Please try again'],
];

const modelUnavailable = reason => MODEL_DOWN.test(String(reason || ''));

// The refund message a customer sees for a failed job, e.g.
// failureMessage('video', '输入图片触发安全策略') →
// 'The safety filter blocked this video. … Credits were refunded.'
// Any other source reason, in any language, is never shown: the customer
// reads "Model under maintenance" and Activity keeps the raw text.
function failureMessage(media, reason, unknown = MAINTENANCE) {
  if (backendPaymentFailure(reason)) return BACKEND_PAYMENT_FAILURE;
  const text = String(reason || '').trim();
  const known = KNOWN.find(([pattern]) => pattern.test(text));
  if (known) return known[1].replace('video', media) + '. Credits were refunded.';
  if (!text) return 'The ' + media + ' could not be completed. Credits were refunded.';
  return unknown + '. Credits were refunded.';
}

// Extract only failure fields, never the original prompt or reference media.
function providerFailureReason(value, depth = 0) {
  if (typeof value === 'string') return value.slice(0, 2000);
  if (!value || typeof value !== 'object' || depth > 3) return '';
  return ['error','error_message','errorMessage','error_code','errorCode','failure_reason','failureReason','failed_reason','fail_reason','failReason','reason','message','detail','details','code','providerMessage','moderation','moderation_reason','moderationReason','status_message','statusMessage','data','result','task']
    .map(key => providerFailureReason(value[key], depth + 1)).filter(Boolean).join(' ').slice(0, 4000);
}

// Last guard before a customer sees a stored message: raw source errors
// (Chinese text, "Request failed (HTTP 400)", request ids) become the
// maintenance notice, including failures saved before this guard existed.
const RAW = /[㐀-鿿]|^\s*(?:888[\s-]*API\s+)?request failed\s*\(HTTP\s*\d{3}\)|\brequest[\s_-]*id\b/i;
function customerError(text) {
  if (typeof text !== 'string') return text;
  if (/^\s*(?:lumenon|luminon|luminance) generation failed\.\s*credits (?:were )?refunded\.?\s*$/i.test(text))
    return 'The video could not be completed. Credits were refunded.';
  if (!RAW.test(text)) return text;
  const known = KNOWN.find(([pattern]) => pattern.test(text));
  if (known && /safety filter|real person/.test(known[1])) return known[1] + '.' + (/refunded/i.test(text) ? ' Credits were refunded.' : '');
  return MAINTENANCE + '.' + (/refunded/i.test(text) ? ' Credits were refunded.' : '');
}

// Shared submission classification: preserve the upstream reason in admin Activity,
// but show only actionable, provider-neutral messages to customers.
function submissionFailureMessage(error, media = 'video', fallback) {
  if (backendPaymentFailure(error)) return BACKEND_PAYMENT_FAILURE;
  const status = Number(error?.providerStatus ?? error?.statusCode);
  const code = String(error?.code || '').toUpperCase();
  const reason = providerFailureReason(error) + ' ' + providerFailureReason(error?.providerResponse);
  const moderation = KNOWN.find(([pattern]) => pattern.test(reason));
  const suffix = ' Credits were refunded.';
  if (moderation && /safety filter|real person/.test(moderation[1])) return moderation[1].replace('video', media) + '.' + suffix;
  if (/NATIVE_MODEL_NOT_AVAILABLE|TURBO_NOT_ALLOWED|FORBIDDEN|UNAUTHORIZED/.test(code) || [401,403].includes(status))
    return 'The selected model is not accessible with the current service credentials. Please contact admin.' + suffix;
  if (/NATIVE_CONFIGURATION_UNSUPPORTED|UNSUPPORTED_CONFIGURATION|EXECUTION_RECIPE_UNAPPROVED|VIDEO_DURATION_MUST_BE/.test(code) || status === 422)
    return 'The video service does not support the selected model settings. Try another duration, resolution or aspect ratio.' + suffix;
  if (/REMOTE_IMAGE_(?:FETCH_FAILED|TIMEOUT|DNS_FAILED|HOST_FORBIDDEN|REDIRECT|URL_INVALID|URL_UNSUPPORTED)/.test(code))
    return 'The service could not retrieve a reference image. Upload it again or contact admin.' + suffix;
  if (/REFERENCE_IMAGE_(?:FORMAT_UNSUPPORTED|MISSING)|FRAME_IMAGE_URL_UNSUPPORTED|REMOTE_IMAGE_(?:CONTENT_TYPE_UNSUPPORTED|SIGNATURE_INVALID|EMPTY)/.test(code))
    return 'A reference image is missing or has an unsupported format. Upload a JPEG, PNG or WebP image.' + suffix;
  if (status === 413 || /PAYLOAD_TOO_LARGE|INPUT_IMAGE_TOO_LARGE|REMOTE_IMAGE_TOO_LARGE/.test(code))
    return 'A reference file is too large. Reduce its size and try again.' + suffix;
  const known = KNOWN.find(([pattern]) => pattern.test(reason));
  if (known) return known[1].replace('video', media) + '.' + suffix;
  if (status === 409 && /(?:DANCE_OUT_OF_STOCK|OUT_OF_STOCK)/.test(code))
    return 'The selected model is temporarily out of capacity. Please try again later.' + suffix;
  if (status === 429)
    return 'The service is busy right now. Please try again in a few minutes.' + suffix;
  if (status === 400 || /BAD_REQUEST|INVALID_ARGUMENT/.test(code))
    return 'The service rejected the selected settings or reference media. Check your input or contact admin.' + suffix;
  if (status === 404)
    return 'The selected service or model is currently unavailable. Please contact admin.' + suffix;
  if (status === 408 || status >= 500 || /TIMEOUT|CONNECTION|ECONN|ENOTFOUND/.test(code) || /fetch failed|network error|timeout/i.test(reason))
    return 'The service did not confirm this submission. Contact admin before retrying.' + suffix;
  return fallback || 'The ' + media + ' could not be submitted. Credits were refunded.';
}

module.exports = { providerFailureReason, submissionFailureMessage, backendPaymentFailure, failureMessage, modelUnavailable, customerError, MAINTENANCE, backendFailureMessage, BACKEND_PAYMENT_FAILURE, VGENV_BALANCE_REJECTION };
