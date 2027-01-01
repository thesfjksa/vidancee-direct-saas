'use strict';

const {SPECS: AIVID_MODELS} = require('./aivid_models.js');
const {isMuse,isRetiredMusePublicId}=require('./openpix_catalog');

// Retire CMM-Mini, Origin Standard and AIVID from customer-facing selections without deleting
// historical generations or altering other models' permissions/prices.
const CMM_MINI = /(?:^|[^a-z0-9])cmm[\s_.-]*mini(?=$|[^a-z0-9])/i;
// Keep pricing and routing for retired CMM Mini and Origin Standard jobs,
// but block their public listing and new requests.
const RETIRED_IDS = new Set(['seedance_2_0_mini', 'minimax_h3_origin_standard', 'minimax_beast', 'minimax_h3', 'cmmtools_origin_2_0', 'muse_video_2_sv28', 'muse_video_2_channel_1', 'muse_video_2_auto', ...AIVID_MODELS.map(model => model.id)]);
function isRetiredModel(model) {
  // Retire NOV AI specifically; do not remove Muse 2 from another provider.
  if(model?.provider==='novai'&&!['exclusive_video_sv47','cinema_video_sv4'].includes(model.publicModelId||model.id))return true;
  const names=typeof model==='string'?[model]:[
    model?.id,model?.publicModelId,model?.providerModelId,model?.label,model?.name,
  ];
  // Hide stale OpenPix Muse rows immediately, including saved client IDs.
  // Do not match the Muse family/label: Oairegbox remains independent.
  if(names.some(isRetiredMusePublicId)||(model?.provider==='openpix'&&isMuse(model.providerModelId)))return true;
  // EveAPIs uses the same upstream ID as the retired native CMM Mini,
  // but is a separate paid route. Exempt only the exact provider/route
  // identity, not a bare legacy ID or any other provider's model.
  const eveMini=model?.provider==='eveapis'&&model.publicModelId==='final_seedance_2_0_mini'&&
    model.providerModelId==='seedance_2_0_mini';
  return names.some(v=>typeof v==='string' &&
    ((RETIRED_IDS.has(v.toLowerCase())&&!(eveMini&&v==='seedance_2_0_mini')) || CMM_MINI.test(v)));
}
module.exports={isRetiredModel};
