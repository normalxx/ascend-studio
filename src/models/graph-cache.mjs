import {createHash,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {mkdir,open,readFile,readdir,realpath,rename,statfs,unlink} from 'node:fs/promises'
import {dirname,join,resolve} from 'node:path'

export const snapshotLimit = 192 * 1024 ** 2
const filePattern = /^([a-f0-9]{32})-[a-f0-9]{32}\.kv$/
const gib = 1024 ** 3
const digest = data=>createHash('sha256').update(data).digest('hex').slice(0,32)
const scopePattern = /^agent-[0-9a-f]{28}$/

async function binaryVersion(file) {
  const hash=createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

// Keep the key outside the renderer and outside exported conversation data.
export function snapshotKey(state,storage) {
  const file=join(state,'graph-key.bin')
  let cached
  return async()=>{
    if (cached) return cached
    if (!storage?.isEncryptionAvailable() || (process.platform==='linux' && storage.getSelectedStorageBackend?.()==='basic_text'))
      throw Error('Secure storage unavailable')
    let sealed
    try { sealed=await readFile(file) } catch (error) {
      if (error.code!=='ENOENT') throw error
      const next=storage.encryptString(randomBytes(32).toString('base64'))
      try {
        const fd=await open(file,'wx',0o600)
        try { await fd.writeFile(next); await fd.sync() } finally { await fd.close() }
        sealed=next
      } catch (error) {
        if (error.code!=='EEXIST') throw error
        sealed=await readFile(file)
      }
    }
    const key=Buffer.from(storage.decryptString(sealed),'base64')
    if (key.length!==32) throw Error('Invalid cache key')
    return cached=key
  }
}

// A per-session opt-in. The HTTP caller cannot supply a cache path or enable storage.
// Bind the encrypted blob to the model revision, binary, adapter, context and access scope.
export class GraphCache {
  constructor(state,key,{minTokens=256,budget=2*gib,free=3*gib}={}) {
    this.root=resolve(state,'graph-kv')
    this.key=key
    this.minTokens=minTokens
    this.budget=budget
    this.free=free
    this.pending=Promise.resolve()
  }
  async directory() {
    await mkdir(this.root,{recursive:true,mode:0o700})
    const parent=await realpath(dirname(this.root))
    if (await realpath(this.root)!==join(parent,'graph-kv')) throw Error('Invalid cache directory')
    return this.root
  }
  serialize(fn) {
    const job=this.pending.then(fn)
    this.pending=job.catch(()=>{})
    return job
  }
  async prune(id) {
    const root=await this.directory()
    const list=[]
    for (const item of await readdir(root,{withFileTypes:true})) {
      if (!item.isFile()) continue
      const file=join(root,item.name)
      const match=filePattern.exec(item.name)
      const partial=/^[0-9a-f]{32}\.part$/.test(item.name)
      if (!match && !partial) continue
      if (id && match?.[1]===digest(id)) {
        await unlink(file).catch(e=>{if (e.code!=='ENOENT') throw e})
        continue
      }
      const fd=await open(file,'r').catch(()=>null)
      if (!fd) continue
      const info=await fd.stat().finally(()=>fd.close())
      if (partial) {
        if (Date.now()-info.mtimeMs>3600000) await unlink(file).catch(()=>{})
      } else list.push({file,size:info.size,age:info.mtimeMs})
    }
    let used=0
    for (const row of list.sort((a,b)=>b.age-a.age)) {
      if (used+row.size>this.budget) await unlink(row.file).catch(()=>{})
      else used+=row.size
    }
  }
  clear(id) {return this.serialize(()=>this.prune(id))}
  worker(file,profile,info) {
    const grants=new Map()
    let version
    return {
      grant(scope,id) {
        if (!id || !scopePattern.test(scope)) return
        const auth={id}
        grants.set(scope,auth)
        return ()=>{if (grants.get(scope)===auth) grants.delete(scope)}
      },
      begin:async(scope,cold)=>{
        const owner=grants.get(scope)
        if (!owner) return
        try {
          const root=await this.directory()
          const key=await this.key()
          version??=await binaryVersion(file)
          const stamp=Buffer.from(JSON.stringify(['v1',version,profile.identity,scope,
            info.backend,info.gpu,info.architecture,info.context,info.layers,info.lookahead??0,info.experts,
            info.mtpDepth??0,!!info.adaptive,info.threads,info.pool,info.rowSpan]))
          const path=join(root,digest(owner.id)+'-'+digest(stamp)+'.kv')
          const disk=await statfs(root)
          const canWrite=disk.bavail*disk.bsize>this.free+snapshotLimit
          const result={read:cold?'miss':'warm',write:canWrite?'skipped':'free_space_reserve',
            min:canWrite ? this.minTokens : 0}
          if (cold) {
            let fd
            try {
              fd=await open(path,'r')
              const st=await fd.stat()
              if (!st.isFile() || st.size<36 || st.size>snapshotLimit+28) throw Error('Invalid snapshot size')
              const data=await fd.readFile()
              const decipher=createDecipheriv('aes-256-gcm',key,data.subarray(0,12))
              decipher.setAAD(stamp)
              decipher.setAuthTag(data.subarray(-16))
              const decoded=decipher.update(data.subarray(12,-16))
              decipher.final()
              result.bytes=decoded
              result.read='candidate'
            } catch(e) {
              if (e.code!=='ENOENT') result.read='invalid'
            } finally { await fd?.close() }
          }
          if (canWrite) result.save=(bytes,signal)=>this.serialize(async()=>{
            if (signal?.aborted || grants.get(scope)!==owner) return 'cancelled'
            if (!bytes.length || bytes.length>snapshotLimit || bytes.length+28>this.budget) return 'size_limit'
            const temp=join(root,randomBytes(16).toString('hex')+'.part')
            const iv=randomBytes(12)
            const cipher=createCipheriv('aes-256-gcm',key,iv)
            cipher.setAAD(stamp)
            const fd=await open(temp,'wx',0o600)
            try {
              try {
                await fd.writeFile(iv)
                for (let i=0;i<bytes.length;i+=1048576) {
                  signal?.throwIfAborted()
                  await fd.writeFile(cipher.update(bytes.subarray(i,i+1048576)))
                }
                cipher.final()
                await fd.writeFile(cipher.getAuthTag())
                await fd.sync()
              } finally { await fd.close() }
              if (signal?.aborted || grants.get(scope)!==owner) return 'cancelled'
              await rename(temp,path)
              await this.prune()
              return 'committed'
            } finally { await unlink(temp).catch(()=>{}) }
          }).catch(()=>signal?.aborted?'cancelled':'failed')
          return result
        } catch {return {read:'unavailable',write:'unavailable',min:0}}
      },
    }
  }
}
