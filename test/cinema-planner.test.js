const test=require('node:test');
const assert=require('node:assert/strict');
const {compose,fits,moves}=require('../public/cinema-planner');
test('cinema planner offers distinct camera presets',()=>{assert.equal(moves.length,24);assert.equal(new Set(moves).size,24);});
test('cinema planner produces ordered shots and continuity',()=>{
 const result=compose({continuity:'same blue coat',look:'Watercolor animation',shots:[{action:'Walk through doorway',size:'Wide',move:'Slow dolly in',lens:'35mm',light:'Golden hour'},{action:'Look back',size:'Close-up'}]});
 assert.match(result,/Maintain continuity across shots: same blue coat/);
 assert.match(result,/Camera movement: Slow dolly in/);
 assert.match(result,/Lens look: 35mm/);
 assert.ok(result.indexOf('Shot 1:')<result.indexOf('Shot 2:'));
 assert.match(result,/preserve character identity/);
});
test('cinema planner refuses incomplete plans',()=>{
 assert.equal(compose({shots:[]}), '');
 assert.equal(compose({shots:[{action:'Valid'},{action:'   '}]}),'');
});
test('cinema planner checks selected model limit',()=>{
 assert.equal(fits('abcd',4),true);
 assert.equal(fits('abcde',4),false);
 assert.equal(fits('',4),false);
});
