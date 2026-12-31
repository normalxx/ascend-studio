import {preparePicture} from './prepare-picture.mjs'
import {externalPhotoIssue} from '../core/photo-target.mjs'
// Image drafts exist only in this window until removed or submitted once.
// Bind them to the session and native process that was active when attached.
export function imageComposer({$,tr,worker:currentWorker,toast,refresh,validate}){
  function pid(session){
    const worker=currentWorker(session)
    return worker?.binding??(worker?.tuning?.vision?worker.pid:undefined)
  }
  let item,busy=false,serial=0
  const prompt=$('prompt'),strip=$('pending-picture'),preview=$('picture-thumbnail')
  const hint='请选择一张可正常读取的 PNG 或 JPEG 图片。'
  const reader=$('picture-reader'),label=$('picture-label')
  function showTarget(session,hasFiles){
    const issue=reader.value||item.requiresExternal
      ? externalPhotoIssue(session,prompt.value,hasFiles)
      : currentWorker(session)?.photoReader && prompt.value.trim().length>7000
        ? '请简短描述图片问题，分开发送较长的文本附件。' : ''
    label.toggleAttribute('data-blocked',!!issue)
    label.toggleAttribute('data-external',!!reader.value)
    const notice=issue?tr(issue):item.dimensions+' · '+tr(reader.value?'发送前确认':
      item.requiresExternal?'选择图片分析模型':'仅本轮本地识别')
    if(label.textContent!==notice)label.textContent=notice
    reader.title=reader.selectedOptions[0]?.text||''
    return !issue
  }
  reader.onchange=()=>{if(item?.url)refresh()}
  function clear(){
    serial++
    busy=false
    item=null
    reader.replaceChildren()
    label.textContent=''
    label.removeAttribute('data-blocked')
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
    if(item&&(item.id!==session?.id||item.pid!==active||
      item.restricted!==!!(session?.offline||session?.location==='local'))){
      clear()
      toast(tr('模型或任务已变更，请重新添加图片。'))
    }
  }
  function take(session){
    if(!item)return
    if(item.id!==session?.id||item.pid!==pid(session))throw Error(tr('模型或任务已变更，请重新添加图片。'))
    const value={pid:item.pid,url:item.url,reader:reader.value,original:item.original}
    clear()
    return value
  }
  async function stage(session,load){
    if(!pid(session))return toast(tr(currentWorker(session)?
      '当前模型未启用图片识别。请加载带视觉权重的 Qwen3.5，或使用配有本机视觉助手的 Qwen4。':
      '请先选择并加载支持图片的本地模型。'),true)
    if(item||busy)return toast(tr('请先移除已添加的图片。'),true)
    const key=++serial
    const id=session.id,worker=pid(session)
    item={id,pid:worker,restricted:!!(session.offline||session.location==='local')}
    busy=true
    label.removeAttribute('data-external')
    label.textContent=tr('正在本机处理图片…')
    reader.hidden=preview.hidden=true
    strip.hidden=false
    refresh()
    try{
      const source=await load(worker)
      const {url,pid:loaded,original}=await preparePicture(id,source)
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
      item.original=original
      preview.src=url
      preview.hidden=false
      const extent=w+' × '+h
      item.dimensions=original&&original!==extent?original+' → '+extent:extent
      const local=currentWorker(session)
      item.requiresExternal=local?.requiresExternal
      reader.replaceChildren(new Option(item.requiresExternal?tr('选择图片分析模型'):local?.photoReader||tr('本机识别'),''),
        ...size.choices.map(c=>new Option(c.label,c.key)))
      reader.options[0].disabled=!!item.requiresExternal
      if(source.reader&&size.choices.some(c=>c.key===source.reader))reader.value=source.reader
      reader.hidden=false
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
    if(files.length!==1||!/^image\/(?:png|jpeg)$/.test(file.type))
      return toast(tr(hint),true)
    return stage(session,worker=>({file,type:file.type,pid:worker}))
  }
  return {sync,take,paste,stage,get attached(){return !!item?.url},ready:(s,running,hasFiles=false)=>!item||(
    !busy&&!!item.url&&item.id===s?.id&&item.pid===pid(s)&&showTarget(s,hasFiles)&&
    !running&&(!item.requiresExternal||!!reader.value))}
}
