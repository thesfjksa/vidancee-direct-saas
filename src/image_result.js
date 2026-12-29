'use strict';
const {checkOutputUrl,readBounded,imageMime}=require('./provider/vercel');
async function download(client,raw){
  let url=checkOutputUrl(raw);
  for(let i=0;i<4;i++){
    const r=await client.fetch(url,{redirect:'manual',signal:AbortSignal.timeout(60000)});
    if(r.status>=300&&r.status<400&&r.headers.get('location')){
      await r.body?.cancel();
      url=checkOutputUrl(new URL(r.headers.get('location'),url).href);
      continue;
    }
    if(!r.ok)throw Error('Image download failed.');
    const data=await readBounded(r,48*1024*1024);
    return {data,mimeType:imageMime(data)};
  }
  throw Error('Too many image redirects.');
}
async function imageResult(client,items,combine=false){
  if(!Array.isArray(items)||!items.length)throw Error('Image result unavailable.');
  if(!combine||items.length===1)return download(client,items[0].url);
  // Image Studio stores one file. Assemble up to four results at
  // native resolution, omitting the optional duplicate contact sheet.
  const sharp=require('sharp'),tiles=[];
  let width=0,height=0;
  for(const item of items.filter(i=>!i.is_grid&&i.type!=='grid').slice(0,4)){
    const {data}=await download(client,item.url);
    const meta=await sharp(data,{limitInputPixels:16000000}).metadata();
    width=Math.max(width,meta.width);height=Math.max(height,meta.height);
    tiles.push(data);
  }
  if(!tiles.length||width*height>16000000)throw Error('Invalid image dimensions.');
  const data=await sharp({create:{width:width*2,height:height*Math.ceil(tiles.length/2),channels:3,background:'white'}})
    .composite(tiles.map((input,i)=>({input,left:(i%2)*width,top:Math.floor(i/2)*height}))).png().toBuffer();
  return {data,mimeType:'image/png'};
}
module.exports={imageResult};
