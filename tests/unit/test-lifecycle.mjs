import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {setImmediate as tick} from 'node:timers/promises'
import {AscendCore} from '../../src/models/engine.mjs'
import {loopbackPort} from '../../src/core/process.mjs'

const core=new AscendCore('.', '.', ()=>{})
const model={label:'fixture'}
const metadata={family:'auto',context:4096}
const start=()=>core.start(model,'cuda',4096,metadata)
const pause=Promise.withResolvers()
let attempts=0
core.devices=async()=>{await pause.promise;return [{backend:'cuda',names:['test']}]}
core.startCoreBackend=async()=>{attempts++;return {ok:true}}
const pending=start()
await assert.rejects(start(),/加载或卸载/)
await assert.rejects(core.switchModel(model,'auto',4096),/加载或卸载/)
let done=false
const closing=core.close()
assert.equal(core.close(),closing)
closing.then(()=>{done=true})
await tick()
assert.equal(done,false)
await assert.rejects(start(),/加载或卸载/)
pause.resolve()
await assert.rejects(pending,/cancelled/i)
await closing
assert.equal(attempts,0)
assert.equal(done,true)
const listener=createServer(()=>assert.fail('No HTTP request should be sent to an occupied port'))
listener.listen(0,'127.0.0.1')
await once(listener,'listening')
core.port=listener.address().port
try{
  await assert.rejects(start(),{code:'EADDRINUSE'})
  assert.equal(attempts,0)
}finally{
  await new Promise(resolve=>listener.close(resolve))
}
assert.equal(await loopbackPort(core.port),core.port)
assert.deepEqual(await start(),{ok:true})
assert.equal(attempts,1)
const release=Promise.withResolvers()
let closes=0
core.packed={close:async()=>{closes++;await release.promise}}
const first=core.close()
await tick()
const second=core.close()
assert.equal(first,second)
assert.equal(closes,1)
release.resolve()
await Promise.all([first,second])
console.log('PASS single model launch, unload barrier, stale epoch, port collision and retry')

const order=[]
const multiple=new AscendCore('.', '.', ()=>{})
multiple.devices=async()=>[{backend:'vulkan',names:['A','B'],adapters:[{name:'A'},{name:'B'}],specialized:true}]
multiple.startGraph=async(_,adapter)=>{
  order.push(adapter.name)
  if(adapter.name==='A')throw Error('out of memory')
  return adapter.name
}
multiple.startCoreBackend=async()=>{order.push('native');return 'native'}
assert.equal(await multiple.start(model,'auto',4096,metadata),'B')
assert.deepEqual(order.splice(0),['A','B'])
await assert.rejects(multiple.start({...model,device:'A'},'vulkan',4096,metadata),/out of memory/)
assert.deepEqual(order.splice(0),['A'])
await assert.rejects(multiple.start({...model,device:'C'},'vulkan',4096,metadata),/GPU/)
assert.deepEqual(order,[])
multiple.startGraph=async(_,adapter)=>{order.push(adapter.name);throw Error('memory')}
assert.equal(await multiple.start(model,'vulkan',4096,metadata),'native')
assert.deepEqual(order,['A','B','native'])
console.log('PASS automatic adapter retry and strict manual pinning')
