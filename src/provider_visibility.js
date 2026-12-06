'use strict';

const PROVIDERS = Object.freeze(['aivid', 'api888', 'sluice', 'vidancee', 'longai', 'wxksai', 'puream', 'huiqu', 'openpix', 'omnibiu', 'eveapis', 'vgenv', 'vibi', 'smartaipi', 'vercel', 'argolink', 'higgsfield', 'fal']);
const visibilityKey = provider => provider + '_models_visible';

function readModelVisibility(read) {
  return Object.fromEntries(PROVIDERS.map(provider => {
    const value = read(visibilityKey(provider));
    return [provider, value == null || value === '' ? true : /^(1|true|yes|on)$/i.test(String(value))];
  }));
}

function validateVisibilityPatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Object.assign(new Error('Provider model visibility must contain provider checkboxes.'), { statusCode: 400 });
  for (const [provider, visible] of Object.entries(value)) {
    if (!PROVIDERS.includes(provider) || typeof visible !== 'boolean')
      throw Object.assign(new Error('Invalid provider model visibility setting.'), { statusCode: 400 });
  }
  return Object.entries(value).map(([provider, visible]) => [visibilityKey(provider), String(visible)]);
}

// Existing TINYINT values: 0 = deny, 1 = inherit public visibility,
 // 2 = explicit admin grant (including when globally hidden). Legacy rows
 // with value 1 never silently become private-source grants.
const EXPLICIT_GRANT = 2;
function storedProviderAccess(value) {
  return Number(value)===EXPLICIT_GRANT?EXPLICIT_GRANT:Boolean(Number(value));
}
function visibleProviderAccess(access, visibility = {}) {
  return Object.fromEntries(Object.entries(access).map(([provider, enabled]) => [
    provider, !['puream','huiqu'].includes(provider) &&
      (enabled===EXPLICIT_GRANT||(Boolean(enabled)&&visibility[provider]!==false))
  ]));
}

module.exports = { PROVIDERS, visibilityKey, readModelVisibility, validateVisibilityPatch, visibleProviderAccess, storedProviderAccess, EXPLICIT_GRANT };
