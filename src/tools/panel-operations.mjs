import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {validArguments} from './arguments.mjs'
import {runPanelTool,withMcp} from './mcp.mjs'

const refresh=()=>Object.assign(Error('工具列表已变化，请刷新后重新核对。'),{code:'MCP_STALE'})

// Keep the inspected definitions in the main process. The renderer receives
// a handle, never a serialized connection or the authority to choose its cwd.
export function panelTools(runtime,browsers) {
  const catalogs=new Map()
  let active

  function remember(session,server,cwd,listing) {
    if (!listing.tools) return listing
    const catalogId=randomUUID()
    catalogs.set(catalogId,{session:session??null,server:structuredClone(server),
      cwd,tools:structuredClone(listing.tools)})
    if (catalogs.size>64) catalogs.delete(catalogs.keys().next().value)
    return {...listing,catalogId}
  }

  async function execute(server,cwd,request,signal) {
    const {id,catalogId,tool,args}=request
    const snapshot=catalogs.get(catalogId)
    if (!server?.enabled || !snapshot || snapshot.session!==(id??null) ||
        snapshot.cwd!==cwd || !isDeepStrictEqual(snapshot.server,server) ||
        typeof tool!=='string' || !Object.hasOwn(snapshot.tools,tool)) throw refresh()
    const expected=snapshot.tools[tool]
    if (!validArguments({name:tool,parameters:expected.inputSchema},args))
      throw Error('工具参数不符合要求，请核对后再试。')
    signal.throwIfAborted()
    const call=(client,settings,revisions)=>{
      signal.throwIfAborted()
      return runPanelTool(client,{...settings,signal},tool,args,expected,revisions?.signal)
    }
    if (server.name==='browser' && id) {
      const lease=await browsers.use(id,server,cwd)
      try {return await call(lease.client,lease.options,lease.revisions)}
      catch (error) {
        if (error.code!=='MCP_STALE' && !signal.aborted) await browsers.reset(id)
        throw error
      } finally {await lease.release()}
    }
    return withMcp(runtime,server,cwd,call)
  }

  async function run(server,cwd,request) {
    if (active) throw Error('请等待当前工具结束。')
    const {requestId}=request
    if (typeof requestId!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestId))
      throw Error('操作不可用。')
    const controller=new AbortController()
    const done=execute(server,cwd,request,controller.signal)
    active={requestId,controller,done}
    try {
      const value=await done
      controller.signal.throwIfAborted()
      const json=JSON.stringify(value,null,2)
      const truncated=json.length>80000 ||
        value.content?.some(block=>block._meta?.['ascend.studio/truncated']===true)===true
      return {text:json.slice(0,80000),truncated,failed:!!value.isError}
    } catch (error) {
      // A server may have applied a side effect before acknowledging cancel.
      if (controller.signal.aborted) return {failed:true,stopped:true}
      if (error.code==='MCP_STALE') return {failed:true,stale:true}
      throw error
    } finally {
      active=undefined
    }
  }

  function stop(requestId) {
    if (!active || active.requestId!==requestId) return false
    active.controller.abort()
    return true
  }
  async function close() {
    catalogs.clear()
    if (!active) return
    const {controller,done}=active
    controller.abort()
    await Promise.allSettled([done])
  }
  return {remember,run,stop,close}
}
