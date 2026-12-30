import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {once} from 'node:events'
import {openStudio} from '../../src/agents/studio-agent.mjs'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {callExtension,refreshTools} from '../../src/agents/mcp-catalog.mjs'
import {toolRevisions,connectMcp} from '../../src/tools/mcp.mjs'

const runtime=resolve('runtime')
const root=await mkdtemp(join(tmpdir(),'ascend-live-tools-'))
const servers=[{name:'inventory',enabled:true,transport:'stdio',command:process.execPath,
  args:[resolve('tests/integration/live-server.mjs'),runtime]}]
const emitted=[],applied=[]
const api=await startLocalApi({
  context:8192,
  async generate({prompt},{onText}){
    emitted.push(prompt.tools.map(t=>t.name))
    const step=emitted.length
    const text=step<3 ? '<tool_call><function=inventory__stock_v'+step+'><parameter=part>GB5</parameter></function></tool_call>':'Quantity 318'
    onText(text)
    return {text,finish_reason:'stop',timings:{prompt_n:10,predicted_n:4}}
  }
})
const events=[]
const session=await openStudio({runtime,workspace:root,endpoint:api.endpoint+'/v1',mode:'build',
  context:8192,budget:5,servers,notify:e=>events.push(e),
  ask:async({title,invalidate})=>{
    applied.push(title)
    if(title.endsWith('stock_v1')){
      const done=once(invalidate,'abort',{signal:AbortSignal.timeout(6000)})
      await writeFile(join(root,'reload'),'1')
      await done
      return true // Even a late approval cannot revive a stale call.
    }
    return true
  }})
try {
  assert.equal((await session.run('Check the inventory of GB5.')).status,'completed')
  assert.deepEqual(emitted.map(names=>names.filter(n=>n.startsWith('inventory__'))),
    [['inventory__stock_v1'],['inventory__stock_v2'],['inventory__stock_v2']])
  assert.deepEqual(applied,['MCP · inventory','MCP · inventory / stock_v1','MCP · inventory / stock_v2'])
  assert.equal(await readFile(join(root,'calls.log'),'utf8'),'stock_v2 GB5\n')
  assert.ok(events.some(e=>e.name==='inventory__stock_v1'&&e.status==='failed'))
  assert.ok(events.some(e=>e.name==='inventory__stock_v2'&&e.status==='completed'))
}finally{
  await session.close()
  await api.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}

// Revisions may change between pages, go back to a previous definition,
// or change silently. None can authorize a different operation.
let lists=0,dispatches=0,change
const spec=name=>({name,inputSchema:{type:'object',properties:{},additionalProperties:false}})
const client={
  getServerCapabilities:()=>({tools:{listChanged:true}}),
  setNotificationHandler(method,fn){assert.equal(method,'notifications/tools/list_changed');change=fn},
  async listTools(args){
    lists++
    if(lists===1)return {tools:[spec('rev1')],nextCursor:'2'}
    if(lists===2){assert.equal(args.cursor,'2');change()}
    return {tools:[spec('rev2')]}
  },
  async callTool(){dispatches++}
}
const revisions=toolRevisions(client)
const map=new Map(),signal=new AbortController().signal
const pool=[{client,row:{name:'stock'},options:{},revisions}]
const refresh=()=>refreshTools(pool,map,[],signal,e=>events.push(e))
assert.ok(await refresh())
assert.deepEqual([...map.keys()],['stock__rev2'])
assert.equal(await refresh(),false)
assert.equal(lists,3)
const invoke=a=>callExtension(map.get('stock__rev2'),{},a,signal)
await assert.rejects(invoke(()=>{change();return true}),/变化/)
assert.ok(await refresh())
client.listTools=async()=>({tools:[spec('rev1')]})
await assert.rejects(invoke(()=>true),/变化/)
assert.ok(await refresh())
assert.deepEqual([...map.keys()],['stock__rev1'])
client.listTools=async()=>({tools:[spec('rev2'),spec('rev2')]})
change()
assert.ok(await refresh())
assert.equal(map.size,0)
client.listTools=async()=>({tools:[spec('rev2')]})
change()
await refresh()
client.listTools=async()=>{change();return {tools:[spec('rev2')]}}
await assert.rejects(invoke(()=>true),/变化/)
client.onclose()
assert.ok(await refresh())
assert.equal(map.size,0)
assert.equal(await refresh(),false)
assert.equal(dispatches,0)
console.log('PASS live stdio change during approval, atomic pagination, rollback, silent drift, duplicates and close')

// A lost transport invalidates pending consent even when the model waits.
const elsewhere=await mkdtemp(join(tmpdir(),'ascend-disconnect-'))
let live
try {
  live=await connectMcp(runtime,servers[0],elsewhere)
  const fresh=[{...live,row:servers[0]}], registry=new Map()
  await refreshTools(fresh,registry,[],signal,e=>events.push(e))
  const tool=registry.get('inventory__stock_v1')
  assert.ok(tool)
  await assert.rejects(callExtension(tool,{part:'RQ4'},async({invalidate})=>{
    const pending=once(invalidate,'abort',{signal:AbortSignal.timeout(6000)})
    await writeFile(join(elsewhere,'disconnect'),'1')
    await pending
    return true
  },signal),/变化/)
  assert.ok(live.revisions.closed)
  assert.ok(await refreshTools(fresh,registry,[],signal,e=>events.push(e)))
  assert.equal(registry.size,0)
  await assert.rejects(readFile(join(elsewhere,'calls.log')),{code:'ENOENT'})
} finally {
  await live?.client.close()
  await rm(elsewhere,{recursive:true,force:true,maxRetries:4})
}
console.log('PASS disconnected stdio withdrew in-flight approval without dispatch or reconnect')
