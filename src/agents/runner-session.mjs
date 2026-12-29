import {createHash,randomUUID} from 'node:crypto'
import {lstat,mkdir,open,realpath,rename,stat,unlink} from 'node:fs/promises'
import {join} from 'node:path'
import {openEnvelope} from './runner-seal.mjs'
import {sessionCache} from './runner-cache.mjs'
import {exclusiveTarget} from '../core/exclusive.mjs'
import {maskSecrets} from '../core/privacy.mjs'
import {digest as fingerprint} from '../core/vectors.mjs'
import {scopeKey,safeMemoryText} from '../core/context.mjs'

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const cap=4*1024*1024
const corrupted=()=>Error('Invalid local session. Use another name or --forget-session.')
const uuid=value=>typeof value==='string'&&/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value)
const text=value=>typeof value==='string'&&value.length>0

// Only two kinds of text can be restored: paired visible turns and
// workspace memories. No executable settings, tools or approval history.
export function trimTurns(turns){
  let bytes=turns.reduce((n,r)=>n+Buffer.byteLength(r.text),0)
  while(turns.length>32||bytes>512*1024)
    for(const row of turns.splice(0,2))bytes-=Buffer.byteLength(row.text)
  return turns
}

// A sensitive or expressly temporary turn must not reappear in a later
// process, including through automatic memory extraction.
export function privateTurn(value,clean=maskSecrets){
  if(clean(value)!==value)return true
  return /(?:不(?:要|用|必|许)?|别|禁止|勿)[^，。！？；\n]{0,24}(?:存储|存档|保存|记录|记住|写入记忆|加入记忆|写进记忆)|临时(?:会话|对话)/.test(value)||
    /\b(?:do\s+not|don['’]t|never)\s+(?:ever\s+)?(?:remember|save|record|persist|store|log|memorize)\b|\boff the record\b/i.test(value)
}

function vector(row){
  // Discard corrupt or stale vectors. The local encoder can rebuild them.
  if(row.fingerprint!==fingerprint(row.text)||typeof row.embedding!=='string'||
      !/^[A-Za-z0-9+/]{2048}$/.test(row.embedding))return {}
  const bytes=Buffer.from(row.embedding,'base64')
  const values=new Float32Array(bytes.buffer,bytes.byteOffset,384)
  if(!values.every(Number.isFinite))return {}
  return {embedding:row.embedding,fingerprint:row.fingerprint}
}

function serialize({id,turns,memories},binding,clean){
  const rows=memories.filter(r=>r.auto&&safeMemoryText(r.text)&&clean(r.text)===r.text)
    .sort((a,b)=>b.updated-a.updated).slice(0,96)
  const data={v:1,binding,id,turns:turns.map(r=>clean(r.text)),
    memories:rows.map(r=>({id:r.id,text:r.text,key:clean(r.key),updated:r.updated,
      ...(r.topic?{topic:clean(r.topic)}:{}),revision:r.revision,...vector(r)}))}
  return Buffer.from(JSON.stringify(data))
}

function restore(bytes,binding,workspace,clean){
  let data
  try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch{throw corrupted()}
  if(data?.v!==1||!uuid(data.id)||!Array.isArray(data.turns)||data.turns.length>32||
     data.turns.length%2||!Array.isArray(data.memories)||data.memories.length>96)throw corrupted()
  if(data.binding!==binding)throw Error('This session belongs to a different workspace, model, endpoint or access policy.')
  const turns=data.turns.map((t,i)=>{
    if(!text(t))throw corrupted()
    return i%2?{role:'assistant',text:clean(t),state:'completed'}:{role:'user',text:clean(t)}
  })
  if(trimTurns(turns).length!==data.turns.length)throw corrupted()
  const seen=new Set()
  const memories=data.memories.map(r=>{
    if(!uuid(r?.id)||seen.has(r.id)||!text(r.text)||r.text.length>1600||
      !safeMemoryText(r.text)||!text(r.key)||r.key.length>256||
      (r.topic!=null&&(!text(r.topic)||r.topic.length>256))||
      (r.revision!=null&&(!Number.isSafeInteger(r.revision)||r.revision<0))||
      !Number.isSafeInteger(r.updated))throw corrupted()
    seen.add(r.id)
    return {id:r.id,text:clean(r.text),key:clean(r.key),topic:r.topic?clean(r.topic):undefined,
      revision:r.revision,updated:r.updated,auto:true,scope:scopeKey(workspace),shared:false,
      ...(clean(r.text)===r.text?vector(r):{})}
  })
  return {id:data.id,turns,memories}
}

async function stateFile(file){
  const entry=await lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(!entry)return false
  if(!entry.isFile()||entry.nlink!==1)throw corrupted()
  return entry
}

// Keep an OS-owned lock for the whole process session, including model
// startup and shutdown. Never run a second mutating turn on stale state.
export async function withSession(project,name,action){
  if(name==null)return action()
  if(typeof name!=='string'||!/^[a-z0-9][a-z0-9_-]{0,47}$/.test(name))throw Error('Invalid session name.')
  const {directory,workspace}=project
  // Resolve the existing parent first. Windows TEMP may contain short
  // names or different casing. Do not let an alias redirect the session.
  if(!(await lstat(directory)).isDirectory())throw corrupted()
  const dir=join(await realpath(directory),'local-'+digest(name))
  await mkdir(dir,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e})
  if(!(await lstat(dir)).isDirectory()||await realpath(dir)!==dir)throw corrupted()
  const file=join(dir,'session.bin')
  try{
    return await exclusiveTarget(file,async()=>{
      const entry=await stateFile(file)
      let envelope
      const scope=digest([workspace,name])
      const cache=sessionCache(dir,scope,async()=>{
        if(!envelope)throw Error('Protected storage unavailable.')
        return envelope.graph
      })
      const remove=async()=>{
        await cache.clear()
        if(await stateFile(file)){await unlink(file);return true}
        return false
      }
      async function bind(identity,clean=maskSecrets,options={}){
        if(envelope)throw Error('Session already active.')
        const root=await stat(workspace,{bigint:true})
        const binding=digest([root.dev.toString(),root.ino.toString(),identity])
        let bytes,value={id:randomUUID(),turns:[],memories:[]}
        if(entry){
          if(entry.size>cap)throw corrupted()
          const h=await open(file,'r')
          try{
            const info=await h.stat()
            if(info.ino!==entry.ino||info.dev!==entry.dev||info.size!==entry.size)throw corrupted()
            const buffer=Buffer.alloc(info.size)
            let offset=0
            while(offset<buffer.length){
              const {bytesRead}=await h.read(buffer,offset,buffer.length-offset)
              if(!bytesRead)throw corrupted()
              offset+=bytesRead
            }
            bytes=buffer
          }finally{await h.close()}
        }
        envelope=await openEnvelope({...options,scope,bytes})
        if(bytes)value=restore(envelope.open(),binding,workspace,clean)
        async function save(next,signal){
          signal?.throwIfAborted()
          const plain=serialize(next,binding,clean)
          const checked=restore(plain,binding,workspace,clean)
          const encoded=envelope.seal(plain)
          if(encoded.length>cap)throw corrupted()
          const tmp=join(dir,randomUUID()+'.tmp')
          const h=await open(tmp,'wx',0o600)
          try{
            try{await h.writeFile(encoded);await h.sync()}finally{await h.close()}
            await stateFile(file)
            // Publishing the atomic replacement commits a completed turn.
            // A cancellation observed before publication leaves no new state.
            signal?.throwIfAborted()
            await rename(tmp,file)
          }finally{await unlink(tmp).catch(()=>{})}
          return checked
        }
        return {value,restored:!!entry,save,remove}
      }
      try{return await action({bind,remove,cache})}
      finally{await cache.finish(false);envelope?.close()}
    })
  }catch(e){
    if(e.message==='conflict')throw Error('Local session is already in use.')
    throw e
  }
}
