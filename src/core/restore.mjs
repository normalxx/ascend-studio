import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {displayText} from './privacy.mjs'
import {exclusiveEdits,checkedRestore,readCheckpoint,checkHtml} from './project.mjs'

const stale=()=>{throw Error('Files or checkpoints changed. Review the undo again.')}
const digest=text=>createHash('sha256').update(text).digest('hex')
const lines=text=>text.match(/[^\n]*\n|[^\n]+$/g)??[]
const key=path=>path.replaceAll('\\','/').toLowerCase()
const sizeLimit=256*1024

// Work on complete lines including their original terminators. Joining
// slices must preserve mixed CRLF/LF, BOM and the absence of a final LF.
function edits(diff,source,target) {
  const parts=diff.diffArrays(source,target,{timeout:350,maxEditLength:4096})
  if(!parts)return null
  const spans=[]
  let from=0,span
  for(const part of parts){
    if(!part.added&&!part.removed){
      from+=part.count
      span=null
      continue
    }
    if(!span){
      span={from,to:from,insert:[]}
      spans.push(span)
      if(spans.length>128)return null
    }
    if(part.removed)span.to=from+=part.count
    else span.insert=part.value
  }
  return spans
}

function apply(base,steps) {
  const pieces=[]
  let cursor=0
  for(const {from,to,insert} of steps){
    if(from<cursor||to<from||to>base.length)stale()
    pieces.push(base.slice(cursor,from).join(''),insert.join(''))
    cursor=to
  }
  pieces.push(base.slice(cursor).join(''))
  return pieces.join('')
}

// A later replacement may shift line numbers. Never fuzz-match a patch or
// relocate a repeated segment that the live edits could refer to instead.
function project(base,live,external,span) {
  let shift=0
  if(!external)return null
  for(const later of external){
    if(later.to<span.from)shift+=later.insert.length-(later.to-later.from)
    else if(later.from<=span.to)return null
  }
  const from=span.from+shift,to=span.to+shift
  if(external.length){
    const head=Math.max(0,span.from-1)
    const excerpt=base.slice(head,span.to+1).join('')
    if(!excerpt)return null
    const text=live.join('')
    const at=text.indexOf(excerpt)
    if(at<0||text.indexOf(excerpt,at+1)>=0||
      live.slice(head+shift,to+1).join('')!==excerpt)return null
    const old=base.join('')
    if(old.indexOf(excerpt)!==old.lastIndexOf(excerpt))return null
  }
  return {...span,from,to}
}

function choose(session,{messageId,changeId,group}) {
  const message=session.messages.find(m=>m.id===messageId)
  const target=message?.changes?.find(c=>c.id===changeId&&!c.undone)
  if(!target)stale()
  if(group&&(!target.batch||typeof target.batch!=='string'))stale()
  const entries=group?message.changes.filter(c=>!c.undone&&c.batch===target.batch):[target]
  if(entries.length>32||!entries.length||new Set(entries.map(c=>key(c.path))).size!==entries.length)stale()
  const latest=new Map()
  for(const m of session.messages)for(const c of m.changes??[])if(!c.undone)latest.set(key(c.path),c)
  if(entries.some(c=>latest.get(key(c.path))!==c))throw Error('Review the newer change to this file first.')
  return entries
}

function chunk(base,span) {
  const describe=(prefix,row)=>prefix+row.replace(/\r?\n$/,'')+(row.endsWith('\n')?'':'\n\\ No newline at end of file')
  return displayText(['@@ -'+(span.from+1)+','+(span.to-span.from)+' +'+(span.from+1)+','+span.insert.length+' @@',
    ...base.slice(span.from,span.to).map(row=>describe('-',row)),
    ...span.insert.map(row=>describe('+',row))].join('\n'))
}

function revision(diff,checkpoint,current,change) {
  const {before,afterHash,patch,path}=checkpoint
  const unchanged=afterHash===digest(current)
  let after=current
  if(!unchanged){
    try{after=diff.applyPatch(before??'',patch,{autoConvertLineEndings:false})}
    catch{after=false}
    if(typeof after!=='string'||digest(after)!==afterHash)
      throw Error('Later edits detected. The original revision cannot be reconstructed safely.')
  }
  const initial=lines(after),live=lines(current)
  // Created files and very large changes are indivisible. An edited new
  // file cannot be deleted by Studio, even if only a newline changed.
  const spans=before!==null&&initial.length<32000?edits(diff,initial,lines(before)):null
  const changes=spans??[{from:0,to:initial.length,insert:lines(before??'')}]
  const shape=digest(JSON.stringify(changes))
  const previous=new Set(change.restored??[])
  if(!changes.length||previous.size&&change.layout!==shape)stale()
  for(const id of previous)if(!Number.isInteger(id)||id<0||id>=changes.length)stale()
  const done=changes.filter((s,i)=>previous.has(i))
  const expected=apply(initial,done)
  const base=lines(expected)
  const later=expected===current?[]:spans&&live.length<32000?edits(diff,base,live):null
  const parts=[]
  let delta=0
  for(const [index,span] of changes.entries()){
    if(previous.has(index)){
      delta+=span.insert.length-(span.to-span.from)
      continue
    }
    const shifted={...span,from:span.from+delta,to:span.to+delta}
    // A partial undo can change the final line terminator. Do not
    // treat a newly joined line as the old editable range.
    if(base.slice(shifted.from,shifted.to).join('')!==initial.slice(span.from,span.to).join(''))stale()
    const mapped=project(base,live,later,shifted)
    const patch=chunk(base,shifted)
    parts.push({index,mapped,patch,blocked:!mapped})
  }
  let external=''
  if(expected!==current){
    const text=diff.createPatch(path,expected,current,'Saved','Current',{context:2,timeout:350})
    external=text?displayText(text).slice(0,48000):'Changes exceed the preview limit.'
  }
  return {shape,live,parts,previous,total:changes.length,external}
}

// The renderer selects IDs only. Derive every path, patch, hash and byte
// from the session and its checkpoint at review time and again under lock.
async function plan({session,directory,runtime},query) {
  const diff=await import(pathToFileURL(join(runtime,'dsh/node_modules/diff/libesm/index.js')))
  const list=choose(session,query)
  const entries=[]
  let size=0
  for(const change of list){
    const {checkpoint,current}=await readCheckpoint(directory,session.workspace,change.id)
    if(checkpoint.path!==change.path||checkpoint.patch!==change.patch||
      typeof checkpoint.before!=='string'&&checkpoint.before!==null)stale()
    const data=revision(diff,checkpoint,current,change)
    size+=data.external.length+data.parts.reduce((n,c)=>n+c.patch.length,0)
    if(size>320000)throw Error('Review one file at a time.')
    entries.push({change,checkpoint,current,data})
  }
  const proof=digest(JSON.stringify([session.workspace,query.messageId,query.changeId,!!query.group,
    entries.map(({checkpoint:c,current,change,data})=>[c.id,c.path,c.before,c.afterHash,current,
      change.restored,data.shape,data.parts.map(s=>!!s.mapped)])]))
  return {proof,entries}
}

export async function previewUndo(context,query) {
  const {proof,entries}=await plan(context,query)
  return {proof,files:entries.map(({checkpoint,data})=>({
    id:checkpoint.id,path:displayText(checkpoint.path),created:checkpoint.before===null,
    external:data.external,parts:data.parts.map(({index,patch,blocked})=>({index,patch,blocked})),
  }))}
}

function selected(query,items) {
  if(!Array.isArray(query.selection)||!query.selection.length||query.selection.length>items.length)stale()
  const chosen=new Map()
  for(const row of query.selection){
    if(!row||chosen.has(row.id)||!Array.isArray(row.indices)||!row.indices.length||
      row.indices.length>128||new Set(row.indices).size!==row.indices.length)stale()
    chosen.set(row.id,row.indices)
  }
  const writes=[]
  for(const {change,checkpoint,data,current} of items){
    const selection=chosen.get(checkpoint.id)
    if(!selection)continue
    const picked=data.parts.filter(p=>selection.includes(p.index))
    if(picked.length!==selection.length||picked.some(p=>p.blocked))stale()
    const after=checkpoint.before===null?null:apply(data.live,picked.map(p=>p.mapped))
    if(after!==null&&Buffer.byteLength(after)>sizeLimit)stale()
    if(after===current)stale()
    if(after!==null&&/\.(?:html?|xhtml)$/i.test(change.path)&&after!==checkpoint.before)checkHtml(after)
    const restored=[...data.previous,...selection].sort((a,b)=>a-b)
    writes.push({path:checkpoint.path,change,current,after,update:{
      layout:data.shape,restored,undone:restored.length===data.total,
    }})
  }
  if(writes.length!==chosen.size)stale()
  return writes
}

export async function restoreSelection(context,query) {
  const {session,save}=context
  const workspace=session.workspace
  return exclusiveEdits(workspace,async lease=>{
    const {proof,entries}=await plan(context,query)
    if(proof!==query.proof)stale()
    const writes=selected(query,entries)
    const applied=[]
    const fresh=()=>{
      if(session.workspace!==workspace||context.active?.()===false)stale()
      const now=choose(session,query)
      if(now.length!==entries.length||now.some((c,i)=>c!==entries[i].change))stale()
    }
    try{
      for(const item of writes){
        fresh()
        await checkedRestore(workspace,item.path,item.current,item.after,lease)
        applied.push(item)
      }
      fresh()
      // Preserve the original history and reconstitute remaining edits
      // from it on the next request. No changed user text goes in the log.
      const previous=writes.map(({change})=>({...change}))
      try{
        for(const {change,update} of writes)Object.assign(change,update)
        await save()
      }catch(error){
        for(const [i,{change}] of writes.entries()){
          for(const k of ['layout','restored','undone'])delete change[k]
          Object.assign(change,previous[i])
        }
        throw error
      }
      return true
    }catch(error){
      const conflicts=[]
      for(const item of applied.reverse()){
        try{await checkedRestore(workspace,item.path,item.after,item.current,lease)}
        catch{conflicts.push(displayText(item.path))}
      }
      if(conflicts.length)throw Error('Later edits preserved. Check these paths before continuing: '+conflicts.join(', '))
      throw error
    }
  })
}
