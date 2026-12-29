import {english} from './locale.mjs'

export function deviceTest(invoke) {
  const $=id=>document.getElementById(id)
  const dialog=$('limits-dialog'),action=$('measure-device'),details=$('measure-result')
  const backend=$('backend-choice'),size=$('window-size')
  let enabled,session,running=false,measurement,receipt
  const label=(a,b)=>english?b:a
  const name=key=>Array.from(backend.options).find(x=>x.value===key)?.textContent || key

  function refresh() {
    $('measure-field').hidden=!enabled || backend.value!=='auto'
    if(!enabled||running)return
    if(measurement && measurement.context!==size.valueAsNumber)clear()
    action.disabled=!size.validity.valid
  }

  function clear(reset=false) {
    receipt=reset?null:undefined
    measurement=null
    details.replaceChildren()
  }
  function lock(value) {
    running=value
    for(const node of [size,backend,$('limits-reset'),$('limits-save')])node.disabled=value
    action.disabled=false
    action.textContent=value?label('停止测速','Stop test'):label('本机测速','Compare devices')
  }
  async function stop(){
    if(!running)return
    action.disabled=true
    await invoke('cancelComparison')
  }
  function resultLine(text){
    const div=document.createElement('div')
    div.textContent=text
    details.append(div)
  }
  action.onclick=async()=>{
    if(running)return stop()
    if(!enabled||!size.reportValidity())return
    const id=session, context=size.valueAsNumber
    clear()
    lock(true)
    details.textContent=label('正在检测设备…','Checking devices…')
    try {
      const result=await invoke('compareDevices',{id,context})
      if(!dialog.open||session!==id)return
      details.replaceChildren()
      if(!result||result.cancelled)return
      measurement={context}
      receipt=result.receipt
      resultLine(result.preferred?
        label('自动推荐 ','Recommended ')+name(result.preferred)+label('，保存后生效。','. Save to apply.'):
        label('可比较的结果不足，保留原设置。','Too few matching results. No change.'))
      const states={
        invalid:label('答案未通过','Answer failed'),
        different:label('输出不同','Different output'),
        capacity:label('容量不足','Insufficient memory'),
        timeout:label('超时','Timed out'),
        failed:label('无法运行','Unavailable'),
      }
      const scores=document.createElement('details')
      const title=document.createElement('summary')
      const best=result.rows.find(r=>r.backend+'/'+r.device===result.preferred)
      title.textContent=(best?best.rate+' tok/s · ':'')+label('查看对比','Show comparison')
      scores.append(title)
      for(const row of result.rows){
        const key=row.backend+'/'+row.device
        const line=document.createElement('div')
        line.className='device-score'
        const who=document.createElement('span'),speed=document.createElement('span')
        who.textContent=name(key)
        speed.textContent=row.status==='ok'?row.rate+' tok/s':states[row.status]
        line.append(who,speed)
        if(key===result.preferred)line.classList.add('preferred')
        scores.append(line)
      }
      const note=document.createElement('small')
      note.textContent=label('两次热运行的平均耗时，含输入处理，不含加载。','Two warm runs including prompt processing, excluding load.')
      if(best)note.textContent+=' '+best.input+' → '+best.output+' tokens'
      scores.append(note)
      details.append(scores)
    } finally {
      lock(false)
      refresh()
    }
  }
  dialog.addEventListener('close',()=>{session=null;void stop()})
  return {
    open(id,available,saved){
      session=id
      enabled=available
      clear()
      if(saved && saved.context===size.valueAsNumber){
        measurement={context:saved.context}
        resultLine(label('上次推荐 ','Last recommendation ')+name(saved.backend+'/'+saved.device))
      }
    },
    step(event){
      if(running&&session===event.id)details.textContent=event.index+' / '+event.total+' · '+name(event.backend+'/'+event.device)
    },
    refresh,
    reset:()=>clear(true),
    selection:()=>enabled && backend.value==='auto'?receipt:undefined,
    get running(){return running},
  }
}
