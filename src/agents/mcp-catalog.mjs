import { createHash } from 'node:crypto'
import { pages, runPanelTool } from '../tools/mcp.mjs'

export const staleCatalog='工具列表已变化，本次调用未执行。请根据新列表重新选择工具。'
const offline='工具服务已断开。本轮不会自动重连或重试。'

// Snapshot a complete generation. Never combine pages across list changes.
async function snapshot(row,signal) {
  const {client,revisions,options}=row
  row.items=[]
  if(!client.getServerCapabilities()?.tools)return
  for(let attempt=0;attempt<2;attempt++){
    signal.throwIfAborted()
    if(revisions?.closed)throw Error(offline)
    const version=revisions?.signal
    const active=version?AbortSignal.any([signal,version]):signal
    try {
      const {tools}=await pages(client,'listTools','tools',{...options,signal:active})
      active.throwIfAborted()
      const names=new Set()
      for(const tool of tools) {
        if(typeof tool.name!=='string'||!tool.name||names.has(tool.name))
          throw Error('MCP 工具名为空或重复，已停用该服务的工具。')
        names.add(tool.name)
      }
      row.version=version
      row.items=tools
      return
    } catch(error) {
      signal.throwIfAborted()
      if(!version?.aborted)throw error
    }
  }
  throw Error(revisions?.closed?offline:staleCatalog)
}

// Only refresh services which changed. No new transport is started here.
// A failed refresh withdraws the old schemas until the next change or turn.
export async function refreshTools(pool,extensions,builtins,signal,notify) {
  const changed=pool.filter(s=>!s.items||s.version?.aborted&&!s.disabled)
  if(!changed.length)return false
  await Promise.all(changed.map(async s=>{
    try{await snapshot(s,signal)}
    catch(e){
      signal.throwIfAborted()
      s.items=[]
      s.version=s.revisions?.signal
      s.disabled=!!s.revisions?.closed
      notify({type:'agent:tool',name:s.row.name,id:'discover_'+s.row.name,status:'failed',message:e.message})
    }
  }))
  signal.throwIfAborted()
  extensions.clear()
  const reserved=new Set(['find_mcp_tools',...builtins.map(t=>t.name)])
  for(const s of [...pool].sort((a,b)=>a.row.name.localeCompare(b.row.name,'en'))){
    const {row,version}=s
    if(version?.aborted)continue
    for(const t of s.items){
      let name=row.name==='browser'?t.name:row.name+'__'+t.name
      if(!/^[\w-]{1,64}$/.test(name)||reserved.has(name)||extensions.has(name))
        name='mcp_'+createHash('sha256').update(row.name+'\n'+t.name).digest('hex').slice(0,32)
      if(!reserved.has(name)&&!extensions.has(name))extensions.set(name,{s,version,t})
    }
  }
  return true
}

export async function callExtension(entry,args,ask,signal) {
  const {s,version,t}=entry
  const {client,row,options,revisions}=s
  signal.throwIfAborted()
  if(version?.aborted)throw Error(staleCatalog)
  const detail=JSON.stringify(args,null,2)
  if(detail.length>32000)throw Error('参数过长，无法完整审批。')
  const approved=await ask({title:'MCP · '+row.name+' / '+t.name,detail,invalidate:version})
  signal.throwIfAborted()
  if(version?.aborted)throw Error(staleCatalog)
  if(!approved)throw Error('用户拒绝了此工具。')
  // A change can race the pre-dispatch recheck. Once dispatched, let the
  // operation finish even if another tool changes. Never resubmit a write.
  try {return await runPanelTool(client,{...options,signal},t.name,args,t,version)}
  catch(e){
    if(e.code==='MCP_STALE')revisions?.advance()
    throw e
  }
}
