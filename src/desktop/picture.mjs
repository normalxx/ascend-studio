import {open} from 'node:fs/promises'
import {inspectImage,inlineImage} from '../models/image-input.mjs'

const hint='请选择 5 MiB 以内的单张 PNG 或 JPEG，最多 3 百万像素。'
function activePid(engine){
  if(!engine?.tuning?.vision||!Number.isSafeInteger(engine.pid)||engine.pid<=0)
    throw Error('请在模型参数中启用配套的视觉权重。')
  return engine.pid
}

// This selection is returned only to the requesting window. Neither the
// absolute path nor a reference to the bytes is placed in Studio state.
export async function pickPicture(engine,paths){
  const pid=activePid(engine)
  if(paths.length!==1)throw Error(hint)
  const file=await open(paths[0],'r')
  try{
    const info=await file.stat()
    if(!info.isFile()||info.size<16||info.size>5*1024*1024)throw Error(hint)
    const bytes=Buffer.alloc(info.size+1)
    let pos=0
    while(pos<bytes.length){
      const a=await file.read(bytes,pos,bytes.length-pos,pos)
      if(!a.bytesRead)break
      pos+=a.bytesRead
    }
    if(pos!==info.size)throw Error(hint)
    const data=bytes.subarray(0,pos)
    const {kind}=inspectImage(data)
    return {pid,url:'data:image/'+kind+';base64,'+data.toString('base64')}
  }catch{throw Error(hint)}
  finally{await file.close()}
}

export function takePicture(engine,picture,queued){
  const pid=activePid(engine)
  if(queued||picture?.pid!==pid)throw Error('模型或任务已变更，请重新添加图片。')
  try{
    return inlineImage({type:'input_image',image_url:picture.url}).bytes
  }catch{throw Error(hint)}
}
