const crypto = require('node:crypto');

function assetSecret() { return String(process.env.PROVIDER_ASSET_SECRET || process.env.ADMIN_TOKEN || ''); }
const { appUrl } = require('../app_url.js');

function assetSignature(generationId, position) {
  const secret = assetSecret();
  if (!secret) throw new Error('PROVIDER_ASSET_SECRET or ADMIN_TOKEN is required for signed provider asset URLs.');
  return crypto.createHmac('sha256', secret).update(String(generationId) + ':' + Number(position)).digest('hex');
}

function providerAssetUrl(generationId, position) {
  const base = appUrl();
  if (!base) throw new Error('APP_URL is required for provider reference-image routing.');
  const sig = assetSignature(generationId, position);
  return base + '/provider-assets/' + encodeURIComponent(generationId) + '/' + Number(position) + '?sig=' + sig;
}

function verifyAssetSignature(generationId, position, supplied) {
  if (!supplied) return false;
  const expected = assetSignature(generationId, position);
  const a = Buffer.from(expected);
  const b = Buffer.from(String(supplied));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// A finished video handed to a provider (the upscaler). Signed with a position
// no reference image can have, so the link cannot open anything else.
const OUTPUT_POSITION = 65535;
function providerOutputUrl(generationId) {
  const base = appUrl();
  if (!base) throw new Error('APP_URL is required for provider media routing.');
  return base + '/provider-outputs/' + encodeURIComponent(generationId) + '?sig=' + assetSignature(generationId, OUTPUT_POSITION);
}
function verifyOutputSignature(generationId, supplied) { return verifyAssetSignature(generationId, OUTPUT_POSITION, supplied); }

// Some upstream video services infer the upload type from the URL pathname.
const MEDIA_EXTENSIONS=Object.freeze({
  'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif',
  'video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm',
  'audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/wave':'wav',
});
function providerMediaExtension(mimeType){
  return MEDIA_EXTENSIONS[String(mimeType||'').toLowerCase().split(';')[0].trim()]||null;
}
function typedProviderMediaUrl(value,mimeType){
  const extension=providerMediaExtension(mimeType),url=new URL(value);
  if(!extension||!/^\/provider-media\/[0-9a-f-]{36}\/\d+$/i.test(url.pathname))return value;
  url.pathname+='.'+extension;
  return url.href;
}

module.exports = { providerMediaExtension, typedProviderMediaUrl, providerAssetUrl, verifyAssetSignature, providerOutputUrl, verifyOutputSignature };
