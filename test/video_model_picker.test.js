'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');

const studio=fs.readFileSync(require.resolve('../public/index.html'),'utf8');
test('Video Studio shows Dance, HappyWanx, Klingx and Muse in the main list alongside the Minimax group',()=>{
  const start=studio.indexOf('function rebuildCustomSelect(id){'),end=studio.indexOf('function syncCustomSelect(id){',start);
  const models=[
    {value:'minimax_h3',textContent:'MiniMax H3 Base'},
    {value:'minimax_h3_cinematic',textContent:'MiniMax H3 Cinematic'},
    {value:'minimax_h3_origin',textContent:'MiniMax H3 Origin'},
    {value:'minimax_beast',textContent:'Minimax Beast'},
    {value:'cmmtools_origin_2_0',textContent:'CMMTools Origin 2.0'},
    {value:'latest_61adf63b61dd21f06c9ca00b',textContent:'MiniMax H3'},
    {value:'latest_123',textContent:'Kling'},
    {value:'newmodel_abc',textContent:'Magi'},
    {value:'final_family_wan_fixed',textContent:'Wan · Fixed'},
    {value:'final_family_wan_per_second',textContent:'Wan · Per second'},
    {value:'dope_seedance_2_0_mini_720p',textContent:'Seedance Mini · Dope'},
    {value:'other_minimax',textContent:'Custom model name'},
    {value:'dance_video_dance_2_5',textContent:'Dance 2.5'},
    {value:'dance_video_dance_2_5_flash',textContent:'Renamed model'},
    {value:'dance_video_happywanx',textContent:'HappyWanx'},
    {value:'dance_video_klingx_4_5',textContent:'Klingx 4.5'},
    {value:'muse_video_2',textContent:'Muse 2'},
  ];
  let markup='',sorted=false;
  const options={querySelector:()=>null,querySelectorAll:()=>[],insertAdjacentHTML:(_p,html)=>{markup=html;}};
  const menu={querySelector:s=>s.includes('.model-picker-options')?options:null};
  const wrap={querySelector:s=>s==='.custom-select-menu'?menu:null,classList:{toggle(){}}};
  const select={options:models,selectedIndex:2,closest:()=>wrap};
  const ctx=vm.createContext({$:()=>select,customSelectSearchable:()=>true,syncCustomSelect(){},
    modelPickerSource:(_,i)=>i===11?{pickerGroup:'minimax'}:null,
    modelPickerOptionHtml:(_id,m,i,selected)=>'<button data-index="'+i+'" aria-selected="'+selected+'">'+m.textContent+'</button>',
    sortDopePerformanceOptions:root=>{assert.equal(root,options);sorted=true;}});
  vm.runInContext(studio.slice(start,end),ctx);ctx.rebuildCustomSelect('model');
  assert.equal((markup.match(/<details/g)||[]).length,1);
  assert.match(markup,/data-group-label="Minimax Variants"/);
  const [group,flat]=markup.split('</details>');
  assert.doesNotMatch(markup,/Discounted Models/);
  for(const i of [1,2,5,11])assert.ok(group.includes(models[i].textContent));
  for(const i of [6,7,8,9,10,12,13,14,15,16])assert.ok(flat.includes(models[i].textContent));
  assert.deepEqual([...markup.matchAll(/data-index="(\d+)"/g)].map(m=>+m[1]),[1,2,5,11,6,7,8,9,10,12,13,14,15,16]);
  assert.match(group,/data-index="2" aria-selected="true">MiniMax H3 Origin/);
  assert.doesNotMatch(markup,/Minimax Beast/);
  assert.equal(sorted,true);
  select.options=models.slice(0,12);ctx.rebuildCustomSelect('model');
  assert.doesNotMatch(markup,/Discounted Models/);
});

test('Dope quote failures show a retry action rather than at-submit credits',()=>{
  const start=studio.indexOf('async function updateCost('),end=studio.indexOf('function clearReferenceItems()',start);
  assert.ok(start>0&&end>start);
  const source=studio.slice(start,end);
  assert.match(source,/Price is temporarily unavailable/);
  assert.match(source,/videoPriceRetry/);
  assert.doesNotMatch(source,/'at submit'/);
});
test('required video image references disable Generate until the image is attached',()=>{
  const start=studio.indexOf('function missingRequiredVideoReferences(model){');
  const end=studio.indexOf('async function fetchQuote(body,',start);
  assert.ok(start>0&&end>start);
  const fields={generateBtn:{disabled:false}};
  const state={referenceItems:[],videoReferenceItems:[],audioReferenceItems:[],videoSubmissionInFlight:false,videoReferenceRestoreInFlight:false};
  const ctx=vm.createContext({...state,$:id=>fields[id],
    currentVideoModel:()=>({id:'dope_seedance_2_0_mini_720p',
      capabilities:{
        image:{min:1,requiredRoles:[]},video:{min:0,requiredRoles:[]},audio:{min:0,requiredRoles:[]},
      },
    }),
    reviewedVideoPriceRequired:()=>false,reviewedVideoPriceFor:()=>null,
  });
  vm.runInContext(studio.slice(start,end),ctx);
  ctx.syncVideoGenerateButton();
  assert.equal(fields.generateBtn.disabled,true);
  ctx.referenceItems.push({role:'image_references'});
  ctx.syncVideoGenerateButton();
  assert.equal(fields.generateBtn.disabled,false);
});

test('video cards show the minimum user credit rate for per-second models',()=>{
  const begin=studio.indexOf('function pickerCreditNumber(');
  const end=studio.indexOf('function modelPickerTags(',begin);
  assert.ok(begin>0&&end>begin);
  const ctx=vm.createContext({config:{pricing:[]},fetchQuote:async()=>({cost:120})});
  vm.runInContext(studio.slice(begin,end),ctx);
  assert.equal(ctx.pickerCreditText({id:'api888_metered',dynamicCost:true,billingMode:'per_second',billingRateCredits:42.25,
    durations:[{seconds:5},{seconds:15}],defaultResolution:'720p'}),
    'Per second · Min 42.25 credits/sec · From 211.25 credits · 5s · 720p');
  assert.equal(ctx.pickerCreditText({id:'api888_per_request',dynamicCost:true,billingMode:'per_request',billingRateCredits:360,
    durations:[{seconds:5},{seconds:30}],defaultResolution:'720p'}),
    'Constant price · 360 credits/video · Up to 30s · 720p');
  assert.equal(ctx.pickerCreditText({id:'minimax_h3',dynamicCost:false,billingMode:'per_second',
    resolutions:[{id:'480p',durations:[{seconds:4,cost:20},{seconds:10,cost:40}]}]}),
    'Per second · Min 4 credits/sec · From 20 credits · 4s · 480p');
  assert.equal(ctx.pickerCreditText({id:'flat',dynamicCost:false,
    durations:[{seconds:5,cost:60},{seconds:10,cost:60}]}),
    'Constant price · 60 credits/video · Up to 10s · Default resolution');
  assert.equal(ctx.pickerCreditText({id:'dynamic',dynamicCost:true,durations:[{seconds:5,cost:null}]}),
    'Price · Checking credits…');
});
test('model picker dynamic estimates use existing quote API and shortest allowed duration',async()=>{
  const begin=studio.indexOf('function pickerCreditNumber(');
  const end=studio.indexOf('function modelPickerTags(',begin);
  let submitted=null;
  const ctx=vm.createContext({config:{pricing:[]},fetchQuote:async body=>{submitted=body;return {cost:1344};}});
  vm.runInContext(studio.slice(begin,end),ctx);
  const model={id:'dope_seedance_2_0_mini_720p',dynamicCost:true,defaultResolution:'720p',
    defaultAspectRatio:'16:9',resolutions:[{id:'720p',durations:[{seconds:15},{seconds:5},{seconds:10}]}]};
  const quote=await ctx.pickerQuote(model);
  assert.equal([quote.badge,quote.amount,quote.detail].join(' · '),
    'Sample price · 1,344 credits · 5s · 720p');
  assert.equal(submitted.model,model.id);
  assert.equal(submitted.duration,5);
  assert.equal(submitted.mediaType,'video');
  assert.equal(submitted.generateAudio,false);
  assert.match(studio,/if\(id==='model'\)watchPickerQuotes\(\)/);
  assert.match(studio,/class="model-picker-price"/);
  assert.match(studio,/model-picker-price-badge/);
});

test('Dope second-priced and generic gateway second-priced SKUs expose billing mode',()=>{
  const {publicVideoModel}=require('../src/provider_models.js');
  const defaults={publicModelId:'wxksai_wan3_0',label:'Wan 3.0 · Dope',provider:'wxksai',
    resolutions:['720p'],durations:[5,10],defaultResolution:'720p',defaultDuration:5,
    aspectRatios:['16:9'],referenceCapabilities:{}};
  assert.equal(publicVideoModel({...defaults,wxksai:{pricingMode:'second'}}).billingMode,'per_second');
  const flatModel={...defaults,wxksai:{pricingMode:'clip'},
    pricing:{video_duration_prices:[{duration:5,cost:0.2},{duration:10,cost:0.2}]}};
  assert.equal(publicVideoModel(flatModel).billingMode,'per_request');
  // Different length-specific costs must never be called constant.
  const variable=publicVideoModel({...flatModel,pricing:{video_duration_prices:[{duration:5,cost:0.2},{duration:10,cost:0.4}]}});
  assert.equal(variable.billingMode,undefined);assert.equal(variable.billingCategory,'per_video');
  assert.equal(publicVideoModel({...defaults,provider:'argolink',publicModelId:'argo_test',
    pricing:{video_duration_pricing:[{resolution:'720p',cost_per_second:0.07}]}}).billingMode,'per_second');
});
test('metered models quote each resolution and display their cheapest per-second credits',async()=>{
  const begin=studio.indexOf('function pickerCreditNumber(');
  const end=studio.indexOf('function modelPickerTags(',begin);
  const requests=[];
  const ctx=vm.createContext({config:{pricing:[]},fetchQuote:async b=>{
    requests.push(b);
    return {cost:b.resolution==='480p'?100:175};
  }});
  vm.runInContext(studio.slice(begin,end),ctx);
  const model={id:'dope_seedance_2_5_buff',billingMode:'per_second',dynamicCost:true,
    defaultResolution:'720p',defaultAspectRatio:'16:9',resolutions:[
      {id:'480p',durations:[{seconds:10},{seconds:5}]},
      {id:'720p',durations:[{seconds:5},{seconds:10}]},
    ]};
  const quote=await ctx.pickerQuote(model);
  assert.equal([quote.badge,quote.amount,quote.detail].join(' · '),
    'Per second · Min 20 credits/sec · From 100 credits · 5s · 480p');
  assert.equal(requests.length,2);
  assert.ok(requests.every(r=>r.mediaType==='video'&&r.duration===5));
});

test('Dope flat per-clip model shows constant price with maximum duration in credits',async()=>{
  const begin=studio.indexOf('function pickerCreditNumber(');
  const end=studio.indexOf('function modelPickerTags(',begin);
  const requests=[];
  const ctx=vm.createContext({config:{pricing:[]},fetchQuote:async b=>{
    requests.push(b);
    return {cost:4939.2};
  },escapeHtml:String});
  vm.runInContext(studio.slice(begin,end),ctx);
  const model={id:'dope_seedance_2_5_bd_2',billingMode:'per_request',
    dynamicCost:true,defaultResolution:'720p',defaultAspectRatio:'16:9',
    resolutions:[{id:'720p',durations:Array.from({length:27},(_,i)=>({seconds:i+4}))}]};
  const result=await ctx.pickerQuote(model);
  assert.equal([result.badge,result.amount,result.detail].join(' · '),
    'Constant price · 4,939.2 credits/video · Up to 30s · 720p');
  assert.deepEqual(requests.map(x=>x.duration),[4,30]);
  const markup=ctx.pickerCreditMarkup(result);
  assert.match(markup,/model-picker-price-badge constant/);
  assert.match(markup,/Up to 30s/);
  assert.match(markup,/4,939.2 credits/);
});
test('flat-price label is withheld when extreme durations have different costs',async()=>{
  const begin=studio.indexOf('function pickerCreditNumber(');
  const end=studio.indexOf('function modelPickerTags(',begin);
  const ctx=vm.createContext({config:{pricing:[]},fetchQuote:async b=>({cost:b.duration===5?100:200})});
  vm.runInContext(studio.slice(begin,end),ctx);
  const result=await ctx.pickerQuote({id:'variable',billingMode:'per_request',dynamicCost:true,
    defaultResolution:'1080p',durations:[{seconds:5},{seconds:10},{seconds:15}]});
  assert.equal(result.badge,'Per video · varies');
  assert.equal(result.amount,'200 credits/video');
  assert.equal(result.detail,'15s · 1080p');
  assert.equal(result.startCost,100);
});
test('single-duration fixed-price model is labeled fixed, not multiple-duration constant',()=>{
  const begin=studio.indexOf('function pickerCreditNumber(');
  const end=studio.indexOf('function modelPickerTags(',begin);
  const ctx=vm.createContext({config:{pricing:[]}});
  vm.runInContext(studio.slice(begin,end),ctx);
  const label=ctx.pickerCreditText({id:'one_duration',dynamicCost:false,
    defaultResolution:'720p',durations:[{seconds:10,cost:2116.8}]});
  assert.equal(label,'Fixed price · 2,116.8 credits/video · 10s · 720p');
});

test('redesigned video cards show credits first, billing type second and compact capability metadata',()=>{
  const from=studio.indexOf('function pickerCreditNumber(');
  const to=studio.indexOf('function ensureCustomSelect(',from);
  assert.ok(from>0&&to>from);
  const model={id:'dope_seedance_2_5_bd_2',billingMode:'per_request',dynamicCost:false,
    defaultResolution:'720p',resolutions:[{id:'720p',durations:[{seconds:4,cost:4939.2},{seconds:30,cost:4939.2}]}]};
  const ctx=vm.createContext({
    config:{pricing:[model]},fetchQuote:async()=>({cost:4939.2}),
    escapeHtml:String,modelPickerSource:(id,i)=>id==='model'&&i===0?model:null,
    normalizedClientCapabilities:()=>({
      image:{supported:true},video:{supported:true},audio:{supported:true},
    }),
  });
  vm.runInContext(studio.slice(from,to),ctx);
  assert.equal(ctx.modelPickerTags('model',0).length,0,
    'do not duplicate resolution or duration tags already shown below the price');
  const markup=ctx.modelPickerOptionHtml('model',{textContent:'Seedance 2.5 BD2 Full · Dope'},0,true);
  assert.ok(markup.indexOf('model-picker-price-value')<markup.indexOf('model-picker-price-badge'),
    'price is visually and structurally ahead of the billing-type badge');
  assert.match(markup,/4,939.2 credits/);
  assert.match(markup,/Constant price/);
  assert.match(markup,/Up to 30s/);
  assert.match(markup,/720p/);
  assert.match(markup,/Image \+ Video \+ Audio refs/);
  assert.doesNotMatch(markup,/model-picker-tags/);
  assert.match(markup,/role="option" aria-selected="true"/);
});
test('async price refresh keeps reference support metadata in the updated card',()=>{
  const markup=studio.slice(studio.indexOf('function pumpPickerQuotes(){'),
    studio.indexOf('function watchPickerQuotes(){'));
  assert.match(markup,/pickerCreditMarkup\(summary,task\.model\)/);
  assert.doesNotMatch(markup,/price\.textContent=label/);
  const css=fs.readFileSync(require.resolve('../public/studio.css'),'utf8');
  assert.match(css,/\.model-picker-price-main\s*\{/);
  assert.match(css,/\.model-picker-meta-dot\s*\{/);
  assert.match(css,/\.custom-select\.model-picker \.custom-select-option:focus-visible/);
  assert.match(css,/\.model-picker-price-value\s*\{[\s\S]*?font-size:\s*14\.5px/);
  assert.match(css,/grid-template-columns:\s*34px minmax\(0,1fr\) 20px/);
});

test('long video selection requires a successful price review and stale quotes cannot unlock Generate',async()=>{
  const fields={};
  for(const id of ['duration','resolution','resolutionControl','ratio','videoModeControl','videoGenerationMode','videoGenerateAudio','model','prompt','cost','generateBtn','videoPriceNote','videoPriceRetry']){
    fields[id]={value:'',textContent:'',disabled:false,classList:{add(){},remove(){},toggle(){},contains(){return false;}}};
  }
  fields.model.value='minimax_h3';
  fields.duration.value='30';
  fields.duration.selectedIndex=0;
  fields.duration.options=[{dataset:{cost:'608'}}];
  fields.resolution.value='768p';fields.ratio.value='16:9';
  const model={id:'minimax_h3',longVideoMinDuration:16,capabilities:{}};
  let finish,quoteBody;
  const ctx=vm.createContext({
    $:id=>fields[id],config:{pricing:[model]},currentVideoModel:()=>model,
    videoCostRequestSeq:0,referenceItems:[],videoReferenceItems:[],audioReferenceItems:[],
    videoSubmissionInFlight:false,videoReferenceRestoreInFlight:false,
    syncCustomSelect(){},fetchQuote:body=>{quoteBody=body;return new Promise(resolve=>{finish=resolve;});},
  });
  const start=studio.indexOf('let reviewedVideoQuote=null;');
  const end=studio.indexOf('async function fetchQuote(body,',start);
  assert.ok(start>=0&&end>start);
  vm.runInContext(studio.slice(start,end),ctx);
  vm.runInContext(studio.slice(studio.indexOf('async function updateCost('),studio.indexOf('function clearReferenceItems()')),ctx);
  const first=ctx.updateCost();
  assert.equal(fields.generateBtn.disabled,true);
  assert.equal(quoteBody.duration,30);
  assert.equal(fields.cost.textContent,'…');
  finish({cost:731.85,isEstimate:false});
  await first;
  assert.equal(fields.cost.textContent,731.85);
  assert.equal(fields.generateBtn.disabled,false);
  assert.equal(ctx.reviewedVideoPriceFor(model),731.85);
  fields.duration.value='29';
  const second=ctx.updateCost();
  assert.equal(fields.generateBtn.disabled,true);
  fields.duration.value='15';fields.duration.options=[{dataset:{cost:'318.15'}}];
  await ctx.updateCost();
  finish({cost:700,isEstimate:false});
  await second;
  assert.equal(fields.cost.textContent,'318.15');
  assert.equal(fields.generateBtn.disabled,false);
});

test('Cartoon Studio shows a live 30-second price and disables generation while the quote is pending',async()=>{
  const fields={};
  for(const id of ['cartoonDuration','cartoonModel','cartoonRatio','cartoonGenerateBtn','cartoonPriceNote','cartoonPriceRetry','cartoonCost']){
    fields[id]={value:'',textContent:'',disabled:false,classList:{add(){},remove(){},toggle(){}}};
  }
  fields.cartoonModel.value='minimax_h3_cinematic';
  fields.cartoonRatio.value='9:16';
  fields.cartoonDuration.selectedIndex=0;
  fields.cartoonDuration.options=[{value:'30',dataset:{cost:'600'}}];
  const model={id:'minimax_h3_cinematic',longVideoMinDuration:16,defaultResolution:'768p'};
  let finish,request;
  const ctx=vm.createContext({$:id=>fields[id],config:{cartoon:{pricing:[model]}},
    cartoonQuoteSeq:0,cartoonLongPrice:null,cartoonSubmitting:false,cartoonImageFile:null,
    syncCustomSelect(){},fetchQuote:(body)=>{request=body;return new Promise(resolve=>{finish=resolve;});}});
  const a=studio.indexOf('async function updateCartoonCost(){'),b=studio.indexOf('function setCartoonImage(',a);
  assert.ok(a>=0&&b>a);
  vm.runInContext(studio.slice(a,b),ctx);
  const pending=ctx.updateCartoonCost();
  assert.equal(fields.cartoonGenerateBtn.disabled,true);
  assert.equal(request.duration,30);
  finish({cost:620.55});
  await pending;
  assert.equal(ctx.cartoonLongPrice,620.55);
  assert.equal(fields.cartoonCost.textContent,620.55);
  assert.equal(fields.cartoonGenerateBtn.disabled,false);
});

test('Retired New models are excluded even from a stale video picker catalog',()=>{
  const start=studio.indexOf('function rebuildCustomSelect(id){');
  const end=studio.indexOf('function syncCustomSelect(id){',start);
  const models=[
    {value:'normal',textContent:'Normal'},
    {value:'new_sd25_abcdef123456',textContent:'Custom admin name'},
    {value:'dope_seedance_2_0_mini_720p',textContent:'Dope'},
    {value:'new_sd20_123456abcdef',textContent:'Seedance 2.0'},
    {value:'new_wan3_abcdef654321',textContent:'Wan 3.0'},
  ];
  let markup='',sorted=false;
  const options={querySelector:()=>null,querySelectorAll:()=>[],insertAdjacentHTML:(_p,html)=>{markup=html;}};
  const menu={querySelector:selector=>selector.includes('.model-picker-options')?options:null};
  const wrap={querySelector:selector=>selector==='.custom-select-menu'?menu:null,classList:{toggle(){}}};
  const select={options:models,selectedIndex:0,closest:()=>wrap};
  const ctx=vm.createContext({
    $:()=>select,customSelectSearchable:()=>true,syncCustomSelect(){},
    modelPickerOptionHtml:(_id,model,index,selected)=>'<button data-index="'+index+'" aria-selected="'+selected+'">'+model.textContent+'</button>',
    sortDopePerformanceOptions(){sorted=true;},
  });
  vm.runInContext(studio.slice(start,end),ctx);
  ctx.rebuildCustomSelect('model');
  assert.doesNotMatch(markup,/<details|Custom admin name|Seedance 2\.0|Wan 3\.0/);
  assert.deepEqual([...markup.matchAll(/data-index="(\d+)"/g)].map(m=>Number(m[1])),[0,2]);
  assert.equal(sorted,true);
});

test('search expands New, hides nonmatching models, restores collapse and supports searching the submenu name',()=>{
  const start=studio.indexOf('function filterCustomSelectOptions(');
  const end=studio.indexOf('function modelPickerSource(',start);
  const items=['MiniMax','Seedance 2.5','Wan 3.0'].map(textContent=>({textContent,style:{display:''}}));
  const count={textContent:''};
  const group={open:false,hidden:false,dataset:{groupLabel:'New Models'},contains:item=>items.indexOf(item)>0,querySelector:()=>count};
  let emptyShown=false;
  const wrap={querySelector:s=>s==='.model-picker-new-group'?group:{classList:{toggle:(_s,active)=>{emptyShown=active;}}},
    querySelectorAll:s=>s==='.model-picker-new-group'?[group]:items};
  const ctx=vm.createContext({});vm.runInContext(studio.slice(start,end),ctx);
  ctx.filterCustomSelectOptions(wrap,'Wan');
  assert.equal(group.open,true);assert.equal(group.hidden,false);assert.equal(count.textContent,'1 model');
  assert.deepEqual(items.map(x=>x.style.display),['none','none','']);
  ctx.filterCustomSelectOptions(wrap,'New');
  assert.equal(count.textContent,'2 models');
  assert.deepEqual(items.map(x=>x.style.display),['none','','']);
  ctx.filterCustomSelectOptions(wrap,'missing');
  assert.equal(group.hidden,true);assert.equal(emptyShown,true);
  ctx.filterCustomSelectOptions(wrap,'');
  assert.equal(group.open,false);assert.equal(group.hidden,false);assert.equal(emptyShown,false);
  assert.deepEqual(items.map(x=>x.style.display),['','','']);
});

test('performance sorting preserves the New submenu and ranks nested options without flattening them',()=>{
  const perf=fs.readFileSync(require.resolve('../public/dope-performance.js'),'utf8');
  const start=perf.indexOf('  function sortOptions(root)');
  const end=perf.indexOf('  async function refresh(',start);
  const option=(index,id)=>({dataset:{index:String(index)},matches:s=>s==='.custom-select-option',
    querySelector:()=>({dataset:{dopePerformance:id}})});
  const section=(children)=>({children,contains:()=>false,insertBefore(node,before){
    this.children.splice(this.children.indexOf(node),1);this.children.splice(this.children.indexOf(before),0,node);
  }});
  const pureamA=option(1,'new_a'),pureamB=option(3,'new_b'),normalA=option(0,'normal_a'),normalB=option(2,'normal_b');
  const nested=section([pureamA,pureamB]);
  const group={matches:s=>s==='.model-picker-new-group',querySelector:()=>nested};
  const empty={matches:()=>false};
  const root=section([group,normalA,normalB,empty]);
  const metrics={new_a:{successRate:50,averageLatencyMs:1000},new_b:{successRate:100,averageLatencyMs:500},
    normal_a:{successRate:0,averageLatencyMs:100},normal_b:{successRate:80,averageLatencyMs:2000}};
  const ctx=vm.createContext({metricsFor:id=>metrics[id],document:{activeElement:null}});
  vm.runInContext(perf.slice(start,end),ctx);ctx.sortOptions(root);
  assert.deepEqual(root.children,[group,normalB,normalA,empty]);
  assert.deepEqual(nested.children,[pureamB,pureamA]);
});

test('Retired New and Newly Listed models stay absent even from stale picker data',()=>{
  const a=studio.indexOf('function rebuildCustomSelect(id){'),b=studio.indexOf('function syncCustomSelect(id){',a);
  let markup='';
  const optionsRoot={querySelector:()=>null,querySelectorAll:()=>[],insertAdjacentHTML:(_,html)=>{markup=html;}};
  const menu={querySelector:s=>s.includes('.model-picker-options')?optionsRoot:null};
  const wrap={querySelector:s=>s==='.custom-select-menu'?menu:null,classList:{toggle(){}}};
  const select={options:[{value:'normal',textContent:'Normal'},{value:'huiqu_a123',textContent:'Renamed by admin'},{value:'new_sd20_abc',textContent:'Existing New'},{value:'huiqu_b123',textContent:'Wan'}],selectedIndex:1,closest:()=>wrap};
  const ctx=vm.createContext({$:()=>select,customSelectSearchable:()=>true,syncCustomSelect(){},modelPickerOptionHtml:(_id,o,i)=>'<button data-index="'+i+'">'+o.textContent+'</button>'});
  vm.runInContext(studio.slice(a,b),ctx);ctx.rebuildCustomSelect('model');
  assert.doesNotMatch(markup,/<details|Renamed by admin|Existing New|Wan/);
  assert.deepEqual([...markup.matchAll(/data-index="(\d+)"/g)].map(m=>+m[1]),[0]);
});

test('OpenPix, Final and New models are no longer separate submenus',()=>{
 const start=studio.indexOf('function rebuildCustomSelect(id){'),end=studio.indexOf('function syncCustomSelect(id){',start);
 let markup='';
 const options={querySelector:()=>null,querySelectorAll:()=>[],insertAdjacentHTML:(_p,html)=>markup=html};
 const menu={querySelector:s=>s.includes('.model-picker-options')?options:null};
 const wrap={querySelector:s=>s==='.custom-select-menu'?menu:null,classList:{toggle(){}}};
 const select={options:[{value:'normal',textContent:'Existing'},{value:'latest_123',textContent:'Kling'},{value:'newmodel_456',textContent:'Magi'},{value:'final_family_wan_fixed',textContent:'Wan Fixed'},{value:'huiqu_old',textContent:'Retired'}],selectedIndex:1,closest:()=>wrap};
 const ctx=vm.createContext({$:()=>select,customSelectSearchable:()=>true,syncCustomSelect(){},modelPickerOptionHtml:(_id,m,i)=>'<button data-index="'+i+'">'+m.textContent+'</button>'});
 vm.runInContext(studio.slice(start,end),ctx);ctx.rebuildCustomSelect('model');
 assert.doesNotMatch(markup,/<details|Retired/);
 assert.deepEqual([...markup.matchAll(/data-index="(\d+)"/g)].map(m=>+m[1]),[0,1,2,3]);
});

test('selecting OpenPix MiniMax H3 resets the picker to 30s at 672p',()=>{
 const fields={};
 for(const id of ['duration','resolution','resolutionControl','ratio','model','cost','premiumDesktopLink']){
  fields[id]={value:'',innerHTML:'',classList:{add(){},remove(){},toggle(){}}};
 }
 const {publicVideoModel}=require('../src/provider_models');
 const {contract,publicId}=require('../src/openpix_catalog');
 const spec=contract('MiniMax-H3');
 const m=publicVideoModel({provider:'openpix',publicModelId:publicId('MiniMax-H3'),label:'MiniMax H3',...spec,openpix:spec,aspectRatios:['16:9','9:16'],referenceCapabilities:{}});
 fields.model.value=m.id;fields.duration.value='15';fields.resolution.value='768p';
 let quote;
 const ctx=vm.createContext({$:id=>fields[id],config:{pricing:[m]},renderGatewayVideoSettings(){},showModelWarning(){},escapeHtml:String,ensureCustomSelect(){},syncCustomSelect(){},updateCost(){quote=[fields.duration.value,fields.resolution.value];}});
 vm.runInContext(studio.slice(studio.indexOf('function renderDurations('),studio.indexOf('function renderGatewayVideoSettings(')),ctx);
 ctx.renderDurations(true);
 assert.equal(fields.duration.value,'30');assert.equal(fields.resolution.value,'672p');
 assert.deepEqual(quote,['30','672p']);
 fields.resolution.value='768p';ctx.renderDurations(false);
 assert.equal(fields.duration.value,'15');assert.doesNotMatch(fields.duration.innerHTML,/value="30"/);
 fields.resolution.value='672p';ctx.renderDurations(false);
 assert.equal(fields.duration.value,'30');
});

test('favorite-only filtering combines saved stars with search and expands matching latest groups',()=>{
  const start=studio.indexOf('function filterCustomSelectOptions('),end=studio.indexOf('function modelPickerSource(',start);
  const item=(textContent,favorite)=>{const row={hidden:false,querySelector:()=>({getAttribute:()=>String(favorite)})};return {textContent,style:{},row,closest:()=>row};};
  const items=[item('Seedance',true),item('MiniMax',false),item('MAGI',true)];
  const count={},empty={classList:{toggle(){}}};
  const group={open:false,hidden:false,dataset:{groupLabel:'Latest Models'},contains:el=>el===items[2],querySelector:()=>count};
  const wrap={dataset:{favoritesOnly:'true'},querySelector:()=>empty,querySelectorAll:s=>s==='.model-picker-new-group'?[group]:items};
  const ctx=vm.createContext({});vm.runInContext(studio.slice(start,end),ctx);
  ctx.filterCustomSelectOptions(wrap,'');
  assert.deepEqual(items.map(x=>x.row.hidden),[false,true,false]);assert.equal(group.open,true);
  ctx.filterCustomSelectOptions(wrap,'Seedance');assert.deepEqual(items.map(x=>x.row.hidden),[false,true,true]);assert.equal(group.hidden,true);
  wrap.dataset.favoritesOnly='false';ctx.filterCustomSelectOptions(wrap,'');assert.deepEqual(items.map(x=>x.row.hidden),[false,false,false]);assert.equal(group.open,false);
});

test('recommended filter is independent of personal favorites and combines with search',()=>{
  const start=studio.indexOf('function filterCustomSelectOptions('),end=studio.indexOf('function modelPickerSource(',start);
  const item=(textContent,recommended,favorite)=>{const row={hidden:false,dataset:{recommended:String(recommended)},querySelector:()=>({getAttribute:()=>String(favorite)})};return {textContent,style:{},row,closest:()=>row};};
  const items=[item('Seedance',true,false),item('MiniMax',false,true),item('MAGI',true,true)];
  const empty={classList:{toggle(){}}},wrap={dataset:{recommendedOnly:'true'},querySelector:()=>empty,querySelectorAll:s=>s==='.model-picker-new-group'?[]:items};
  const ctx=vm.createContext({});vm.runInContext(studio.slice(start,end),ctx);
  ctx.filterCustomSelectOptions(wrap,'');assert.deepEqual(items.map(x=>x.row.hidden),[false,true,false]);
  ctx.filterCustomSelectOptions(wrap,'MAGI');assert.deepEqual(items.map(x=>x.row.hidden),[true,true,false]);
  wrap.dataset.recommendedOnly='false';wrap.dataset.favoritesOnly='true';ctx.filterCustomSelectOptions(wrap,'');assert.deepEqual(items.map(x=>x.row.hidden),[true,false,false]);
});

test('model and favorite clicks still select the correct option after flattening',()=>{
  const start=studio.indexOf("menu.addEventListener('click',e=>{\n      const star=");
  const end=studio.indexOf('\n    });',start);
  assert.ok(start>=0&&end>start);
  let click,changes=0,closed=0,favorites=0;
  const wrap={classList:{remove(){}}};
  const menu={open:true,addEventListener:(_type,handler)=>{click=handler;},close(){closed++;this.open=false;}};
  const select={selectedIndex:0,dispatchEvent(){changes++;}};
  const ctx=vm.createContext({menu,wrap,select,id:'model',trigger:{setAttribute(){}},
    HTMLDialogElement:Object,Event:class{},syncCustomSelect(){},toggleVideoFavorite(){favorites++;}});
  vm.runInContext(studio.slice(start,end)+'\n    });',ctx);
  const option={dataset:{index:'3'}},star={dataset:{modelId:'final_family_wan_fixed'}};
  const event=kind=>({stopPropagation(){},target:{closest(selector){
    if(selector==='.video-model-favorite')return kind==='favorite'?star:null;
    if(selector==='.custom-select-option')return kind==='model'?option:null;
    return null;
  }}});
  click(event('favorite'));
  assert.equal(favorites,1);assert.equal(changes,0);
  click(event('model'));
  assert.equal(select.selectedIndex,3);assert.equal(changes,1);assert.equal(closed,1);
});

test('billing filters use metadata rather than model names and combine with favorites',()=>{
  const a=studio.indexOf('function filterCustomSelectOptions('),b=studio.indexOf('function modelPickerSource(',a);
  const rows=['per_video','per_second','unknown'].map((billingCategory,i)=>({dataset:{billingCategory,recommended:String(i===0)},querySelector:()=>({getAttribute:()=>String(i!==2)})}));
  const options=rows.map((row,i)=>({textContent:'Same family '+i,style:{},closest:()=>row}));
  const wrap={dataset:{billingFilter:'per_second',favoritesOnly:'true'},querySelectorAll:s=>s==='.model-picker-new-group'?[]:options,querySelector:()=>null};
  const ctx=vm.createContext({});vm.runInContext(studio.slice(a,b),ctx);ctx.filterCustomSelectOptions(wrap,'');
  assert.deepEqual(rows.map(r=>r.hidden),[true,false,true]);
  wrap.dataset.billingFilter='per_video';wrap.dataset.recommendedOnly='true';ctx.filterCustomSelectOptions(wrap,'');
  assert.deepEqual(rows.map(r=>r.hidden),[false,true,true]);
  wrap.dataset.billingFilter='all';wrap.dataset.favoritesOnly='false';wrap.dataset.recommendedOnly='false';ctx.filterCustomSelectOptions(wrap,'');
  assert.deepEqual(rows.map(r=>r.hidden),[false,false,false]);
});
test('picker preferences are scoped to the signed-in account',()=>{
  const a=studio.indexOf('function readVideoPickerPreferences('),b=studio.indexOf('function syncVideoPickerPreferences(',a);
  const ctx=vm.createContext({});vm.runInContext(studio.slice(a,b),ctx);
  const store={getItem:k=>k.endsWith('.1')?'{"billing":"per_second","sort":"highest"}':null};
  assert.equal(JSON.stringify(ctx.readVideoPickerPreferences('1',store)),'{"billing":"per_second","sort":"highest"}');
  assert.equal(JSON.stringify(ctx.readVideoPickerPreferences('2',store)),'{"billing":"all","sort":"recommended"}');
});
test('price sorting uses comparable clip credits for All and credits/sec for metered, with missing last',()=>{
  const a=studio.indexOf('function pickerCreditNumber('),b=studio.indexOf('function modelPickerTags(',a);
  const models=[{id:'one',billingMode:'per_second',billingRateCredits:8,durations:[{seconds:10}]},{id:'two',billingMode:'per_request',billingRateCredits:70,durations:[{seconds:5}]},{id:'three',billingMode:'per_second',billingRateCredits:4,durations:[{seconds:25}]},{id:'unknown',dynamicCost:true}];
  const ctx=vm.createContext({modelPickerSource:(_,i)=>models[i]});vm.runInContext(studio.slice(a,b),ctx);
  const row=i=>({dataset:{index:String(i)},matches:s=>s.includes('.video-model-row')});
  const root={children:models.map((_,i)=>row(i)),insertBefore(node,before){this.children.splice(this.children.indexOf(node),1);this.children.splice(this.children.indexOf(before),0,node);}};
  ctx.sortVideoPickerPrices(root,'cheapest','all');assert.deepEqual(root.children.map(r=>+r.dataset.index),[1,0,2,3]);
  ctx.sortVideoPickerPrices(root,'highest','all');assert.deepEqual(root.children.map(r=>+r.dataset.index),[2,0,1,3]);
  root.children.find(r=>r.dataset.index==='1').hidden=true;
  ctx.sortVideoPickerPrices(root,'cheapest','per_second');assert.deepEqual(root.children.slice(0,2).map(r=>+r.dataset.index),[2,0]);
});

test('Kling Flash catalog drives eleven-second-only UI and disables Generate without references',()=>{
  const {mediaModels,VIDEO_GROUP}=require('../src/openpix_catalog');
  const {serializeProviderModel,publicVideoModel}=require('../src/provider_models');
  const id='kling-v4.0-flash';
  const row=mediaModels({success:true,group_ratio:{[VIDEO_GROUP]:1},data:[{model_name:id,enable_groups:[VIDEO_GROUP],supported_endpoint_types:['openai-video'],quota_type:1,model_price:.08}]},{[VIDEO_GROUP]:{ids:new Set([id]),fingerprint:'v'}},.1)[0];
  const model=publicVideoModel(serializeProviderModel({id:1,provider:'openpix',provider_model_id:id,public_model_id:row.publicModelId,label:row.label,media_type:'video',enabled:1,available:1,options_json:JSON.stringify(row.options)}));
  const field=()=>({value:'',innerHTML:'',classList:{toggle(){},add(){},remove(){}}});
  const fields=Object.fromEntries(['model','duration','ratio','resolution','resolutionControl','generateBtn','cost'].map(id=>[id,field()]));
  fields.model.value=model.id;fields.duration.value='5';fields.resolution.value='720p';
  const ctx=vm.createContext({config:{pricing:[model]},$:id=>fields[id],escapeHtml:String,
    renderGatewayVideoSettings(){},showModelWarning(){},ensureCustomSelect(){},syncCustomSelect(){},
    updateCost(){},currentVideoModel:()=>model,referenceItems:[],videoReferenceItems:[],audioReferenceItems:[],
    videoSubmissionInFlight:false,videoReferenceRestoreInFlight:false,reviewedVideoPriceRequired:()=>false});
  vm.runInContext(studio.slice(studio.indexOf('function renderDurations('),studio.indexOf('function renderGatewayVideoSettings(')),ctx);
  vm.runInContext(studio.slice(studio.indexOf('function missingRequiredVideoReferences('),studio.indexOf('async function fetchQuote(')),ctx);
  ctx.renderDurations(false,false);
  assert.equal(fields.duration.value,'11');
  assert.match(fields.duration.innerHTML,/value="11"/);
  assert.doesNotMatch(fields.duration.innerHTML,/value="(?:5|10)"/);
  assert.match(fields.ratio.innerHTML,/<option>1:1<\/option>/);
  assert.equal(fields.generateBtn.disabled,true);
  ctx.referenceItems.push({role:'image_references'});
  ctx.syncVideoGenerateButton();
  assert.equal(fields.generateBtn.disabled,false);
  ctx.referenceItems.pop();
  ctx.syncVideoGenerateButton();
  assert.equal(fields.generateBtn.disabled,true);
});


test('video submission unlocks after acknowledgement even while refresh is pending, keeping scene references',async()=>{
  const fields=Object.fromEntries(['generateBtn','genMsg','prompt','model','duration','resolution','ratio','videoGenerationMode','videoGenerateAudio','resolutionControl','videoModeControl'].map(id=>[id,{value:'',disabled:false,setAttribute(){},removeAttribute(){},classList:{contains:()=>false}}]));
  fields.prompt.value='Scene one';
  const ref={key:'fresh-1',kind:'fresh',role:'image_references',file:{},filename:'character.jpg'};
  const refs=[ref],posted=[];
  let releaseRefresh,ackFirst;
  const refresh=new Promise(resolve=>{releaseRefresh=resolve;});
  const acknowledged=new Promise(resolve=>{ackFirst=resolve;});
  class FakeForm { constructor(){this.entries=[];} append(...args){this.entries.push(args);} }
  const ctx=vm.createContext({$:id=>fields[id],FormData:FakeForm,referenceItems:refs,videoReferenceItems:[],audioReferenceItems:[],reusedReferenceGenerationId:null,
    currentVideoModel:()=>({id:'kling'}),reviewedVideoPriceFor:()=>null,reviewedVideoPriceRequired:()=>false,
    validateClientReferenceSelection(){},prepareGenerationPrompt:async()=>fields.prompt.value,
    uploadReferencesDirect:async()=>null,postFormWithProgress:async(_url,form)=>{posted.push(form.entries);return {user:{},generation:{id:posted.length,status:'processing'}};},
    syncUser(){},showReferenceNotices(){},updatePromptCounts(){},me:null,
    syncVideoGenerateButton(){fields.generateBtn.disabled=vm.runInContext('videoSubmissionInFlight',ctx)||!refs.length;},
    loadGenerations(){ackFirst();return refresh;},loadDashboard:()=>refresh,loadCredits:()=>refresh});
  const start=studio.indexOf('let videoSubmissionInFlight=false'),end=studio.indexOf('function aspectValue(',start);
  vm.runInContext(require('node:fs').readFileSync(require.resolve('../public/characters.js'),'utf8'),ctx);
  vm.runInContext(studio.slice(start,end),ctx);
  const first=ctx.createGeneration();
  assert.equal(fields.generateBtn.disabled,true);
  await ctx.createGeneration(); // double click during the first submission must not charge again
  await acknowledged;
  assert.equal(fields.generateBtn.disabled,false);
  assert.equal(fields.prompt.value,'');
  assert.equal(refs[0],ref);
  assert.equal(posted.length,1);
  fields.prompt.value='Scene two';
  const second=ctx.createGeneration();
  // Both jobs may be acknowledged before the first gallery refresh finishes.
  for(let i=0;i<20&&posted.length<2;i++)await Promise.resolve();
  assert.equal(posted.length,2);
  assert.equal(posted[1].find(([key])=>key==='prompt')[1],'Scene two');
  assert.equal(posted[1].find(([key])=>key==='images')[1],ref.file);
  releaseRefresh();
  await Promise.all([first,second]);
  assert.equal(fields.generateBtn.disabled,false);
});
