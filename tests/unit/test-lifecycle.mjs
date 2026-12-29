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
