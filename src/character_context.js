'use strict';

// This metadata is only for restoring an editable prompt; never use it for
// provider payloads, billing, reference permissions, or generation validation.
function normalizeCharacterContext(value, expandedPrompt, imageCount) {
  if (!value || typeof value !== 'string' || value.length > 60000) return null;
  try {
    const context = JSON.parse(value);
    if (!context || context.version !== 1 || typeof context.prompt !== 'string' ||
        !context.prompt.trim() || context.prompt.length > 50000 ||
        !String(expandedPrompt).includes('\n\nCharacter continuity references:\n') ||
        !Array.isArray(context.characters) || !context.characters.length || context.characters.length > 24 ||
        !Array.isArray(context.imagePositions) || context.imagePositions.length > context.characters.length) return null;
    const characters = context.characters.map(c => ({
      id: String(c.id || ''), alias: String(c.alias || ''), name: String(c.name || ''),
    }));
    if (characters.some(c => !/^(?:preset-[a-z0-9_]+|[0-9a-f-]{36})$/i.test(c.id) ||
        !/^[a-z][a-z0-9_]{1,31}$/.test(c.alias) || !c.name || c.name.length > 100 ||
        !new RegExp('(?:^|[^a-z0-9_])@'+c.alias+'(?![a-z0-9_])','i').test(context.prompt))) return null;
    const imagePositions = [...new Set(context.imagePositions)];
    if (imagePositions.some(n => !Number.isSafeInteger(n) || n < 0 || n >= imageCount)) return null;
    return {version:1, prompt:context.prompt, characters, imagePositions};
  } catch { return null; }
}
function savedCharacterContext(options) {
  const context = options?.characterContext;
  return context?.version === 1 && typeof context.prompt === 'string' && Array.isArray(context.characters) &&
    Array.isArray(context.imagePositions) ? context : null;
}
module.exports = { normalizeCharacterContext, savedCharacterContext };
