// Only the inference copy is sized to the native workers' image contract.
// File and clipboard inputs have no byte, dimension or pixel-count cutoff.
function diskStream(id,token){
  let done=false
  const release=()=>{if(!done)void window.studio.invoke('pictureChunk',{id,token,close:true}).catch(()=>{})}
  const stream=new ReadableStream({
    async pull(controller){
      const part=await window.studio.invoke('pictureChunk',{id,token})
      controller.enqueue(part.bytes)
      if(part.done){done=true;controller.close()}
    },
    cancel:release,
  })
  return {stream,release}
}

function fit(w,h){
  const paddedW=Math.max(w,h/16,16),paddedH=Math.max(h,w/16,16)
  const scale=Math.min(1,4096/paddedW,4096/paddedH,Math.sqrt(3*1024*1024/(paddedW*paddedH)))
  const width=Math.max(1,Math.floor(w*scale)),height=Math.max(1,Math.floor(h*scale))
  return {width,height,cw:Math.max(width,16,Math.ceil(height/16)),ch:Math.max(height,16,Math.ceil(width/16))}
}

export async function preparePicture(id,source){
  if(source.url)return source // An already validated draft restored after a cancelled send.
  const disk=source.token?diskStream(id,source.token):null
  const stream=disk?.stream??source.file.stream()
  let decoder,frame
  try{
    decoder=new ImageDecoder({type:source.type,data:stream,preferAnimation:false})
    await decoder.tracks.ready
    if(decoder.tracks.selectedTrack?.animated)throw Error()
    frame=(await decoder.decode({frameIndex:0})).image
    const w=frame.displayWidth,h=frame.displayHeight
    const {width,height,cw,ch}=fit(w,h)
    const canvas=document.createElement('canvas')
    canvas.width=cw
    canvas.height=ch
    const ctx=canvas.getContext('2d',{alpha:false})
    ctx.fillStyle='white'
    ctx.fillRect(0,0,cw,ch)
    ctx.imageSmoothingQuality='high'
    ctx.drawImage(frame,Math.floor((cw-width)/2),Math.floor((ch-height)/2),width,height)
    frame.close()
    // Re-encode visible pixels only. EXIF/GPS, comments and file names do not
    // travel with the image, including when a remote reader is selected.
    let blob=await new Promise(resolve=>canvas.toBlob(resolve,source.type,0.95))
    for(const quality of [0.92,0.84,0.7]){
      if(blob&&blob.size<=5*1024*1024)break
      blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality))
    }
    if(!blob)throw Error()
    const url=await new Promise((resolve,reject)=>{
      const reader=new FileReader()
      reader.onload=()=>resolve(reader.result)
      reader.onerror=reject
      reader.readAsDataURL(blob)
    })
    return {url,pid:source.pid,original:w+' × '+h}
  }finally{
    frame?.close()
    decoder?.close()
    disk?.release()
  }
}
