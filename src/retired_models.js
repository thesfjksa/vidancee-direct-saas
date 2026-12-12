'use strict';

const {SPECS: AIVID_MODELS} = require('./aivid_models.js');
const {RETIRED_LINE_D,RETIRED_LINE_D_PUBLIC_ID,MINI_LINE_E,publicId}=require('./openpix_catalog');

// Retire CMM-Mini, Origin Standard and AIVID from customer-facing selections without deleting
// historical generations or altering other models' permissions/prices.
const CMM_MINI = /(?:^|[^a-z0-9])cmm[\s_.-]*mini(?=$|[^a-z0-9])/i;
// Keep pricing and routing for retired CMM Mini and Origin Standard jobs,
// but block their public listing and new requests.
const RETIRED_IDS = new Set([RETIRED_LINE_D_PUBLIC_ID,publicId(MINI_LINE_E),'seedance_2_0_mini', 'minimax_h3_origin_standard', 'minimax_beast', 'minimax_h3', 'cmmtools_origin_2_0', ...AIVID_MODELS.map(model => model.id)]);
function isRetiredModel(model) {
  if(model?.provider==='openpix'&&[RETIRED_LINE_D,MINI_LINE_E].includes(model.providerModelId))return true;
  const names=typeof model==='string'?[model]:[
    model?.id,model?.publicModelId,model?.providerModelId,model?.label,model?.name,
  ];
  // EveAPIs uses the same upstream ID as the retired native CMM Mini,
  // but is a separate paid route. Exempt only the exact provider/route
  // identity, not a bare legacy ID or any other provider's model.
  const eveMini=model?.provider==='eveapis'&&model.publicModelId==='final_seedance_2_0_mini'&&
    model.providerModelId==='seedance_2_0_mini';
  return names.some(v=>typeof v==='string' &&
    ((RETIRED_IDS.has(v.toLowerCase())&&!(eveMini&&v==='seedance_2_0_mini')) || CMM_MINI.test(v)));
}
module.exports={isRetiredModel};
