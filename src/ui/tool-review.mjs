import {english, statusText} from './locale.mjs'
import {maskSecrets} from '../core/privacy.mjs'

const t=(zh,en)=>english?en:zh
const visible=text=>maskSecrets(text).replace(/[\u202a-\u202e\u2066-\u2069]/g,c=>'\\u'+c.charCodeAt(0).toString(16))

export function reviewHeader(row,{el,icon,coloredPatch}) {
  const {batch,fileReview:file}=row
  const title=file
    ? (file.operation==='create'?t('新建 ','Create '):t('修改 ','Edit '))+file.path
    : statusText(row.title)
  const heading=el('div','review-heading')
  const name=el('h2','',visible(title))
  const tail=el('span','review-waiting')
  heading.append(icon(file?'FileText':'Wrench'),name,tail)
  if (batch?.total>1) heading.append(el('span','review-position',batch.index+' / '+batch.total))
  const detail=visible(row.detail??'')
  // The heading already identifies this file. Put the actual change in view
  // even when the preview only has room for two or three lines.
  const hunk=file && /^Index: [^\n]*\n=+\n--- [^\n]*\n\+\+\+ [^\n]*\n(?=@@ )/.exec(detail)
  const body=hunk?detail.slice(hunk[0].length):detail
  const patch=!!hunk
  const visibleDiff=file?.operation==='create'?body.replace(/^@@ [^\n]*\n/,''):body
  const contents=patch?coloredPatch(visibleDiff):el('pre','',body)
  contents.tabIndex=0
  const details=el('details','review-details')
  const summary=el('summary','',patch?t('查看差异','Review changes'):t('查看参数','Review arguments'))
  if (patch) {
    summary.append(el('b','added','+'+(body.match(/^\+/gm)?.length??0)),
      el('b','removed','−'+(body.match(/^-/gm)?.length??0)))
  }
  details.append(summary,contents)
  details.open=true
  const note=el('p','review-scope',file
    ?t('仅写入此文件，可在「变更」中撤销。','One file. Undo from Changes.')
    :t('参数将交给该工具，外部操作可能无法撤销。','The tool receives these arguments. External changes may be irreversible.'))
  if (Number.isFinite(row.expiresAt)) {
    const until=new Date(row.expiresAt).toLocaleTimeString(english?'en-GB':'zh-CN',{hour12:false})
    note.append(el('span','',t('有效至 ','Expires at ')+until))
  }
  return [heading,details,note]
}

export function declinedNote(tool) {
  const n=tool.skipped??0
  return t('未获批准，本轮已停止。'+(n?'同批剩余 '+n+' 项未执行。':''),
    'Not approved. This turn stopped.'+(n?' Skipped '+n+' more '+(n===1?'operation.':'operations.'):''))
}

export function reviewActions(form,row,invoke) {
  // Form values may have arbitrary names. Never use them as control flags.
  let pending=false
  form.addEventListener('keydown',event=>{
    if (event.isComposing || event.keyCode===229) return
    if (event.key==='Escape') {
      event.preventDefault()
      document.getElementById('prompt').focus()
    }
    if (event.key==='Enter' && (event.repeat || event.target.tagName==='INPUT'))
      event.preventDefault()
  })
  form.addEventListener('click',event=>{
    if (event.detail>1 && event.target.closest('button')) {
      event.preventDefault()
      event.stopPropagation()
    }
  },true)
  return async payload=>{
    if (pending || !form.isConnected) return
    pending=true
    const controls=[...form.querySelectorAll('button:enabled')]
    for (const button of controls) button.disabled=true
    try {await invoke('approve',{...payload,id:row.id})}
    finally {
      if (form.isConnected) {
        pending=false
        for (const button of controls) button.disabled=false
      }
    }
  }
}
