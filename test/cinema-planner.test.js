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
const {planPrompt,fresh,basePrompt,palettes}=require('../public/cinema-planner');
test('visual director adds film, color and lens guidance without a provider request',()=>{
 const settings={...fresh(),genre:'Noir',era:'1970s',tempo:'Measured',palette:'Silver monochrome',lens:'85mm portrait',aperture:'f/2.8 soft background',light:'Golden hour'};
 const result=planPrompt(settings,'A woman waits for a train.');
 assert.match(result,/A woman waits for a train/);assert.match(result,/Genre: Noir/);assert.match(result,/Era: 1970s/);assert.match(result,/Color palette: Silver monochrome \(#141419/);assert.match(result,/Aperture look: f\/2.8/);
 assert.equal(palettes.length,8);
});
test('auto leaves single prompt unchanged; repeated applies reuse original base',()=>{
 assert.equal(planPrompt(fresh(),'Original prompt'),'Original prompt');
 const previous=planPrompt({...fresh(),move:'Slow dolly in'},'Original prompt');
 assert.equal(basePrompt(previous,previous,'Original prompt'),'Original prompt');
 assert.equal(basePrompt('Manual change',previous,'Original prompt'),'Manual change');
});
test('shot override takes precedence over film default and incomplete storyboard rejected',()=>{
 const settings={...fresh(),move:'Slow dolly in',shots:[{action:'Enter',move:'Static tripod'},{action:'Walk away',move:''}]};
 const result=planPrompt(settings,'Unused base');
 assert.match(result,/Shot 1: Enter\nCamera movement: Static tripod/);
 assert.match(result,/Shot 2: Walk away\nCamera movement: Slow dolly in/);
 assert.equal(planPrompt({...settings,shots:[{action:''}]},'Original'),'');
});
test('Cinema Studio scripts are routed and cache keyed by content',()=>{
 const fs=require('node:fs');const {renderStudioPage}=require('../src/page_assets');
 const server=fs.readFileSync(require.resolve('../server.js'),'utf8');
 assert.match(server,/'\/cinema-planner\.css':\['cinema-planner\.css'/);
 assert.match(server,/'\/cinema-planner\.js':\['cinema-planner\.js'/);
 assert.match(renderStudioPage(),/cinema-planner\.js\?v=[0-9a-f]{16}/);
});
