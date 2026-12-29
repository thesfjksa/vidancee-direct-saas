'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {normalizeCharacterContext,savedCharacterContext}=require('../src/character_context');
const context={version:1,prompt:'@maddy says hello',characters:[{id:'11111111-1111-4111-8111-111111111111',alias:'maddy',name:'Maddy'}],imagePositions:[1]};
const expanded='Maddy says hello\n\nCharacter continuity references:\nMaddy (@Image2, @Audio1): Maintain this character’s identity and appearance from the saved portrait.';
test('character history preserves the editor prompt and positions without changing provider prompt',()=>{
  const normalized=normalizeCharacterContext(JSON.stringify(context),expanded,2);
  assert.deepEqual(normalized,context);
  assert.deepEqual(savedCharacterContext({characterContext:normalized}),context);
  assert.equal(normalizeCharacterContext(JSON.stringify(context),'ordinary prompt',2),null);
  assert.equal(normalizeCharacterContext(JSON.stringify(context),expanded,1),null);
  assert.equal(normalizeCharacterContext('{',expanded,2),null);
  assert.equal(normalizeCharacterContext(JSON.stringify({...context,prompt:'no mention'}),expanded,2),null);
});
