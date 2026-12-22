'use strict';

const fail=message=>{throw Object.assign(new Error(message),{statusCode:400});};

// Use the selected model's published limits on the actual uploaded/reused bytes.
function validateReferenceFiles(capabilities,input,{deferImageFit=false}={}){
  for(const kind of ['image','video','audio']){
    const cap=capabilities?.[kind]||{},files=input[kind+'s']||[];
    let totalSeconds=0;
    for(const file of files){
      if(!Buffer.isBuffer(file.data)||!file.data.length)fail('The reference '+kind+' is empty.');
      if(cap.maxBytes>0&&file.data.length>cap.maxBytes)
        fail('Each reference '+kind+' must be '+(cap.maxBytes/1024/1024)+' MB or smaller.');
      const mime=String(file.mimeType||'').toLowerCase();
      const format=({'image/jpeg':'jpg','audio/mpeg':'mp3','audio/mp3':'mp3','audio/x-wav':'wav','audio/wave':'wav','audio/vnd.wave':'wav','video/quicktime':'mov'})[mime]||mime.split('/')[1];
      if(cap.formats?.length&&!cap.formats.some(f=>String(f).toLowerCase().replace('jpeg','jpg')===format))
        fail('Unsupported reference '+kind+' format. Allowed formats are '+cap.formats.join(', ')+'.');
      if(kind==='image'&&(cap.minPixels||cap.maxPixels||cap.maxAspectRatio)){
        let shape;
        try{shape=require('./image_canvas').dimensions(file.data,mime);}catch{}
        if(!shape||!shape.width||!shape.height)fail('Cannot verify reference image dimensions. Upload a valid image.');
        if(deferImageFit)continue;
        const {width,height}=shape;
        if((cap.minPixels&&Math.min(width,height)<cap.minPixels)||(cap.maxPixels&&Math.max(width,height)>cap.maxPixels))
          fail('Reference images must have each side between '+cap.minPixels+' and '+cap.maxPixels+' pixels.');
        if(cap.maxAspectRatio&&Math.max(width,height)/Math.min(width,height)>cap.maxAspectRatio)
          fail('Reference image long-to-short side ratio must be at most '+cap.maxAspectRatio+':1.');
      }
      if(kind==='image'||!(cap.minSeconds>0||cap.maxSeconds>0||cap.maxTotalSeconds>0))continue;
      let seconds;
      try{
        const {mp3Seconds,wavSeconds}=require('./wxksai_references');
        seconds=kind==='video'?require('./vercel_models').mp4Seconds(file.data):format==='mp3'?mp3Seconds(file.data):wavSeconds(file.data);
      }catch{}
      if(!Number.isFinite(seconds)||seconds<=0)fail('Cannot verify reference '+kind+' duration. Upload a valid file.');
      if(cap.minSeconds>0&&seconds<cap.minSeconds-0.01)fail('Each reference '+kind+' must be at least '+cap.minSeconds+' seconds.');
      if(cap.maxSeconds>0&&seconds>cap.maxSeconds+0.01)fail('Each reference '+kind+' must be at most '+cap.maxSeconds+' seconds.');
      totalSeconds+=seconds;
    }
    if(cap.maxTotalSeconds>0&&totalSeconds>cap.maxTotalSeconds+0.01)
      fail('Reference '+kind+' files must be at most '+cap.maxTotalSeconds+' seconds in total.');
  }
}
module.exports={validateReferenceFiles};
