import {cacheLines} from '../core/cache.mjs'
import {readLabel,readLink} from './read-link.mjs'
import {outcome,outputHint,quoteState,revealStep,stepTitle,recoveryFolder} from './tool-history.mjs'
import {rankTools} from '../core/tool-search.mjs'
import {toolLabel,failedChecks} from './tool-label.mjs'
import { tr, english, statusText } from './locale.mjs'
import { displayText, diagnostic, folderLabel } from '../core/privacy.mjs'
import {uniqueJson} from '../models/strict-json.mjs'
import {localToolTitle} from './tool-preview.mjs'

const $=id=>document.getElementById(id)
const t=(zh,en)=>english ? en : zh
const tabs={
  results:t('成果','Results'), files:t('文件','Files'),
  activity:t('过程','Activity'), tools:t('工具','Tools')
}
const time=ms=>ms<1000 ? ms+' ms' : (ms/1000).toFixed(1)+' s'
const short=value=>diagnostic(typeof value==='string'?value:JSON.stringify(value??''))
const status={
  running:t('进行中','Running'), inProgress:t('进行中','Running'), pending:t('待执行','Pending'),
  declined:t('未获批准','Not approved'), waiting:t('等待中','Waiting'), completed:t('完成','Done'), failed:t('失败','Failed'),
  partial:t('部分完成','Partial'), paused:t('待续写','Paused'), interrupted:t('已停止','Stopped'), skipped:t('跳过','Skipped')
}
export function deliveries(s) {
  const rows=new Map()
  for(const m of s.messages) for(const c of m.changes??[]) {
    if(c.undone) continue
    const key=c.path.replaceAll('\\','/').toLowerCase()
    const versions=rows.get(key)?.versions??[]
    rows.delete(key)
    rows.set(key,{m,c,versions:[{m,c},...versions]})
  }
  return [...rows.values()].reverse()
}

// A bounded, read-only preview. Never interpret spreadsheet formulas.
export function delimitedRows(source,delimiter) {
  const rows=[]
  let cells=[],part='',quoted=false,cut=false
  function finishCell() {
    if(cells.length>=36 || part.length>1600)cut=true
    if(cells.length<36)cells.push(part.slice(0,1600))
    part=''
  }
  function finishRow() {
    finishCell()
    rows.push(cells)
    cells=[]
  }
  for(let i=0;i<source.length;i++){
    const c=source[i]
    if (quoted) {
      if(c!=='"')part+=c
      else if(source[i+1]==='"'){part+='"';i++}
      else quoted=false
    } else if(c==='"'&&!part)quoted=true
    else if(c===delimiter)finishCell()
    else if(c==='\r'||c==='\n') {
      if(c==='\r'&&source[i+1]==='\n')i++
      finishRow()
      if(rows.length===150){cut ||= i+1<source.length;break}
    } else part+=c
  }
  if(part||cells.length)finishRow()
  return {rows,cut}
}
function documentPreview(el,md,path,text) {
  const node=el('div','desk-doc prose')
  if(/\.(md|markdown)$/i.test(path)) {
    // Use the chat parser. HTML and remote images are disabled.
    node.innerHTML=md.render(text)
    return node
  }
  const {rows,cut}=delimitedRows(text.replace(/^\uFEFF/,''),/\.tsv$/i.test(path)?'\t':',')
  const table=el('table')
  for(const [i,values] of rows.entries()) {
    const r=el('tr')
    for(const cell of values)r.append(el(i?'td':'th','',cell))
    table.append(r)
  }
  node.append(table)
  if(cut)node.append(el('p','desk-meta',t('表格仅显示部分数据，可切换到原文。','Partial table. See source for the full text.')))
  return node
}

// Typing lists names locally. Only an explicit selection captures file contents.
function setupReferences(ui) {
  const {el,icon,button,current,invoke}=ui
  const input=$('prompt'), list=el('div','')
  list.id='file-hints'
  list.popover='manual'
  list.role='listbox'
  list.ariaLabel=t('引用工作区文件','Add a workspace file')
  input.setAttribute('aria-controls',list.id)
  input.setAttribute('aria-autocomplete','list')
  document.body.append(list)
  let generation=0,index=0,items=[],loading=false
  function hide() {
    generation++
    items=[]
    loading=false
    if(list.matches(':popover-open'))list.hidePopover()
    input.removeAttribute('aria-activedescendant')
  }
  function place(){
    const rect=$('chat-form').getBoundingClientRect()
    list.style.left=Math.round(rect.left)+'px'
    const below=innerHeight-rect.bottom>190
    list.style.top=below?Math.round(rect.bottom+5)+'px':'auto'
    list.style.bottom=below?'auto':Math.round(innerHeight-rect.top+5)+'px'
    list.style.width=Math.min(rect.width,440)+'px'
    list.style.maxHeight=Math.max(62,Math.min(274,below?innerHeight-rect.bottom-15:rect.top-62))+'px'
  }
  function highlight(pos) {
    index=(pos+items.length)%items.length
    for(const [i,node] of items.entries())node.ariaSelected=String(index===i)
    input.setAttribute('aria-activedescendant',items[index].id)
    items[index].scrollIntoView({block:'nearest'})
  }
  async function suggest(e){
    hide()
    if(e?.isComposing || document.activeElement!==input || input.selectionStart!==input.selectionEnd)return
    const s=current(),end=input.selectionEnd,draft=input.value
    const match=draft.slice(0,end).match(/(?:^|[\s，。；：、(（]|[\u3400-\u9fff])@([^@\n\\:*?"<>|]{0,160})$/u)
    if(!s || !match)return
    const term=match[1],start=end-term.length-1,dir=term.slice(0,term.lastIndexOf('/')+1)
    const query=term.slice(dir.length).toLowerCase()
    if(dir.startsWith('/') || dir.split('/').includes('..'))return
    const request=++generation
    const valid=()=>request===generation && current()?.id===s.id && current().workspace===s.workspace &&
      input.value===draft && input.selectionEnd===end && document.activeElement===input
    loading=true
    // Send only the folder and filter to the local workspace reader.
    if(query)await new Promise(resolve=>setTimeout(resolve,70))
    if(!valid())return
    const page=await invoke('inspectWorkspace',{id:s.id,mode:'suggest',path:dir||'.',query})
    if(!valid())return
    loading=false
    const matches=page?.entries??[]
    if(!matches.length){hide();return}
    async function pick(name){
      if(!valid() || loading)return
      const path=dir+name
      let snippet='@'+path
      if(!name.endsWith('/')){
        loading=true
        const file=await invoke('inspectWorkspace',{id:s.id,mode:'reference',path})
        if(!valid())return
        if(!file || !ui.references.add([file])){hide();return}
        snippet=''
      }
      hide()
      input.setRangeText(snippet,start,end,'end')
      input.dispatchEvent(new Event('input'))
    }
    items=matches.map((name,i)=>{
      const b=button('',()=>pick(name))
      b.type='button'
      b.tabIndex=-1
      b.id='file-choice-'+i
      b.role='option'
      b.onmousedown=e=>e.preventDefault()
      b.onmousemove=()=>{if(index!==i)highlight(i)}
      b.append(icon(name.endsWith('/')?'Folder':'FileText'),el('span','path',diagnostic(name)))
      return b
    })
    list.replaceChildren(el('div','',t('引用到草稿 · 点击文件图标可预览','Add to draft · Click a file icon to preview')),...items)
    place()
    list.showPopover()
    highlight(0)
  }
  input.addEventListener('input',suggest)
  input.addEventListener('blur',hide)
  input.addEventListener('pointerdown',hide)
  input.addEventListener('keydown',e=>{
    if(e.isComposing || e.keyCode===229 || e.defaultPrevented || (!items.length&&!loading))return
    if(e.key==='Escape'){e.preventDefault();hide();return}
    if(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey)return
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
      e.preventDefault()
      if(items.length)highlight(index+(e.key==='ArrowUp'?-1:1))
    } else if(e.key==='Tab'||e.key==='Enter') {
      e.preventDefault()
      if(!loading && !e.repeat)items[index]?.click()
    } else if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))hide()
  },true)
  window.addEventListener('resize',hide)
  $('chat-form').addEventListener('submit',hide,true)
  return hide
}

export function createDock(ui) {
  const {el,button,icon,ico,invoke,insert,toast,openPage,coloredPatch,confirmAction,
    testTool,serverLabel,getState,current}=ui
  const panel=$('work-dock'),toggle=$('dock-toggle'),content=$('dock-content')
  const queue=$('followups')
  let folderPosition
  const clearReference=setupReferences(ui)
  let fileSearch,toolPath,owner,tab='results',version=0,dir='',picked=null,showAll=false
  let latest=[], queueKey='', timelineKey='', resultKey='', toolCatalog=null
  const valid=id=>id===version && owner===current()?.id && !panel.hidden
  const row=(...nodes)=>{
    const r=el('div','desk-row')
    r.append(...nodes.filter(Boolean))
    return r
  }
  const label=(text,kind='')=>el('span','desk-meta '+kind,text)
  const action=(symbol,title,fn,cls='desk-action')=>{
    const b=button('',fn,cls)
    b.append(icon(symbol),el('span','',title))
    return b
  }
  const block=(title,note)=>{
    const node=el('div','desk-empty')
    node.append(icon(tab==='tools'?'Blocks':tab==='activity'?'ListChecks':'FolderOpen'),
      el('strong','',title),el('p','',note))
    return node
  }
  function goBack() {
    picked=null
    if(tab==='files' && fileSearch?.owner===owner){
      const previous=fileSearch
      fileSearch=null
      void folder(previous.path,previous)
    }else select(tab)
  }
  function releaseSearch() {
    if(owner && tab==='files' && !panel.hidden)
      void invoke('inspectWorkspace',{id:owner,mode:'release'}).catch(()=>{})
    fileSearch=null
  }
  function close() {
    releaseSearch()
    version++
    panel.hidden=true
    toggle.setAttribute('aria-expanded','false')
    $('workspace').classList.remove('with-dock')
    panel.classList.remove('wide')
    $('dock-size').setAttribute('aria-pressed','false')
    content.replaceChildren()
    picked=null
  }
  function select(key,path) {
    toolPath=path
    if (!current()) return
    if (key!=='files') releaseSearch()
    fileSearch=null
    tab=key
    picked=null
    version++
    toggle.setAttribute('aria-expanded','true')
    panel.hidden=false
    $('workspace').classList.add('with-dock')
    for(const b of $('dock-tabs').children)
      b.setAttribute('aria-pressed', String(b.dataset.tab===tab))
    content.scrollTop=0
    if(tab==='results') results()
    if(tab==='activity') activity()
    if(tab==='files') void folder(dir)
    if(tab==='tools') void tools(false,true)
  }
  const show=(key,path,mode,changeId)=>{
    if(key==='read'){
      const read=path
      select('activity')
      return inspect(read.path,null,'text',{read})
    }
    if(key) {
      select(key)
      if(key==='activity' && path?.turn)revealStep(content,path)
      const target=latest.find(it=>it.c.path===path || (changeId && it.versions.some(v=>v.c.id===changeId)))
      if(key==='results' && target)void inspect(path,target,mode,null,changeId)
    }
    else if(!panel.hidden)close()
    else select(latest.length?'results':current()?.messages.length?'activity':'files')
  }
  for(const [key,text] of Object.entries(tabs)) {
    const btn=button(text,()=>select(key),'desk-tab')
    btn.dataset.tab=key
    if(key==='tools') {
      const mac=window.studio.macOS
      btn.setAttribute('aria-keyshortcuts',mac?'Meta+Shift+K':'Control+Shift+K')
      btn.title=text+(mac?' · ⇧⌘K':' · Ctrl+Shift+K')
    }
    $('dock-tabs').append(btn)
  }
  toggle.onclick=()=>show()
  $('workspace').addEventListener('pointerdown',e=>{
    if(!panel.hidden && innerWidth<1200 && !panel.contains(e.target) &&
       !toggle.contains(e.target) && !e.target.closest('dialog'))close()
  })
  $('dock-close').onclick=()=>{close();toggle.focus()}
  $('dock-size').onclick=()=>{
    const wide=panel.classList.toggle('wide')
    $('dock-size').setAttribute('aria-pressed',String(wide))
  }
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]') || toggle.hidden)return
    if((event.ctrlKey || (window.studio.macOS && event.metaKey && !event.altKey && !event.shiftKey)) && event.key.toLowerCase()==='j') {
      event.preventDefault()
      show()
    } else if(event.key==='Escape' && !panel.hidden && !document.querySelector(':popover-open')) {
      if(picked)goBack()
      else {close();toggle.focus()}
    }
  })

  function results() {
    const counts=latest.length
    const nodes=[row(el('strong','',t('本次会话','This chat')),label(counts+t(' 个文件',' files')))]
    if(!counts) nodes.push(block(t('还没有成果','No files yet'),
      t('写入工作区的文件会集中显示在这里。','Files written in this chat will appear here.')),
      action('FolderOpen',t('浏览工作区','Browse workspace'),()=>select('files')))
    for(const item of latest) {
      const {c,versions}=item
      const card=el('div','desk-card')
      const open=action('FileCode2',folderLabel(c.path),()=>inspect(c.path,item),'desk-filename')
      open.title=diagnostic(c.path)
      const info=versions.length>1?versions.length+t(' 次变更',' changes'):
        c.created?t('新建','Created'):t('已修改','Modified')
      const patch=String(c.patch??'').split('\n')
      const added=patch.filter(l=>/^\+(?!\+\+)/.test(l)).length
      const removed=patch.filter(l=>/^-(?!--)/.test(l)).length
      card.append(row(open,label(info)),row(label(c.path.includes('/')||c.path.includes('\\')?diagnostic(c.path):t('变更行数','Lines changed'),'path'),
        label('+'+added,'good'),label('−'+removed,'minus')))
      const actions=row(action('FileText',t('查看','View'),()=>inspect(c.path,item)),
        action('GitBranch',t('差异','Diff'),()=>inspect(c.path,item,'diff')))
      if(isPage(c.path,item))actions.prepend(play(item))
      card.append(actions)
      nodes.push(card)
    }
    content.replaceChildren(...nodes)
  }
  const isPage=(path,item)=>item?.m?.flow?.kind==='react'
    ? path==='src/App.tsx' : /\.(?:html?|xhtml)$/i.test(path)
  function play(item) {
    return action('Play',t('预览','Preview'),()=>openPage(item.c.path,{
      id:owner,messageId:item.m.id,changeId:item.c.id
    }),'desk-action accent')
  }
  function fileLink(path,title,line) {
    const file=action('FileText',diagnostic(title),()=>inspect(path,
      latest.find(item=>item.c.path===path),'text',{line}),'desk-link')
    file.title=diagnostic(path)
    return file
  }
  function filterField(placeholder) {
    const field=el('input','desk-filter')
    field.type='search'
    field.placeholder=placeholder
    field.setAttribute('aria-label',placeholder)
    field.maxLength=160
    return field
  }
  async function folder(path,previous) {
    const request=++version,root=current().workspace
    const position=folderPosition?.path===path && folderPosition.root===root ? folderPosition:null
    dir=path
    let kind=previous?.kind ?? 'text', global=previous?.global ?? !path
    const field=filterField(t('输入关键词，回车搜索','Type a query and press Enter'))
    field.value=previous?.query ?? ''
    const list=el('div','desk-list')
    const up=()=>folder(path.replace(/[^/]+\/$/,''))
    const header=row(path?ico('ArrowUp',t('返回上级','Up one folder'),up):icon('Folder'),
      el('strong','path',diagnostic(path || t('工作区','Workspace'))),
      ico('RefreshCw',t('刷新','Refresh'),()=>folder(dir)))
    const modes=row()
    modes.classList.add('desk-search-modes')
    const scope=path?button('',()=>{
      global=!global
      sync()
      if(field.value.trim())void find()
    },'desk-action'):null
    const kinds=[['text',t('全文','Text')],['file',t('文件名','Files')],['symbol',t('定义','Symbols')]]
    for(const [id,name] of kinds) {
      const b=button(name,()=>{
        kind=id
        sync()
        if(field.value.trim())void find()
        else field.focus()
      },'desk-action')
      b.dataset.kind=id
      modes.append(b)
    }
    if(scope)modes.append(scope)
    function sync() {
      for(const b of modes.querySelectorAll('[data-kind]')){
        b.classList.toggle('active',b.dataset.kind===kind)
        b.setAttribute('aria-pressed',String(b.dataset.kind===kind))
      }
      if(scope) {
        scope.textContent=global?t('整个工作区','Workspace'):t('当前目录','This folder')
        scope.title=t('切换搜索范围','Switch search scope')
        scope.setAttribute('aria-pressed',String(global))
      }
    }
    sync()
    const search=ico('Search',t('搜索','Search'),()=>find())
    const input=row(field,search)
    input.classList.add('desk-query')
    content.replaceChildren(header,input,modes,list)
    let searchId=0
    async function draw(start=1,revision,focus=false,typing=false,anchor) {
      const ticket=++searchId,query=field.value.trim()
      const fresh=()=>valid(request)&&current().workspace===root&&ticket===searchId
      list.replaceChildren(label(t('正在读取…','Loading…')))
      if(typing)await new Promise(resolve=>setTimeout(resolve,90))
      if(!fresh())return
      const page=await invoke('inspectWorkspace',{id:owner,mode:'folder',path:path||'.',query,start,revision})
      if(!fresh())return
      if(!page){list.replaceChildren(label(t('无法读取目录，请刷新。','Unable to list this folder. Refresh to retry.')));return}
      folderPosition={path,root,query,start:page.start,revision:page.revision}
      const rows=page.entries
      list.replaceChildren()
      if(page.changed) {
        const notice=label(t('目录有变化，已回到第一页。','Folder changed. Back on the first page.'))
        notice.role='status'
        list.append(notice)
      }
      if(page.start>1||page.next||query) {
        const status=label((rows.length?page.start+'–'+(page.start+rows.length-1):'0')+' / '+page.total)
        status.role='status'
        const step=pos=>()=>draw(pos,page.revision,true)
        const back=button(t('上一页','Previous'),step(Math.max(1,page.start-page.limit)),'desk-action')
        const next=button(t('下一页','Next'),step(page.next),'desk-action')
        back.disabled=page.start===1
        next.disabled=!page.next
        const controls=row(status,...(back.disabled&&next.disabled?[]:[back,next]))
        controls.classList.add('folder-pager')
        list.append(controls)
        if(focus)(!next.disabled?next:!back.disabled?back:field).focus({preventScroll:true})
      }
      let target
      for(const [i,name] of rows.entries()) {
        const button=name.endsWith('/')?
          action('Folder',diagnostic(name.slice(0,-1)),()=>folder(path+name),'desk-link'):
          fileLink(path+name,name)
        const position=page.start+i
        if(!page.changed && anchor===position)target=button
        if(!name.endsWith('/'))button.addEventListener('click',()=>{
          if(fresh())folderPosition.anchor=position
        },{capture:true})
        list.append(button)
      }
      if(!rows.length)list.append(label(query?t('回车搜索子目录','Press Enter to include subfolders'):t('没有可显示的文件','No files to show')))
      content.scrollTop=list.scrollTop=0
      if(target){
        target.setAttribute('aria-current','true')
        target.focus({preventScroll:true})
        target.scrollIntoView({block:'center'})
      }
    }
    field.oninput=()=>{delete field.dataset.searching;void draw(1,undefined,false,true)}
    field.onkeydown=e=>{
      if(e.key!=='Enter'||e.isComposing)return
      e.preventDefault()
      void find()
    }
    async function find(start=1) {
      const query=field.value.trim()
      if(!query)return field.focus()
      field.dataset.searching='true'
      const ticket=++searchId
      list.replaceChildren(label(t('搜索中…','Searching…')))
      const reply=await invoke('inspectWorkspace',{id:owner,mode:'search',query,kind,start,path:global?'.':path})
      if(!valid(request)||ticket!==searchId)return
      if(!reply){delete field.dataset.searching;draw();return}
      const skipped=Object.entries(reply.excluded)
      const summary=el('details','desk-search-info')
      const end=start+reply.matches.length-1
      const range=reply.matches.length?start+'–'+end:'0'
      summary.append(el('summary','',range+t(' 处匹配',' matches')+' · '+reply.filesChecked+t(' 个文件',' files')))
      const reasons={
        ignored:t('忽略规则','Ignore rules'),protected:t('受保护','Protected'),generated:t('构建目录','Build folders'),
        links:t('链接','Links'),large:t('超过 256 KiB','Over 256 KiB'),nonSource:t('其他格式','Other formats'),
        binary:t('二进制或编码不符','Binary or non-UTF-8'),budget:t('达到扫描预算','Scan budget'),
        changed:t('扫描中有改动','Changed during scan'),rules:t('无法读取忽略规则','Unreadable ignore rules'),
        unavailable:t('不可读取','Unavailable')
      }
      summary.append(label(t('本次解析 ','Parsed ')+reply.parsed+t('，复用 ',' · Reused ')+reply.reused))
      if(skipped.length)summary.append(label(t('跳过 ','Skipped ')+skipped.map(([k,n])=>(reasons[k]??k)+' '+n).join(' · ')))
      list.replaceChildren(summary)
      if(reply.limited)list.append(label(t('结果不完整，请进入子目录后再搜。','Partial results. Search within a subfolder.')))
      if(kind==='symbol')list.append(label(t('定义按代码行识别，可用全文搜索核对。','Line-based declarations. Check Text for other uses.')))
      for(const hit of reply.matches) {
        const b=fileLink(hit.path,hit.path+(hit.line?' · '+hit.line:''),hit.line)
        if(hit.text)b.append(el('small','',hit.text))
        b.addEventListener('click',()=>{fileSearch={owner,path,kind,global,query,start}},{capture:true})
        list.append(b)
      }
      const back=start>1&&button(t('上一页','Previous'),()=>find(Math.max(1,start-40)),'desk-action')
      const next=reply.nextStart&&button(t('下一页','Next'),()=>find(reply.nextStart),'desk-action')
      if(back||next)list.append(row(back,next))
    }
    if(previous)void find(previous.start)
    else {
      field.value=position?.query??''
      await draw(position?.start,position?.revision,false,false,position?.anchor)
    }
  }
  async function reviewUndo(m,c,item,group) {
    const ticket=++version,query={id:owner,messageId:m.id,changeId:c.id,group}
    const preview=await invoke('previewUndo',query)
    if(!preview||!valid(ticket))return
    const back=ico('ArrowRight',t('返回变更','Back to changes'),()=>inspect(c.path,item,'diff',undefined,c.id))
    back.classList.add('desk-back')
    const choices=[]
    const changed=preview.files.some(f=>f.external)
    const title=t('撤销预览','Review undo')
    const apply=action('Undo2',t('撤销所选','Undo selected'),()=>{
      const selection=preview.files.map(file=>({id:file.id,indices:choices
        .filter(p=>p.file===file&&p.box.checked&&!p.box.disabled).map(p=>p.index)})).filter(r=>r.indices.length)
      if(!selection.length||getState().running||!valid(ticket))return
      const names=preview.files.filter(f=>selection.some(x=>x.id===f.id))
        .map(f=>(f.created?t('删除 ','Delete '):t('还原 ','Restore '))+f.path)
      confirmAction(t('确认撤销所选修改','Undo selected changes?'),names.join('\n'),async()=>{
        if(!valid(ticket))return
        apply.disabled=true
        const ok=await invoke('undoChange',{...query,proof:preview.proof,selection})
        if(ok){
          toast(t('已撤销所选修改','Selected changes undone'))
          if(owner===query.id&&innerWidth<1200&&tab==='results')close()
          else if(valid(ticket))goBack()
        } else if(valid(ticket))goBack()
      })
    })
    apply.classList.add('restore-apply')
    const count=label('')
    const sync=()=>{
      const n=choices.filter(p=>p.box.checked&&!p.box.disabled).length
      apply.disabled=!n||!!getState().running
      count.textContent=n+'/'+choices.length
      count.setAttribute('aria-label',count.textContent+t(' 处已选',' selected'))
      count.setAttribute('aria-live','polite')
    }
    const panel=el('div','restore-list')
    for(const file of preview.files){
      const card=el('section','desk-card')
      const boxes=[]
      const toggle=el('input')
      toggle.type='checkbox'
      toggle.setAttribute('aria-label',t('选择文件 ','Select file ')+file.path)
      const heading=el('label','restore-file')
      heading.append(toggle,el('strong','',file.path),label(file.created?t('将删除','Delete'):t('还原','Restore')))
      card.append(heading)
      const update=()=>{
        const available=boxes.filter(b=>!b.disabled)
        toggle.disabled=!available.length
        toggle.checked=!!available.length&&available.every(b=>b.checked)
        toggle.indeterminate=!toggle.checked&&available.some(b=>b.checked)
        sync()
      }
      toggle.onchange=()=>{
        for(const box of boxes)if(!box.disabled)box.checked=toggle.checked
        update()
      }
      if(file.external){
        const later=el('details','restore-later')
        later.append(el('summary','',t('查看后续修改','View later edits')),coloredPatch(file.external))
        card.append(later)
      }
      for(const [i,part] of file.parts.entries()){
        const box=el('input')
        box.type='checkbox'
        box.checked=!part.blocked&&!changed
        box.disabled=part.blocked
        box.onchange=update
        const text=part.blocked?t('与后续编辑冲突，保留现状','Conflicts with later edits. Preserved.'):
          t('修改 ','Change ')+(i+1)
        const line=el('label','restore-choice')
        line.append(box,el('span',part.blocked?'desk-meta minus':'',text))
        choices.push({file,box,index:part.index})
        boxes.push(box)
        card.append(line,coloredPatch(part.patch))
      }
      update()
      panel.append(card)
    }
    const head=row(back,el('strong','',title),count,apply)
    head.classList.add('restore-head')
    const note=changed?t('发现后续编辑。请勾选要撤销的部分。','Later edits found. Select changes to undo.'):
      t('仅还原文件。聊天记录不变。','Only files change. Chat history stays intact.')
    content.replaceChildren(head,label(note),panel)
    content.scrollTop=0
    back.focus()
  }
  async function inspect(path,item,kind='text',location,changeId) {
    const {line,read}=location??{}
    const ticket=++version
    picked=path
    const back=ico('ArrowRight',t('返回列表','Back to list'),goBack)
    back.classList.add('desk-back')
    const title=el('strong','path',diagnostic(path))
    title.title=title.textContent
    const bar=row(back,title,ico('FolderOpen',t('在文件夹中显示','Reveal in folder'),()=>
      invoke('inspectWorkspace',{id:owner,mode:'locate',path})))
    const tabs=row(action('FileText',t('当前文件','Current file'),()=>inspect(path,item)),
      item&&action('GitBranch',t('变更记录','Changes'),()=>inspect(path,item,'diff')),
      item&&isPage(path,item)&&play(item))
    tabs.children[kind==='diff'?1:0].classList.add('active')
    content.replaceChildren(bar,tabs)
    content.scrollTop=0
    if(kind==='diff' && item) {
      for(const [i,{m,c}] of item.versions.entries()) {
        const box=el('details','desk-version')
        box.open=changeId ? c.id===changeId : i===0
        const title=(c.created?t('新建','Created'):t('修改','Edited'))+' · '+
          new Date(m.created).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})
        const patch=displayText(c.patch).replace(/^Index: [^\n]+\n=+\n--- [^\n]*\n\+\+\+ [^\n]*\n(?=@@ )/,'')
        const added=patch.match(/^\+(?!\+\+ )/gm)?.length??0
        const removed=patch.match(/^-(?!-- )/gm)?.length??0
        box.append(el('summary','',title+'  ·  +'+added+'  −'+removed),coloredPatch(patch))
        if(c.restored?.length)box.append(label(t('已部分撤销','Partially undone')))
        if(i===0){
          const undo=action('Undo2',t('撤销这次修改','Undo this change'),()=>reviewUndo(m,c,item,false))
          undo.disabled=!!getState().running
          const group=c.batch&&m.changes.filter(x=>!x.undone&&x.batch===c.batch).length
          const all=group>1&&action('ListChecks',t('整批撤销','Undo batch')+' · '+group,()=>reviewUndo(m,c,item,true))
          if(all)all.disabled=undo.disabled
          box.append(row(undo,all))
        }
        content.append(box)
      }
      if(changeId) content.querySelector('.desk-version[open]')?.scrollIntoView({block:'nearest'})
      return
    }
    const reply=await invoke('inspectWorkspace',{id:owner,mode:'text',path,read})
    if(!valid(ticket))return
    if(!reply){content.append(label(t('无法预览此文件。','Preview unavailable.')));return}
    if(reply.changed||reply.redacted){
      tabs.children[0].classList.remove('active')
      const message=reply.changed
        ?t('文件已变化，无法在当前版本中定位原文。','The file changed. The earlier excerpt cannot be located in this version.')
        :t('隐藏敏感信息后无法准确定位此片段。','Redaction prevents an exact highlight.')
      content.append(el('p','read-note',message))
      return
    }
    const rich=!read && !line && /\.(md|markdown|csv|tsv)$/i.test(path) && reply.text.length<120000
    const formatted=rich && kind==='text'
    const pre=formatted?documentPreview(el,ui.md,path,reply.text):el('pre','desk-source')
    const text=reply.text
    if(read){
      content.append(el('p','read-note',readLabel(read)))
      pre.append(document.createTextNode(text.slice(0,reply.from)),
        el('mark','read-mark',text.slice(reply.from,reply.to)),
        document.createTextNode(text.slice(reply.to)))
    } else if(line) {
      const lines=text.split('\n')
      pre.append(document.createTextNode(lines.slice(0,line-1).join('\n')+'\n'),
        el('mark','',lines[line-1]??''),document.createTextNode('\n'+lines.slice(line).join('\n')))
    } else if(!formatted)pre.textContent=text
    const selected=()=>{
      const s=window.getSelection()
      return s && pre.contains(s.anchorNode) && pre.contains(s.focusNode) && s.toString() ||
        (read?text.slice(reply.from,reply.to):'')
    }
    const reference=action('CirclePlus',read?t('引用片段','Quote excerpt'):t('引用到对话','Add to chat'),()=>{
      const value=selected()
      if(read){
        if(!value.trim())return
        if(value.length>16000)return toast(t('请先选中要引用的片段，最多 16,000 字符。','Select up to 16,000 characters first.'),true)
        const excerpt=value===text.slice(reply.from,reply.to)
          ? 'L'+read.start+(read.last===read.start?'':'–'+read.last) : 'selection'
        if(!ui.references.add([{name:path,text:value,excerpt}]))return
      }else if(!ui.references.add([value ? {name:path,text:value} : reply.reference]))return
      if(innerWidth<1200)close()
    })
    const copy=action('Copy',t('复制','Copy'),async()=>{
      if(await invoke('copyText',{text:selected() || text}))toast(tr('已复制'))
    })
    for(const b of [reference,copy])b.onmousedown=e=>e.preventDefault()
    if(rich)tabs.append(action('CodeXml',formatted?t('原文','Source'):t('排版','Formatted'),
      ()=>inspect(path,item,formatted?'raw':'text')))
    const runTool=action('Wrench',t('工具','Tools'),()=>select('tools',path))
    if(reply.reference?.pages)content.append(label(t(
      '大文件默认引用首段。可选中文字，或引用后点击文件图标切换片段。',
      'Large files use the first section by default. Select text or click the attached file to choose a section.')))
    content.append(row(reference,copy,runTool,ico('RefreshCw',t('刷新','Refresh'),()=>inspect(path,item,'text',location))),pre)
    if(line||read)requestAnimationFrame(()=>pre.querySelector('mark')?.scrollIntoView({block:'center'}))
  }

  function activity() {
    const messages=current().messages
    const saved=new Set([...content.querySelectorAll('details[open]')].map(d=>d.dataset.key))
    const turns=messages.filter(m=>m.role==='assistant').reverse()
    const parts=[]
    if(!turns.length)parts.push(block(t('还没有执行记录','No activity yet'),
      t('发送任务后，可以查看每一步的操作和结果。','Send a task to see steps and results.')))
    for (const [i,m] of turns.entries()) {
      const box=el('details','desk-turn')
      box.dataset.key=m.id
      box.open=saved.has(m.id)||(!i && !saved.size)
      const summary=el('summary','',t('第 ','Turn ')+(turns.length-i)+t(' 轮',''))
      const tag=label(status[m.state]??m.state,m.state)
      summary.append(tag)
      const stats=[m.model,m.duration && time(m.duration),m.requests && m.requests+t(' 次推理',' requests')].filter(Boolean)
      box.append(summary,el('p','desk-meta',short(stats.join(' · '))))
      if(m.catalog){
        const {selected,total,tokens,measured,source}=m.catalog
        box.append(label('MCP · '+selected+' / '+total+' · '+t('工具估算 ','Tools estimated ')+tokens+
          (measured?' · '+(source==='prefix'?t('复用计数 ','Same prefix '):t('实测 ','Measured '))+measured:'')+' tokens'))
      }
      for (const line of cacheLines(m.cache,t)) box.append(el('p','desk-meta',line))
      if (m.flow?.transfers?.length) {
        const panel=el('details','desk-group')
        panel.append(el('summary','',t('外发审批','Transfer decisions')+' · '+m.flow.transfers.length))
        for (const item of m.flow.transfers) {
          const action=({approved:t('已允许','Allowed'),reused:t('同范围','Covered'),
            local:t('改本机','Local'),declined:t('拒绝','Declined')})[item.status]
          panel.append(row(el('span','path',short(item.service)),label(action)),
            el('p','desk-meta',short(item.model)+' · '+item.bytes+' B · '+item.tags.join(' / ')))
        }
        box.append(panel)
      }
      if(m.context) {
        const n=m.context.measured??m.context.estimate
        const meter=el('progress','desk-meter')
        meter.max=m.context.window
        meter.value=n
        meter.setAttribute('aria-label',t('上下文使用量','Context used'))
        box.append(meter,row(label(t('上下文 ','Context ')+n+' / '+meter.max),
          m.usage && label(t('输出 ','Output ')+m.usage.output)))
      }
      for(const step of [...(m.steps??[]),...(m.flow?.tasks??[])]) {
        const name=step.text??step.title??step.id
        box.append(row(el('span','',short(name)),label(status[step.status]??step.status,step.status)))
      }
      for(const tool of m.tools??[]) {
        const part=el('details','desk-step')
        part.dataset.key=m.id+'/'+tool.id
        part.open=saved.has(part.dataset.key)
        const sum=el('summary','')
        sum.append(icon(['failed','declined','interrupted'].includes(tool.status)||failedChecks(tool)?'CircleAlert':tool.status==='running'?'Clock3':'CircleCheck'),
          el('strong','path',stepTitle(tool,english,toolLabel(tool,english))),label([tool.checks?null:status[tool.status],tool.duration!=null?time(tool.duration):null].filter(Boolean).join(' · '),tool.status))
        sum.title=short(tool.name)
        part.append(sum)
        if(tool.read)part.append(readLink(button,show,tool.read))
        const recover=recoveryFolder(tool)
        if(recover!=null)part.append(action('FolderOpen',t('浏览所在目录','Browse folder'),()=>{
          folderPosition=null
          dir=recover
          select('files')
        }))
        if(outcome(tool)==='excerpt') {
          part.dataset.outcome='excerpt'
          sum.append(label(t('节选','Excerpt')))
          part.append(el('p','excerpt-hint',outputHint(tool,english)))
        }
        if(tool.name==='list_files'&&tool.listing) {
          const {path,query,start,count,total,revision}=tool.listing
          const range=(count?start+'–'+(start+count-1):'0')+' / '+total
          part.append(action('Folder',t('在文件中查看','Show in Files')+' · '+range,()=>{
            const segments=path.split(/[\\/]/).filter(p=>p && p!=='.')
            dir=segments.length?segments.join('/')+'/':''
            folderPosition={path:dir,root:current().workspace,query,revision,
              start:count?start:1,anchor:count?start:null}
            select('files')
          }))
        }
        for(const [key,value] of [[t('参数','Arguments'),tool.args],[t('结果','Output'),tool.message]]) {
          if(value==null)continue
          let pretty=value
          if(!tool.read)try { pretty=JSON.stringify(JSON.parse(value),null,2) } catch {}
          const body=short(pretty)
          part.append(label(key),el('pre','desk-tool-output',body))
          if(key!==t('结果','Output')||tool.listing)continue
          const quote=quoteState(tool,body)
          if(quote==='oversize')part.append(label(t('结果过长，无法完整加入草稿。','Too long to add to the draft in full.')))
          if(quote==='ready')part.append(action('CirclePlus',t('引用结果','Add result'),()=>{
            insert(short(tool.name)+'\n'+body)
            if(innerWidth<1200)close()
          }))
        }
        box.append(part)
      }
      if(m.error)box.append(el('p','error',short(statusText(m.error))))
      if(m.notice && m.state==='running')box.append(label(short(statusText(m.notice))))
      const skip=action('ArrowUp',t('定位到对话','Show in chat'),()=>{
        if(innerWidth<1200) close()
        const node=[...$('transcript').children].find(n=>n.dataset.id===m.id)
        if(node){node.scrollIntoView({block:'start'});node.tabIndex=-1;node.focus({preventScroll:true})}
      })
      box.append(skip)
      parts.push(box)
    }
    const y=content.scrollTop
    content.replaceChildren(...parts)
    content.scrollTop=y
  }
  async function tools(reload=false,focus=false,includeExternal=false) {
    const request=++version
    const session=current()
    if(!session)return
    if(session.offline) {
      content.replaceChildren(block(t('本对话已关闭 MCP','MCP is off for this chat'),
        t('离线时仍可让模型读取工作区文本。','You can still ask the model to read workspace text while offline.')),
        action('Settings2',t('查看权限','Review access'),()=>$('quick-access').click()))
      return
    }
    const field=filterField(t('搜索工具，回车查看参数','Find a tool, Enter to inspect'))
    const list=el('div','desk-list')
    const refresh=ico('RefreshCw',t('刷新内置工具','Refresh built-in tools'),()=>tools(true,true))
    const hint=label('')
    hint.setAttribute('role','status')
    const more=session.access!=='read' && !toolPath && getState().servers?.some(x=>x.enabled)
      ?action('Blocks',t('检查第三方服务','Inspect other servers'),()=>tools(true,true,true))
      :null
    content.replaceChildren(row(field,refresh),row(hint,more),list)
    if(focus)field.focus()
    if(toolPath)list.before(row(label(folderLabel(toolPath),'path'),ico('X',t('清除文件','Clear file'),()=>select('tools'))))
    if(getState().running || getState().loading) {
      field.disabled=refresh.disabled=true
      if(more)more.disabled=true
      list.append(label(t('本轮结束后可以手动运行工具。','Manual tools are available after this turn.')))
      return
    }
    const key=JSON.stringify([owner,session.workspace,session.access,getState().browserEnabled,getState().localKit])
    if(toolCatalog?.key!==key||reload) {
      refresh.disabled=true
      if(more)more.disabled=true
      hint.textContent=t('正在获取工具…','Discovering tools…')
      const data=await invoke('mcpInspect',{id:owner,builtinOnly:!includeExternal})
      if(!valid(request))return
      toolCatalog=data?{key,groups:data.data}:null
      refresh.disabled=false
      if(more)more.disabled=false
    }
    const groups=toolCatalog?.groups??[]
    function draw(){
      const q=field.value.trim().toLowerCase()
      list.replaceChildren()
      for (const server of groups) {
        const possible=Object.values(server.tools??{}).filter(tool=>
          !toolPath || (server.name==='studio_local' && tool.inputSchema?.properties?.path))
        const title=tool=>server.name==='studio_local'?localToolTitle(tool):tool.name
        const matches=q ? rankTools(possible,q,server.name+' '+serverLabel(server.name))
          .map(({t,score})=>{
            const label=title(t).toLowerCase()
            return {t,score:score+(label===q?6000:label.includes(q)?120:0)}
          }).filter(item=>item.score>0).sort((a,b)=>b.score-a.score).map(item=>item.t) : possible
        const issues=server.issues??[]
        if(!matches.length && !issues.length)continue
        const d=el('details','desk-group')
        d.open=!!q || !!issues.length || server.name==='studio_local'
        const heading=el('summary','',serverLabel(server.name)+' · '+matches.length)
        d.append(heading)
        for(const issue of issues)d.append(label(short(statusText(issue)),'failed'))
        for (const tool of matches) {
          const b=action('Wrench',diagnostic(title(tool)),
            ()=>testTool(server.name,tool,toolPath?{path:toolPath}:{},server.catalogId),'desk-link')
          b.dataset.tool=tool.name
          b.title=diagnostic(tool.name)
          d.append(b)
        }
        list.append(d)
      }
      const count=list.querySelectorAll('[data-tool]').length
      hint.textContent=t(count+' 个工具',count+(count===1?' tool':' tools'))
      if(!list.children.length)list.append(label(q?t('没有匹配的工具。','No matching tools.'):
        t('未发现工具。请刷新或检查 MCP 设置。','No tools found. Refresh or check MCP settings.')))
    }
    field.oninput=draw
    field.onkeydown=e=>{
      if(!['Enter','ArrowDown'].includes(e.key)||e.isComposing||e.keyCode===229||e.repeat)return
      e.preventDefault()
      const first=list.querySelector('details[open] [data-tool]')
      if(e.key==='Enter' && field.value.trim())first?.click()
      else first?.focus()
    }
    draw()
  }

  function operation(action,key,text) {
    return invoke('queuePrompt',{id:owner,action,key,text})
  }
  function drawQueue(s,active) {
    const rows=s.queue??[]
    const key=JSON.stringify([owner,active,s.queuePaused,rows])
    if(key===queueKey)return
    queueKey=key
    queue.hidden=!rows.length
    queue.replaceChildren()
    if (!rows.length)return
    const paused=s.queuePaused || (!active && !getState().running)
    const pause=action(paused?'Play':'Clock3',paused?t('继续队列','Resume queue'):t('暂停队列','Pause queue'),
      ()=>operation(paused?'resume':'pause'))
    pause.disabled=!!getState().running && !active
    const fold=action(showAll?'ChevronDown':'ChevronRight',
      (paused?t('队列已暂停','Queue paused'):t('待发送','Queued'))+' · '+rows.length,()=>{
        showAll=!showAll;queueKey='';drawQueue(current(),getState().running===owner)
      })
    queue.append(row(fold,pause))
    for(const [i,item] of rows.entries()) {
      if(i && !showAll)break
      const edit=async()=>{
        const sid=owner
        if(!current().queuePaused)await operation('pause')
        if(sid!==owner||!current().queue?.some(q=>q.id===item.id))return
        const modal=$('queue-edit')
        $('queue-input').value=item.text
        $('queue-form').onsubmit=async e=>{
          e.preventDefault()
          if(owner===sid && ($('queue-input').value.trim() || item.files?.length) &&
            await operation('edit',item.id,$('queue-input').value))modal.close()
        }
        modal.showModal()
      }
      const name=button((i+1)+'. '+short(item.text.slice(0,96)),edit,'queue-title path')
      if(item.files?.length)name.prepend(icon('FileText'),String(item.files.length)+' · ')
      name.title=t('编辑这条消息','Edit queued message')
      queue.append(row(name,i>0&&ico('ArrowUp',t('上移','Move up'),()=>operation('move',item.id)),
        ico('Pencil',t('编辑','Edit'),edit),
        ico('X',t('移除','Remove'),()=>operation('remove',item.id))))
    }
  }
  function update(s,visible) {
    toggle.hidden=!s||!visible
    if(owner!==s?.id || !visible) {
      clearReference()
      close()
      fileSearch=null
      owner=s?.id
      toolCatalog=null
      showAll=false
      dir=''
      folderPosition=null
      resultKey=timelineKey=queueKey=''
    }
    if(!s || !visible)return
    const state=getState(),active=state.running===s.id
    const last=s.messages.at(-1)
    latest=deliveries(s)
    const resultsId=latest.map(x=>x.c.id+':'+(x.c.restored?.length??0)).join(',')
    const timeline=[last?.id,last?.state,last?.notice,last?.requests,last?.context?.estimate,last?.steps?.map(x=>x.status),
      last?.tools?.map(x=>x.id+x.status),last?.flow?.tasks?.map(x=>x.status),state.running,state.loading].join('|')
    if(!panel.hidden){
      for(const undo of content.querySelectorAll('.desk-version .desk-action')) undo.disabled=!!state.running
      if(tab==='results' && resultKey!==resultsId){
        const match=picked && latest.find(it=>it.c.path===picked)
        if(match) void inspect(picked,match,content.querySelector('.desk-version')?'diff':'text')
        else {version++;picked=null;results()}
      }
      if(tab==='activity' && !picked && timeline!==timelineKey)activity()
      if(tab==='tools' && timeline!==timelineKey)void tools()
    }
    resultKey=resultsId
    timelineKey=timeline
    $('dock-count').textContent=latest.length||''
    $('dock-count').hidden=!latest.length
    drawQueue(s,active)
    const buttonText=active?t('排队','Queue'):tr('发送')
    if($('send').textContent.trim()!==buttonText)
      $('send').replaceChildren(icon(active?'ListChecks':'ArrowUp'),document.createTextNode(buttonText))
    const stateBar=$('live-strip')
    stateBar.hidden=!active
    if(active){
      const approvals=state.approvals.some(a=>a.sessionId===owner)
      const busy=last?.tools?.findLast(tool=>tool.status==='running')
      const tasks=last?.flow?.tasks?.length ? last.flow.tasks : last?.steps??[]
      const step=tasks.find(x=>x.status==='running'||x.status==='in_progress')
      const current=approvals?t('等待你的确认','Approval needed'):
        toolLabel(busy,english)??step?.title??step?.text??(last?.notice&&statusText(last.notice))??''
      const count=tasks.length?tasks.filter(x=>x.status==='completed').length+' / '+tasks.length+' · ':''
      stateBar.replaceChildren(icon(approvals?'ShieldCheck':'Workflow'),
        el('span','path',count+(short(current)||t('正在处理','Working'))),icon('ChevronRight'))
      stateBar.onclick=()=>approvals?$('pending-approvals').scrollIntoView({block:'nearest'}):select('activity')
    }
  }
  return {show,close,update,refreshTools:()=>{
    toolCatalog=null
    if(!panel.hidden&&tab==='tools')void tools(true,true)
  }}
}
// Keep the existing JSON path for advanced schemas and the full MCP manager.
export function toolFields(tool, initial, el) {
  const schema=tool.inputSchema??{}
  const entries=Object.entries(schema.properties??{})
  const fields=$('tool-fields'), raw=$('tool-args'), mode=$('tool-mode')
  const simple=initial!=null && entries.length<=14 && !schema.oneOf && !schema.anyOf &&
    entries.every(([,f])=>['number','integer','boolean','string'].includes(f.type))
  const labels={
    path:t('工作区相对路径','Workspace path'),other:t('对照文件','Other file'),
    text:t('文本','Text'),limit:t('最多返回条数','Limit'),start:t('起始行','Start line'),
    query:t('查询内容','Query'),url:t('网址','URL'),action:t('操作','Action'),
    column:t('列名','Column'),value:t('匹配内容','Value'),
    expression:t('表达式','Expression'),table:t('表名','Table'),sql:'SQL',
    name:t('名称','Name'),pattern:t('匹配模式','Pattern'),sheet:t('工作表','Sheet'),
    selector:t('选择器','Selector'),filename:t('文件名','File name'),key:t('按键','Key')
  }
  fields.replaceChildren()
  mode.hidden=!simple||!entries.length
  const inputs=[]
  function collect(){
    const args=Object.create(null)
    for(const [key,type,input] of inputs) {
      if(input.value==='') continue
      args[key]=type==='boolean'?input.value==='true':type==='string'?input.value:Number(input.value)
    }
    return args
  }
  function setMode(form) {
    fields.hidden=!form
    for(const [,,input] of inputs)input.disabled=!form
    raw.closest('label').hidden=form
    raw.disabled=form
    mode.textContent=form?t('使用 JSON','Use JSON'):t('使用表单','Use form')
  }
  if(simple)for(const [key,field] of entries) {
    const required=schema.required?.includes(key)
    const label=el('label','',(labels[key]??key)+(required?'':t('（可选）',' (optional)')))
    const options=field.enum??(field.type==='boolean'?[true,false]:null)
    const input=el(options?'select':/^(?:text|sql|code|value)$/.test(key)?'textarea':'input')
    if(options) {
      input.append(new Option(t('请选择','Choose…'),''))
      for(const value of options)input.append(new Option(String(value),String(value)))
    } else if(field.type!=='string'){
      input.type='number'
      input.min=field.minimum??''
      input.max=field.maximum??''
      input.step=field.type==='integer'?1:'any'
    } else {
      if(field.maxLength)input.maxLength=field.maxLength
      if(field.minLength)input.minLength=field.minLength
      if(input.tagName==='TEXTAREA')input.rows=3
    }
    input.dataset.arg=key
    input.required=!!required
    input.value=initial[key]??field.default??''
    if(field.description)input.title=diagnostic(field.description)
    label.append(input)
    fields.append(label)
    inputs.push([key,field.type,input])
  }
  if(!entries.length&&simple)fields.append(labelHint())
  function labelHint(){return el('p','',t('此工具无需参数。','No arguments required.'))}
  setMode(simple)
  mode.onclick=()=>{
    if(!fields.hidden) {
      raw.value=JSON.stringify(collect(),null,2)
      setMode(false)
    } else {
      try {
        const data=uniqueJson(raw.value)
        if(!data||Array.isArray(data)||typeof data!=='object'||
          Object.keys(data).some(k=>!Object.hasOwn(schema.properties,k)))throw Error()
        // Do not coerce values when switching representations. Invalid
        // JSON stays editable in place and never becomes a different call.
        for(const [key,type,input] of inputs) {
          if(!Object.hasOwn(data,key))continue
          const value=data[key]
          if((type==='integer'?!Number.isSafeInteger(value):typeof value!==type) ||
             (typeof value==='number'&&!Number.isFinite(value)) ||
             (input.tagName==='SELECT'&&![...input.options].some(o=>o.value===String(value))) ||
             (typeof value==='string'&&(!value||input.tagName==='INPUT'&&/[\r\n]/.test(value))))throw Error()
        }
        for(const [key,,input] of inputs)input.value=Object.hasOwn(data,key)?data[key]:''
        setMode(true)
      } catch {
        raw.setCustomValidity(t('请检查 JSON 参数及字段名。','Check JSON and field names.'))
        raw.reportValidity()
        raw.oninput=()=>raw.setCustomValidity('')
      }
    }
  }
  raw.setCustomValidity('')
  return ()=>fields.hidden?uniqueJson(raw.value):collect()
}
