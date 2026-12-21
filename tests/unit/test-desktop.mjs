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

// During dictation, two observers must share a single control-tree read.
// Never use a real microphone or a remote model in this test.
let sample,reads=0
const seen=[]
const dictation=new DesktopSession({
  async call(op,params) {
    seen.push(op)
    if(op==='listen') assert.equal(params.language,'zh-CN')
    if(op==='read') {
      if(++reads===1) return nodes
      return new Promise(resolve=>{sample=resolve})
    }
    if(op==='silence')return '确定'
  }, close(){}
},()=>{}, async (_active,task,tree)=>{
  assert.equal(task,'确定')
  assert.equal(tree[0].name,'确定')
  return parseActions('[["click","确定"]]',tree,true)
})
const dict=(op,fields={})=>dictation.handle({op,...fields},active,'default')
try {
  await dict('select',{window:'b'.repeat(32)})
  await dict('listen',{language:'zh-CN'})
  await assert.rejects(dict('plan'),/LISTENING/)
  const snapshots=[dictation.observe(),dictation.observe()]
  assert.equal(reads,2)
  const task=await dict('silence')
  assert.equal(task,'确定')
  sample([{...nodes[0],name:'确定'}])
  await Promise.all(snapshots)
  const plan=await dict('plan',{task})
  assert.equal(plan.actions[0].name,'确定')
  dictation.batch.expires=Date.now()-1
  await assert.rejects(dict('execute',plan),/EXPIRED/)
  assert.deepEqual(seen,['read','listen','read','silence'])
} finally { dictation.close() }
console.log('PASS offline dictation fixture, coalesced observation, plan expiry and no implicit click')

const pixels=[{...nodes[0],name:'red dot',kind:'Dot'}]
const observations=[], feedback=[]
let replies=[['click','red dot'],['click','red dot']]
const visualSession=new DesktopSession({
  async call(op,fields) {
    observations.push(op)
    if(op==='read')return nodes
    if(op==='pixels')return pixels
    if(op==='point'||op==='follow'){
      assert.equal(fields.key,'a')
      assert.equal(fields.name,'red dot')
      return {frames:5,dx:90,dy:6}
    }
    return true
  },close(){}
},e=>feedback.push(e),async(m,t,n,s,v)=>{
  assert(v)
  assert.deepEqual(n,pixels)
  return parseActions(JSON.stringify(replies),n,true)
})
const v=(op,fields={},access='default')=>visualSession.handle({op,...fields},active,access)
await v('select',{window:'f'.repeat(32)})
await assert.rejects(v('plan',{vision:true}),/BAD_PLAN/)
assert(!observations.includes('point'))
replies.pop()
const step=await v('plan',{vision:true})
await v('guide',step,'read')
assert.equal(feedback[0].tracking.frames,5)
await assert.rejects(v('execute',step,'read'),/READ_ONLY/)
const again=await v('plan',{vision:true})
await v('execute',{...again,actions:[],x:0,y:0},'ask')
await assert.rejects(v('execute',again),/EXPIRED/)
assert.equal(observations.filter(x=>x==='point').length,1)
await assert.rejects(v('say',{task:'user text'}),/UNSUPPORTED/)
await v('say',{task:'done'})
visualSession.close()
console.log('PASS vision single target, guide, trusted coordinates, restricted speech and one-use execution')

const voiceOps=[]
let pendingPlan
const started=new Promise(resolve=>{pendingPlan=resolve})
const live=new DesktopSession({
  async call(op){voiceOps.push(op);return op==='read'?nodes:true},close(){}
},()=>{},async(_,task,n,signal)=>{
  if(task==='slow'){
    pendingPlan()
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  }
  return parseActions('[["click","OK"]]',n,true)
})
const talk=(op,fields={})=>live.handle({op,...fields},active,'ask')
try {
  await talk('select',{window:'d'.repeat(32)})
  await talk('listen',{continuous:true})
  const oldPlan=await talk('plan',{task:'first'})
  assert.equal(live.speech({eventName:'partial',text:'correction'}),false)
  await assert.rejects(talk('execute',oldPlan),/EXPIRED/)
  const planning=talk('plan',{task:'slow'})
  await started
  assert.equal(live.speech({eventName:'phrase',text:'approve'}),false)
  await assert.rejects(planning,{name:'AbortError'})
  assert(!voiceOps.includes('click'))
  const nextPlan=await talk('plan',{task:'next'})
  await talk('say',{task:'planned'})
  await talk('execute',nextPlan)
  assert.equal(voiceOps.filter(op=>op==='click').length,1)
  assert.equal(live.speech({eventName:'phrase',text:'停止'}),true)
} finally {live.close()}
assert.equal(live.speech({eventName:'phrase',text:'stop'}),false)
console.log('PASS voice correction revokes approval, interrupts planning and never approves execution')
