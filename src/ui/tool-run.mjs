import {english,statusText} from './locale.mjs'
import {displayText,diagnostic} from '../core/privacy.mjs'
import {localToolTitle,preview} from './tool-preview.mjs'

const $=id=>document.getElementById(id)
const t=(zh,en)=>english?en:zh
function readable(text) {
  try {
    const parsed=JSON.parse(text)
    if(parsed.content?.length && parsed.content.every(part=>part.type==='text'&&typeof part.text==='string'))
      return parsed.content.map(part=>part.text).join('\n\n')
  } catch {}
  return text
}

// Workspace names only. Do not read file contents or enumerate for external tools.
function pathPicker({el,invoke,current},session,valid) {
  let popup
  const action=(text,run)=>{
    const b=el('button','',text)
    b.type='button'
    b.onclick=run
    return b
  }
  function hide(focus=false) {
    if(!popup)return false
    const {trigger,box}=popup
    popup=null
    box.remove()
    trigger.setAttribute('aria-expanded','false')
    if(focus)trigger.focus()
    return true
  }
  for(const field of $('tool-fields').querySelectorAll('input[data-arg=path],input[data-arg=other]')){
    const label=field.closest('label'),wrap=el('div','tool-picker')
    label.before(wrap)
    const trigger=action(t('浏览','Browse'),()=>{
      const closing=popup?.trigger===trigger
      hide()
      if(closing)return
      const box=el('div','tool-browse'),bar=el('div'),list=el('div')
      trigger.setAttribute('aria-expanded','true')
      popup={trigger,box}
      const path=el('p','path')
      box.append(bar,path,list)
      wrap.append(box)
      let generation=0
      async function show(dir) {
        const ticket=++generation
        const live=()=>valid()&&popup?.box===box&&ticket===generation&&current()?.id===session
        path.textContent=diagnostic(dir)||t('工作区','Workspace')
        bar.replaceChildren()
        if(dir)bar.prepend(action('↑ '+t('上级','Up'),()=>show(dir.replace(/[^/]+\/$/,''))))
        bar.append(action(t('收起','Close'),()=>hide(true)))
        list.replaceChildren(el('p','',t('读取目录…','Loading…')))
        const names=await invoke('inspectWorkspace',{id:session,mode:'list',path:dir||'.'})
        if(!live())return
        list.replaceChildren()
        const filter=el('input')
        filter.type='search'
        filter.placeholder=t('筛选文件名','Filter names')
        filter.setAttribute('aria-label',filter.placeholder)
        bar.lastChild.before(filter)
        filter.oninput=e=>{e.stopPropagation();draw()}
        filter.onchange=e=>e.stopPropagation()
        filter.onkeydown=e=>{
          if(e.key==='Enter'&&!e.isComposing){
            e.preventDefault()
            if(!e.repeat)list.querySelector('button')?.click()
          }
        }
        function draw(){
          const q=filter.value.toLowerCase()
          const rows=names?.filter(s=>s.toLowerCase().includes(q))??[]
          list.replaceChildren(...rows.map(name=>action(diagnostic(name),()=>{
            if(!live())return
            if(name.endsWith('/'))return show(dir+name)
            field.value=dir+name
            field.dispatchEvent(new Event('input',{bubbles:true}))
            hide()
            field.focus()
          })))
          if(!rows.length)list.append(el('p','',names?t('没有匹配的文件','No matching files'):t('读取目录失败','Unable to list files')))
          if(names?.length===500)list.append(el('p','',t('只显示前 500 项','Showing the first 500 entries')))
        }
        draw()
        filter.focus()
      }
      void show('')
    })
    trigger.setAttribute('aria-expanded','false')
    trigger.setAttribute('aria-label',trigger.textContent+' · '+label.textContent)
    wrap.append(label,trigger)
  }
  return hide
}

export function openTool(server,tool,defaults,catalogId,ui) {
  const {current,invoke,insert,el,serverLabel,toolFields}=ui
  const panel=$('tool-preview'),toggle=$('tool-raw')
  const session=current()?.id
  const modal=$('inspect-dialog'),form=$('tool-test'),output=$('tool-output')
  const attach=$('tool-attach'),stop=$('tool-stop'),submit=$('tool-submit')
  const feedback=$('tool-status'),fields=$('tool-inputs')
  const local=server==='studio_local',browser=server==='browser'
  const read=toolFields(tool,defaults??{},el)
  const scope=local?t('只读工作区','Read-only workspace'):
    browser&&session?t('当前对话的浏览器','Session browser'):t('独立连接','Separate connection')
  $('tool-origin').textContent=local?scope:diagnostic(serverLabel(server))+' · '+scope
  $('tool-name').textContent=diagnostic(local?localToolTitle(tool):tool.name)
  $('tool-description').textContent=local?'':diagnostic(tool.description??'')
  $('tool-description').hidden=!$('tool-description').textContent
  $('tool-schema').textContent=diagnostic(tool.name+'\n'+JSON.stringify(tool.inputSchema,null,2))
  form.querySelector('details').open=false
  $('tool-args').value=JSON.stringify(Object.fromEntries((tool.inputSchema?.required??[]).map(
    k=>[k,defaults?.[k]??tool.inputSchema?.properties?.[k]?.default??''])),null,2)
  $('tool-scope').textContent=local
    ?t('结果仅供预览。插入草稿后仍可编辑。','Preview locally. You can edit the result in your draft.')
    :t('检查参数后再运行，外部操作可能无法撤销。','Review the arguments. External changes may be irreversible.')
  const runTitle=local?t('运行','Run'):t('确认调用','Run once')
  stop.textContent=t('停止','Stop')
  let pending,stale=false
  const valid=()=>modal.open && form.onsubmit===onSubmit
  const hidePaths=local&&session?pathPicker(ui,session,valid):()=>false
  function status(state,text) {
    feedback.dataset.state=state
    feedback.textContent=text
    feedback.hidden=!text
  }
  function clear(){
    if(pending||stale)return
    output.value=''
    output.hidden=attach.hidden=toggle.hidden=panel.hidden=true
    panel.replaceChildren()
    status('','')
    submit.textContent=runTitle
  }
  function busy(value) {
    fields.inert=value
    fields.setAttribute('aria-busy',String(value))
    submit.disabled=false
    submit.hidden=value
    stop.hidden=!value
    stop.disabled=false
  }
  async function cancel() {
    if(!pending||stop.disabled)return
    stop.disabled=true
    status('running',t('正在停止…','Stopping…'))
    await invoke('stopPanelTool',{requestId:pending})
  }
  async function onSubmit(e) {
    e.preventDefault()
    if(pending || !valid() || e.submitter!==submit)return
    hidePaths()
    if(stale) {
      modal.close()
      ui.refresh(server)
      return
    }
    clear()
    let args
    try {
      args=read()
      if(!args || typeof args!=='object'||Array.isArray(args))throw Error()
    }catch{
      return status('error',t('请输入 JSON 对象，检查重复字段和参数类型。','Use a JSON object. Check for duplicate fields or incorrect types.'))
    }
    if(current()?.id!==session)return markStale()
    pending=crypto.randomUUID()
    busy(true)
    status('running',t('正在运行…','Running…'))
    const start=performance.now()
    try {
      const value=await ui.call({id:session,name:server,tool:tool.name,args,catalogId,requestId:pending})
      if(!valid())return
      if(value.stale||current()?.id!==session)return markStale()
      if(value.stopped) {
        status('stopped',local?t('已停止。','Stopped.'):
          t('已停止等待，请先核对工具是否已执行。','Stopped waiting. Check whether the tool already ran.'))
        return
      }
      const text=displayText(readable(value.text))
      output.value=text
      output.hidden=!text
      output.classList.toggle('error',value.failed)
      const elapsed=((performance.now()-start)/1000).toFixed(1)+' s'
      if(value.failed) {
        status('error',t('工具返回错误，请核对参数。','The tool reported an error. Check the arguments.'))
        return
      }
      if(local&&!value.truncated) {
        const view=preview(el,tool.name,text)
        if(view) {
          panel.replaceChildren(view)
          toggle.hidden=false
          showSource(false)
        }
      }
      attach.hidden=!session || !text.trim() || value.truncated
      const result=value.truncated?t('仅展示部分结果，请缩小范围','Partial result. Narrow the request'):
        text.trim()?t('已完成','Done'):t('已完成，无文本结果','Done. No text result')
      status(value.truncated?'stopped':'done',result+' · '+elapsed)
      submit.textContent=t('再次运行','Run again')
    }catch(error){
      if(valid())status('error',diagnostic(statusText(error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/,''
      ))))
    }finally{
      pending=undefined
      if(valid())busy(false)
    }
  }
  function markStale() {
    stale=true
    status('stopped',t('工具或会话已变化。刷新后请重新核对参数。','Tool or session changed. Refresh and review the arguments.'))
    submit.textContent=t('刷新列表','Refresh tools')
  }
  clear()
  busy(false)
  form.onsubmit=onSubmit
  form.onkeydown=e=>{
    if(e.key==='Escape'&&!e.isComposing&&hidePaths(true))e.preventDefault()
    if(e.key==='Enter'&&!e.isComposing&&(e.target.tagName==='INPUT'||e.repeat))e.preventDefault()
  }
  fields.oninput=clear
  fields.onchange=clear
  fields.onclick=e=>{if(e.target===$('tool-mode'))hidePaths()}
  function showSource(source) {
    panel.hidden=source
    output.hidden=!source
    toggle.textContent=source?t('返回预览','Preview'):t('原始数据','Source')
    toggle.setAttribute('aria-pressed',String(source))
  }
  toggle.onclick=()=>showSource(output.hidden)
  stop.onclick=cancel
  modal.oncancel=e=>{
    if(pending){e.preventDefault();void cancel()}
  }
  modal.onclose=()=>{if(!modal.open)void cancel()}
  attach.onclick=()=>{
    if(attach.hidden||pending||current()?.id!==session||!valid())return
    const text=output.value
    modal.close()
    insert(text)
  }
  modal.showModal()
  ;(fields.querySelector('input:enabled,select:enabled,textarea:enabled')??$('tool-name')).focus()
}
