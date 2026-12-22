'use strict';
const {dimensions}=require('./image_canvas');
const {validateReferenceFiles}=require('./reference_limits');

// Fit a copy for this generation. Never rewrite a previous generation's file.
async function fitReference(file,cap,reused=false){
  if(!cap?.minPixels&&!cap?.maxPixels&&!cap?.maxAspectRatio)return file;
  const field=reused?'image_data':'data';
  const data=file[field],mimeType=reused?file.mime_type:file.mimeType;
  const input={images:[{data,mimeType}]};
  validateReferenceFiles({image:cap},input,{deferImageFit:true});
  const {width,height}=dimensions(data,mimeType);
  const {minPixels:min=1,maxPixels:max=16384,maxAspectRatio:ratio=Infinity}=cap;
  const long=Math.max(width,height),short=Math.min(width,height);
  if(short>=min&&long<=max&&long/short<=ratio)return file;

  // Scale only as far as needed. Pad extreme ratios instead of enlarging
  // a thin strip to a multi-megapixel canvas or cropping reference details.
  const scale=Math.min(max/long,Math.max(1,min/short),Math.max(1,min*ratio/long));
  const w=Math.max(1,Math.round(width*scale)),h=Math.max(1,Math.round(height*scale));
  const dx=Math.max(0,min-w,Math.ceil(h/ratio)-w);
  const dy=Math.max(0,min-h,Math.ceil(w/ratio)-h);
  let bytes;
  try{
    const image=require('sharp')(data,{limitInputPixels:64*1024*1024});
    const meta=await image.metadata();
    if(meta.pages>1||'image/'+meta.format!==mimeType)throw Error('Unsupported reference');
    const swap=meta.orientation>=5&&meta.orientation<=8;
    image.autoOrient().resize(swap?h:w,swap?w:h,{fit:'fill'});
    const [padX,padY]=swap?[dy,dx]:[dx,dy];
    if(dx||dy)image.extend({left:Math.floor(padX/2),right:Math.ceil(padX/2),
      top:Math.floor(padY/2),bottom:Math.ceil(padY/2),background:'#000'});
    if(meta.format==='jpeg')image.jpeg({quality:95,chromaSubsampling:'4:4:4'});
    if(meta.format==='webp')image.webp({quality:95});
    bytes=await image.toBuffer();
  }catch{
    throw Object.assign(Error('Cannot resize this reference image. Upload a smaller, valid still image.'),{statusCode:400});
  }
  validateReferenceFiles({image:cap},{images:[{data:bytes,mimeType}]});
  return {...file,[field]:bytes};
}
module.exports={fitReference};
