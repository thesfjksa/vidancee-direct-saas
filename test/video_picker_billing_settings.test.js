'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8');
const code=html.slice(html.indexOf('function pickerCreditNumber('),html.indexOf('function pickerPriceSortValue('));
function picker(fetchQuote){
  return vm.runInNewContext(code+';({pickerCreditSummary,pickerQuote})',{fetchQuote});
}
const rows=(durations,cost)=>durations.map(seconds=>({seconds,cost:typeof cost==='function'?cost(seconds):cost}));
function model(mode,resolutions,extra={}){
  return {id:'fixture',billingMode:mode,dynamicCost:true,defaultResolution:'480p',defaultDuration:4,resolutions,...extra};
}
const hd=[{id:'480p',durations:rows([4,15],null)},{id:'720p',durations:rows([4,15],null)}];
test('dynamic fixed-price cards display the highest resolution and longest supported clip',async()=>{
  const p=picker(async()=>({cost:806.4}));
  for(const resolutions of [hd,[...hd].reverse()]){
    const info=await p.pickerQuote(model('per_request',resolutions));
    assert.equal(info.detail,'Up to 15s · 720p');
    assert.equal(info.amount,'806.4 credits/video');
    assert.equal(info.badge,'Constant price');
  }
});
test('fixed-price resolution tiers show the real price at maximum settings, not a cheaper tier',async()=>{
  const p=picker(async b=>({cost:b.resolution==='720p'?550:450}));
  const info=await p.pickerQuote(model('per_request',hd));
  assert.equal(info.detail,'Up to 15s · 720p');
  assert.equal(info.amount,'550 credits/video');
  assert.equal(info.startCost,450);
});
test('variable per-video pricing shows the price for the displayed settings',async()=>{
  const p=picker(async b=>({cost:b.duration*(b.resolution==='720p'?20:10)}));
  const info=await p.pickerQuote(model('per_request',hd));
  assert.equal(info.detail,'15s · 720p');
  assert.equal(info.amount,'300 credits/video');
  assert.equal(info.badge,'Per video · varies');
});
test('per-second quotes prefer lowest resolution and shortest duration when rates tie',async()=>{
  const p=picker(async b=>({cost:b.duration*20}));
  const info=await p.pickerQuote(model('per_second',[...hd].reverse()));
  assert.equal(info.detail,'From 80 credits · 4s · 480p');
  assert.equal(info.amount,'Min 20 credits/sec');
});
test('static and advertised-rate cards apply the same settings policy',()=>{
  const p=picker();
  const staticRows=[{id:'480p',durations:rows([4,15],500)},{id:'720p',durations:rows([4,15],500)}];
  const fixed=p.pickerCreditSummary(model('per_request',staticRows,{dynamicCost:false}));
  assert.equal(fixed.detail,'Up to 15s · 720p');
  const rate=p.pickerCreditSummary(model('per_request',hd,{billingRateCredits:504}));
  assert.equal(rate.detail,'Up to 15s · 720p');
  const second=p.pickerCreditSummary(model('per_second',hd,{billingRateCredits:20,defaultResolution:'720p'}));
  assert.equal(second.detail,'From 80 credits · 4s · 480p');
  const staticSecond=p.pickerCreditSummary(model('per_second',[{id:'720p',durations:rows([4,15],s=>s*30)},{id:'480p',durations:rows([4,15],s=>s*20)}],{dynamicCost:false}));
  assert.equal(staticSecond.detail,'From 80 credits · 4s · 480p');
});
