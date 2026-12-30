// Image drafts exist only in this window until removed or submitted once.
// Bind them to the session and native process that was active when attached.
export function imageComposer({$,tr,pid,toast,refresh,validate}){
  let item,busy=false,serial=0
  const prompt=$('prompt'),strip=$('pending-picture'),preview=$('picture-thumbnail')
  const hint='请选择 5 MiB 以内的单张 PNG 或 JPEG，最多 3 百万像素。'
  function clear(){
    serial++
    busy=false
    item=null
    preview.removeAttribute('src')
    if(prompt.dataset.picture)prompt.placeholder=prompt.dataset.picture
    prompt.removeAttribute('data-picture')
    strip.hidden=true
  }
  function sync(session){
    const active=pid(session)
    const label=tr(active?'添加文本文件或图片':'添加文本文件')
    $('attach').title=label
    $('attach').setAttribute('aria-label',label)
    if(item&&(item.id!==session?.id||item.pid!==active)){
      clear()
      toast(tr('模型或任务已变更，请重新添加图片。'))
    }
  }
  function take(session){
    if(!item)return
    if(item.id!==session?.id||item.pid!==pid(session))throw Error(tr('模型或任务已变更，请重新添加图片。'))
    const value={pid:item.pid,url:item.url}
    clear()
    return value
  }
  async function stage(session,load){
    if(!pid(session))return toast(tr('请在模型参数中启用配套的视觉权重。'),true)
    if(item||busy)return toast(tr('请先移除已添加的图片。'),true)
    const key=++serial
    const id=session.id,worker=pid(session)
    item={id,pid:worker}
    busy=true
    refresh()
    try{
      const {url,pid:loaded}=await load(worker)
      if(serial!==key)return
      if(loaded!==worker||!/^data:image\/(?:png|jpeg);base64,/.test(url))throw Error()
      const size=await validate(id,{url,pid:worker})
      if(serial!==key)return
      if(!size)throw Error()
      const img=new Image()
      img.src=url
      await img.decode()
      if(serial!==key)return
      const w=img.naturalWidth,h=img.naturalHeight
      if(w!==size.w||h!==size.h)throw Error()
      item.url=url
      preview.src=url
      $('picture-label').textContent=w+' × '+h+' · '+tr('仅本轮本地识别')
      prompt.dataset.picture=prompt.placeholder
      prompt.placeholder=tr('想了解这张图片的哪些内容？')
      strip.hidden=false
      prompt.focus()
    }catch{
      if(serial!==key)return
      clear()
      toast(tr(hint),true)
    }finally{
      if(serial===key)busy=false
      refresh()
    }
  }
  $('picture-remove').onclick=()=>{clear();refresh();prompt.focus()}
  function paste(e,session){
    const files=Array.from(e.clipboardData?.files||[])
    if(!files.some(f=>f.type.startsWith('image/')))return
    e.preventDefault()
    const file=files[0]
    if(files.length!==1||!/^image\/(?:png|jpeg)$/.test(file.type)||file.size>5*1024*1024)
      return toast(tr(hint),true)
    return stage(session,worker=>new Promise((resolve,reject)=>{
      const reader=new FileReader()
      reader.onload=()=>resolve({url:reader.result,pid:worker})
      reader.onerror=reader.onabort=reject
      reader.readAsDataURL(file)
    }))
  }
  return {sync,take,paste,stage,ready:(s,running)=>!item||(
    !busy&&!running&&!!item.url&&item.id===s?.id&&item.pid===pid(s))}
}
