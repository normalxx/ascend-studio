import assert from 'node:assert/strict'
import {InferenceQueue} from '../../src/models/inference-queue.mjs'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'

const q=new InferenceQueue(2)
const record=[]
const active=Promise.withResolvers()
const a=q.run(null,async()=>{record.push('running');await active.promise;record.push('drained')})
const stop=new AbortController()
const b=q.run(stop.signal,()=>record.push('cancelled'))
const c=q.run(null,()=>{record.push('failed');throw Error('expected')})
await assert.rejects(q.run(null,()=>record.push('overflow')),{code:'ASCEND_BUSY'})
stop.abort()
await assert.rejects(b,{name:'AbortError'})
await assert.rejects(q.run(stop.signal,()=>record.push('already aborted')),{name:'AbortError'})
const d=q.run(null,()=>record.push('recovered'))
assert.deepEqual(record,['running'])
active.resolve()
await a
await assert.rejects(c,/expected/)
await d
assert.deepEqual(record,['running','drained','failed','recovered'])
const loading=Promise.withResolvers()
const e=q.run(null,()=>loading.promise)
const f=q.run(null,()=>record.push('should not run'))
q.close()
await assert.rejects(f,/closed/)
await assert.rejects(q.run(null,()=>true),/closed/)
loading.resolve(42)
assert.equal(await e,42)
assert.equal(record.length,4)

const queue=new InferenceQueue(1)
const started=Promise.withResolvers(),waiting=Promise.withResolvers(),done=Promise.withResolvers()
const cancelled=Promise.withResolvers()
let n=0
const api=await startLocalApi({
  context:2048,
  async generate({max},{signal}){
    const run=queue.run(signal,async()=>{
      ++n
      if(max===1){started.resolve();await done.promise}
      return {text:'OK',finish_reason:'stop',timings:{prompt_n:20,predicted_n:1}}
    })
    if(max===2){
      waiting.resolve()
      run.catch(()=>cancelled.resolve())
    }
    return run
  },
})
const post=(max,signal=AbortSignal.timeout(5000))=>fetch(api.endpoint+'/v1/responses',{
  method:'POST',body:JSON.stringify({input:'hello',max_output_tokens:max}),signal,
})
try{
  const running=post(1)
  await started.promise
  const ctrl=new AbortController()
  const pending=post(2,ctrl.signal)
  await waiting.promise
  const overflow=await post(3)
  assert.equal(overflow.status,429)
  assert.equal(overflow.headers.get('retry-after'),'1')
  assert.equal((await overflow.json()).error.code,'local_busy')
  ctrl.abort()
  await assert.rejects(pending,{name:'AbortError'})
  await cancelled.promise
  assert.equal(n,1)
  done.resolve()
  assert.equal((await running).status,200)
  assert.equal((await post(4)).status,200)
  assert.equal(n,2)
}finally{
  done.resolve()
  queue.close()
  api.close()
}
console.log('PASS FIFO worker, cancellation before dispatch, overload, close and HTTP recovery')
