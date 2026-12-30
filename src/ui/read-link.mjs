import {english} from './locale.mjs'
import {diagnostic,folderLabel} from '../core/privacy.mjs'

export function readLabel(read) {
  const {start,last,total,partial,continued,path}=read
  const range=start===last?String(start):start+'–'+last
  const state=partial?(english?'More available':'还有后续内容'):
    continued?(english?'End of requested range':'已读到指定范围末尾'):''
  const at=english?(start===last?'Line ':'Lines ')+range+' of '+total:'第 '+range+' 行 · 共 '+total+' 行'
  return [diagnostic(path),at,state].filter(Boolean).join(' · ')
}

export function readLink(button,show,read) {
  const node=button((english?'Show source':'定位原文')+' · '+readLabel(read),()=>show('read',read),'read-source')
  node.title=node.textContent
  return node
}

export function readList(message,el,button,show) {
  const rows=new Map()
  for(const tool of message.tools??[]){
    const r=tool.read
    if(!r||tool.status!=='completed')continue
    const prior=r.continued&&[...rows.values()].find(page=>page.partial&&
      page.path===r.path&&page.version===r.version&&page.to===r.from)
    const group=prior?{...r,from:prior.from,start:prior.start,continued:prior.continued}:r
    const key=JSON.stringify([group.path,group.version,group.from])
    if((rows.get(key)?.to??-1)<group.to)rows.set(key,group)
  }
  if(!rows.size || message.state==='running')return
  const box=el('div','read-list')
  box.append(el('span','',english?'Read excerpts':'已读片段'))
  for(const r of [...rows.values()].slice(0,3)){
    const link=readLink(button,show,r)
    const lines=r.start===r.last?r.start:r.start+'–'+r.last
    link.setAttribute('aria-label',link.title)
    link.replaceChildren(el('span','',folderLabel(r.path)),el('span','','L'+lines))
    if(r.partial)link.append(el('span','',english?'Partial':'节选'))
    box.append(link)
  }
  if(rows.size>3)box.append(button(english?'All '+rows.size:'全部 '+rows.size+' 段',()=>show('activity'),'read-source'))
  return box
}
