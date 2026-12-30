import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {connectMcp} from './mcp.mjs'

// Only the isolated, Studio-owned Playwright transport can be pooled. Never
// attach to a personal Chrome profile or share one between conversations.
export class BrowserSessions {
  constructor(runtime,connect=connectMcp,{max=3,idleMs=600000}={}) {
    this.runtime=runtime
    this.connect=connect
    this.max=max
    this.idleMs=idleMs
    this.rows=new Map()
  }

  async use(id,row,workspace) {
    if (!id || row.name!=='browser' || row.transport!=='stdio' || !row.args.includes('--isolated'))
      throw Error('需要隔离的会话浏览器。')
    const args=[...row.args]
    const output=args.indexOf('--output-dir')+1
    const fingerprint=JSON.stringify([row.command,args,workspace])
    if (output && args[output]) args[output]=join(args[output],createHash('sha256').update(id).digest('hex').slice(0,24))
    let item=this.rows.get(id)
    if(item && !item.refs && (await item.promise.catch(()=>null))?.revisions?.closed){
      await this.reset(id)
      item=undefined
    }
    if (item && item.fingerprint!==fingerprint) {
      await this.reset(id)
      item=undefined
    }
    if (!item) {
      if (this.rows.size>=this.max) {
        const oldest=[...this.rows.values()].filter(other=>!other.refs).sort((a,b)=>a.last-b.last)[0]
        if (!oldest) throw Error('浏览器会话均在使用中。')
        await this.reset(oldest.id)
      }
      item={id,fingerprint,refs:0,last:Date.now(),promise:this.connect(this.runtime,{...row,args},workspace)}
      this.rows.set(id,item)
    }
    clearTimeout(item.timer)
    item.refs++
    let session
    try {
      session=await item.promise
      if (this.rows.get(id)!==item) throw Error('浏览器会话已关闭。')
    } catch (err) {
      if (this.rows.get(id)===item) this.rows.delete(id)
      throw err
    }
    let released=false
    const release=async()=>{
      if (released) return
      released=true
      item.last=Date.now()
      if (--item.refs===0 && this.rows.get(id)===item) {
        if(session.revisions?.closed)return this.reset(id)
        item.timer=setTimeout(()=>{if(this.rows.get(id)===item && !item.refs) void this.reset(id)},this.idleMs)
        item.timer.unref()
      }
    }
    return {...session,release}
  }

  async reset(id) {
    const item=this.rows.get(id)
    if (!item) return
    this.rows.delete(id)
    clearTimeout(item.timer)
    await item.promise.then(c=>c.client.close()).catch(()=>{})
  }

  async close() {
    await Promise.all([...this.rows.keys()].map(id=>this.reset(id)))
  }
}
