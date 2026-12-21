import assert from 'node:assert/strict'
import {DesktopTask,parseRoute,routeTask} from '../../src/tools/desktop-task.mjs'
const active={}
const calc={app:'CalculatorApp',id:'a'.repeat(32),title:'test'}
const note={app:'Notepad',id:'b'.repeat(32),title:'empty'}
const catalog={items:[calc,note],foreground:calc.id}
const route=s=>parseRoute(s,catalog.items,catalog.foreground)
const valid='[["calc","do","1+2="],["note","write","{result}"]]'
for(const invalid of ['[]','not json',valid.slice(0,-1),'[["cmd","focus",""]]','[["note","write","{result}"]]',
  '[["files","focus","arbitrary path"]]','[["w10","do","press"]]','[["__proto__","do","x"]]','[["calc","write","x"]]','[["calc","exec","x"]]']){
  assert.throws(()=>route(invalid))
}
assert.equal(route('[["current","do","x"]]')[0].id,calc.id)
await assert.rejects(routeTask({endpoint:'https://example.com'},'x',catalog,new AbortController().signal),/LOCAL_ONLY/)
const calls=[],events=[]
const bridge={
  close(){},async call(op,args){
    calls.push([op,args])
    if(op==='read')return [{key:'display',name:'Display is 3',value:''}]
    if(op==='noteCheck')return 'blank'
    return true
  }
}
const task=new DesktopTask(bridge,e=>events.push(e),{
  route:async()=>route(valid),planner:async()=>[{op:'click',index:0,name:'=',key:'equal',before:''}]
})
task.catalog=catalog
const start=()=>task.start('request',active,'default')
const approve=(s,mode='default')=>task.approve({ticket:s.ticket},active,mode)
let first=await start()
assert(!calls.some(([op])=>op==='click'))
await assert.rejects(approve(first,'read'),/READ_ONLY/)
await assert.rejects(task.approve({ticket:first.ticket},{},'default'),/EXPIRED/)
let second=await approve(first)
assert.equal(second.goal,'3')
assert(!calls.some(([op])=>op==='note'))
await assert.rejects(approve(first),/EXPIRED/)
assert((await approve(second)).done)
assert.deepEqual(calls.find(([op])=>op==='note')[1],{window:note.id,key:'blank',value:'3'})
await assert.rejects(approve(second),/EXPIRED/)
await task.listen('zh-CN',true)
first=await start()
task.speech({eventName:'partial',text:'change'})
await assert.rejects(approve(first),/EXPIRED/)
task.speech({eventName:'phrase',text:'停止'})
assert.equal(events.at(-1).eventName,'stop')
task.cancel()
task.catalog={...catalog,items:[calc,note,{...note,id:'c'.repeat(32)}]}
task.route=async()=>route('[["note","write","hello"]]')
const pick=await start()
assert.equal(pick.choices.length,2)
await assert.rejects(task.approve({ticket:pick.ticket,choice:calc.id},active,'default'),/NO_TARGET/)
task.catalog={items:[]}
const launch=await start()
assert.equal(launch.op,'launch')
await assert.rejects(approve(launch,'read'),/READ_ONLY/)
task.close()
console.log('PASS local desktop routing, concrete actions, result handoff, correction, cancellation, stale approval, ambiguous targets')
