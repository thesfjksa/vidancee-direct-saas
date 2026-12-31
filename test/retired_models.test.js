'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {isRetiredModel}=require('../src/retired_models.js');

test('retire CMM-Mini by current ID, external endpoint or custom display label',()=>{
  for(const id of ['cmm-mini','cmm_mini','CMM Mini','CMM.Mini','studio_cmm-mini','fal_cmm_mini_1','seedance_2_0_mini']){
    assert.equal(isRetiredModel(id),true,id);
  }
  assert.equal(isRetiredModel({publicModelId:'model_27',providerModelId:'fal-ai/some-image',label:'CMM-Mini'}),true);
  assert.equal(isRetiredModel({publicModelId:'cmm_mini',label:'Other name'}),true);
  for(const value of ['MiniMax H3','nano-banana-mini','cmm-model','mini alone','cmm-millennium','dope_seedance_2_0_mini_720p','longai_seedance_2_0_mini','api888_doubao_seedance_2_0_mini']){
    assert.equal(isRetiredModel(value),false,value);
  }
  assert.equal(isRetiredModel({publicModelId:'fal_ai_flux_2',label:'FLUX 2'}),false);
});

test('retire all AIVID Premium model IDs while preserving other providers',()=>{
  for(const id of ['aivid_seedance_2_0_mini','aivid_seedance_2_0','aivid_seedance_2_0_fast','aivid_seedance_2_5']){
    assert.equal(isRetiredModel(id),true,id);
    assert.equal(isRetiredModel({publicModelId:id,label:'Custom Admin name'}),true,id);
  }
  for(const id of ['minimax_h3_cinematic','minimax_h3_origin',
    'dope_seedance_2_0_mini_720p','longai_seedance_2_0_mini','api888_doubao_seedance_2_0_mini']){
    assert.equal(isRetiredModel(id),false,id);
  }
});

test('retire Origin Standard and Beast by exact ID without retiring Origin Fast',()=>{
  assert.equal(isRetiredModel('minimax_h3_origin_standard'),true);
  assert.equal(isRetiredModel({id:'minimax_h3_origin_standard',label:'Custom name'}),true);
  assert.equal(isRetiredModel('minimax_h3_origin'),false);
  assert.equal(isRetiredModel('minimax_beast'),true);
  assert.equal(isRetiredModel({id:'minimax_beast',label:'Renamed by admin'}),true);
  assert.ok(require('../src/pricing').getCost('minimax_beast',10,'768p')>0);
  assert.equal(require('../src/pricing').h3VgenvTier('minimax_beast'),'quality');
});

test('EveAPIs fixed-price Mini is not the retired CMM Mini despite matching upstream ID',()=>{
  const eve={provider:'eveapis',publicModelId:'final_seedance_2_0_mini',
    providerModelId:'seedance_2_0_mini',label:'Seedance 2.0 Mini'};
  assert.equal(isRetiredModel(eve),false);
  assert.equal(isRetiredModel('seedance_2_0_mini'),true);
  assert.equal(isRetiredModel({...eve,provider:'vgenv'}),true);
  assert.equal(isRetiredModel({...eve,publicModelId:'other_model'}),true);
  assert.equal(isRetiredModel({...eve,label:'CMM Mini'}),true);
  assert.equal(isRetiredModel('final_family_seedance_2_0_mini_fixed'),false);
});

test('retire only requested MiniMax models without affecting other variants',()=>{
  const {publicId}=require('../src/openpix_catalog');
  for(const id of ['minimax_h3','minimax_beast','cmmtools_origin_2_0']){
    assert.equal(isRetiredModel(id),true);
    assert.equal(isRetiredModel({publicModelId:id,label:'Renamed'}),true);
  }
  assert.equal(isRetiredModel({provider:'openpix',providerModelId:'MiniMax-H3',publicModelId:publicId('MiniMax-H3')}),false);
  assert.equal(isRetiredModel(publicId('MiniMax-H3')),false);
  assert.equal(isRetiredModel({provider:'other',providerModelId:'MiniMax-H3',publicModelId:'other_h3'}),false);
  for(const id of ['minimax_h3_origin','minimax_h3_cinematic'])assert.equal(isRetiredModel(id),false);
  assert.ok(require('../src/pricing').getCost('minimax_h3',5,'480p')>0);
  assert.ok(require('../src/pricing').getCost('cmmtools_origin_2_0',5,'480p')>0);
});

test('retire NOV AI models regardless of renamed labels, but not other Muse 2 providers',()=>{
  for(const id of ['muse_video_2_sv28','muse_video_2_channel_1']){
    assert.equal(isRetiredModel(id),true);
    assert.equal(isRetiredModel({publicModelId:id,label:'Custom name'}),true);
  }
  assert.equal(isRetiredModel({provider:'novai',publicModelId:'future-model'}),true);
  assert.equal(isRetiredModel({provider:'novai',publicModelId:'muse_video_2_auto'}),false);
  assert.equal(isRetiredModel('muse_video_2_auto'),false);
  assert.equal(isRetiredModel('muse_video_2'),false);
  assert.equal(isRetiredModel({provider:'oairegbox',publicModelId:'muse_video_2',label:'Muse 2'}),false);
});
