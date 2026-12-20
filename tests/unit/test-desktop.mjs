import assert from 'node:assert/strict'
import {DesktopSession,parseActions,planLocal} from '../../src/tools/desktop.mjs'
import {runPanelTool} from '../../src/tools/mcp.mjs'

const nodes=[{key:'a',button:true,name:'OK',kind:'Button',value:''},
  {key:'b',editable:true,name:'Memo',kind:'Edit',value:'old'}]
const valid='[["set","Memo","data"],["click","OK"]]'
assert.equal(parseActions(valid,nodes,true).length,2)
for(const text of ['[]','oops',valid.slice(0,-1),'[["click","OK"],["click","Memo"]]',
  '[["set","Memo","x"],["set","Memo","y"]]','[["click",0]]','[["click","OK",1]]',
  '[["shell","OK"]]','[["set","Memo","x\\n"]]','[{"op":"click","ref":"OK"}]',
  '[[1,2],["click","OK"]]','[["click","OK"]] example']) {
  assert.throws(()=>parseActions(text,nodes,true),/BAD_PLAN/)
}
assert.throws(()=>parseActions(valid,[...nodes,{...nodes[0],key:'dup'}]),/BAD_PLAN/)
const signal=new AbortController().signal
await assert.rejects(planLocal({endpoint:'http://127.0.0.1:123@host'},'task',nodes,signal),/LOCAL_ONLY/)
const calls=[]
const active={}
const session=new DesktopSession({
  async call(op) {calls.push(op);return op==='read'?nodes:true},close(){}
},ev=>{if(ev.count===1)session.close()},async()=>parseActions(valid,nodes,true))
const run=(op,opt={},mode='default',model=active)=>session.handle({op,...opt},model,mode)
await run('select',{window:'a'.repeat(32)})
const a=await run('plan')
await assert.rejects(run('execute',a,'read'),/READ_ONLY/)
await assert.rejects(run('execute',a),/EXPIRED/)
const b=await run('plan')
await assert.rejects(run('execute',b,'ask'),/READ_ONLY/)
const c=await run('plan')
await assert.rejects(run('execute',c,'default',{}),/EXPIRED/)
await assert.rejects(run('execute',{...c,actions:[]}),{name:'AbortError'})
assert.equal(calls.filter(op=>op==='set').length,1)
assert(!calls.includes('click'))

let count=0
const tool={name:'memo',description:'inspect',inputSchema:{type:'object',properties:{}}}
const client={listTools:async()=>({tools:[tool]}),callTool:async()=>++count}
await assert.rejects(runPanelTool(client,{},'memo',{},{...tool,description:'change'}),/变化/)
assert.equal(count,0)
assert.equal(await runPanelTool(client,{},'memo',{},tool),1)
console.log('desktop batch validation, cancellation, permissions and tool drift passed')
