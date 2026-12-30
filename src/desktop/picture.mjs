import {open} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {inspectImage,inlineImage} from '../models/image-input.mjs'

const hint='请选择一张可正常读取的 PNG 或 JPEG 图片。'
function activePid(engine){
  if(!engine)throw Error('请先选择并加载支持图片的本地模型。')
  if(engine.binding&&(engine.requiresExternal||engine.photoReader))return engine.binding
  if(!engine.tuning?.vision||!Number.isSafeInteger(engine.pid)||engine.pid<=0)
    throw Error('当前模型未启用图片识别。请加载带视觉权重的 Qwen3.5，或使用配有本机视觉助手的 Qwen4。')
  return engine.pid
}

// This selection is returned only to the requesting window. Neither the
// absolute path nor a reference to the bytes is placed in Studio state.
export async function pickPicture(engine,paths,session){
  const pid=activePid(engine)
  if(paths.length!==1)throw Error(hint)
  const file=await open(paths[0],'r')
  let leased=false
  try{
    const info=await file.stat()
    if(!info.isFile()||info.size<16)throw Error(hint)
    if(session!==undefined||info.size>5*1024*1024){
      const magic=Buffer.alloc(8)
      await file.read(magic,0,8,0)
      const type=magic.toString('hex')==='89504e470d0a1a0a'?'image/png':
        magic.readUInt16BE(0)===0xffd8?'image/jpeg':null
      if(!type)throw Error(hint)
      const token=randomUUID()
      const release=()=>{
        clearTimeout(timer)
        sources.delete(token)
        void file.close().catch(()=>{})
      }
      const timer=setTimeout(release,60000).unref()
      for(const old of sources.values())old.release()
      sources.set(token,{session,pid,file,info,release,timer,pos:0})
      leased=true
      return {pid,token,type}
    }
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
  finally{if(!leased)await file.close()}
}

// File dialog selections are read sequentially by the local decoder. Never
// put an original path or a whole unbounded file in a renderer IPC message.
const sources=new Map()
export async function pictureChunk(session,engine,token,close){
  const src=sources.get(token)
  if(!src||session!==src.session||src.busy)throw Error(hint)
  if(close){src.release();return}
  src.busy=true
  try{
    if(activePid(engine)!==src.pid)throw Error(hint)
    src.timer.refresh()
    const bytes=Buffer.alloc(Math.min(1024*1024,src.info.size-src.pos))
    const {bytesRead}=await src.file.read(bytes,0,bytes.length,src.pos)
    if(!bytesRead)throw Error(hint)
    src.pos+=bytesRead
    const done=src.pos===src.info.size
    if(done){
      const info=await src.file.stat()
      if(info.size!==src.info.size||info.mtimeMs!==src.info.mtimeMs)throw Error(hint)
      src.release()
    }
    return {bytes:bytes.subarray(0,bytesRead),done}
  }catch{src.release();throw Error(hint)}
  finally{src.busy=false}
}

export function takePicture(engine,picture,queued){
  const pid=activePid(engine)
  if(queued||picture?.pid!==pid)throw Error('模型或任务已变更，请重新添加图片。')
  try{
    return inlineImage({type:'input_image',image_url:picture.url}).bytes
  }catch{throw Error(hint)}
}
