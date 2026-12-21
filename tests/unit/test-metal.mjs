// Runs on either supported OS. Supply the Metal host's framed protocol through a child
// process while exercising the real engine, local API, token budget and cancellation.
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {ownedProcess} from '../../src/core/process.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {countPrompt} from '../../src/core/context.mjs'
import {createGateway} from '../../src/models/gateway.mjs'
const root=await mkdtemp(join(tmpdir(),'ascend-mtl-'))
const core=new AscendCore(root,root,()=>{})
const adapter={name:'MTL0',description:'Apple fixture',total:16*2**30,free:12*2**30}
const profile={path:join(root,'两片.gguf'),label:'fixture',identity:'fixture-group',
  family:'auto',architecture:'qwen35',blocks:4,size:2**30,context:4096}
let gate,noGpu=false
core.devices=async()=>[{backend:'metal',names:[adapter.description],adapters:[adapter]}]
const start=core.startWorker.bind(core)
core.startWorker=o=>{
  assert.equal(o.worker.file,join(root,'ascend','metal','ascend-graph'))
  const fixture=new URL('./fixtures/metal-worker.mjs',import.meta.url)
  o.worker.launch=()=>ownedProcess(process.execPath,[fileURLToPath(fixture)],{
    cwd:root,env:{...process.env,TEST_NO_GPU:noGpu?'1':''},stdio:['pipe','pipe','pipe']})
  return start(o)
}
try {
  await assert.rejects(core.start({device:'MTL1'},'metal',4096,profile),/GPU/)
  noGpu=true
  await assert.rejects(core.start({},'metal',4096,profile),/confirm GPU/)
  assert.ok(!core.active)
  noGpu=false
  const active=await core.start({},'auto',4096,profile)
  assert.equal(active.executionPath,'ascend-graph-metal')
  assert.equal(active.device,'MTL0')
  assert.equal(active.mtp,false)
  gate=await createGateway(active,'test',()=>{})
  const body={messages:[{role:'user',content:'你好'}],max_tokens:24}
  assert.equal(await countPrompt(active.endpoint,body,AbortSignal.timeout(5000)),24)
  const worker=core.packed
  const controller=new AbortController()
  const aborted=worker.generate({prompt:worker.prompt({input:'cancel-test'}),max:8},{signal:controller.signal})
  setTimeout(()=>controller.abort(),60)
  await assert.rejects(aborted,{name:'AbortError'})
  const res=await fetch(gate.url+'/chat/completions',{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json'},signal:AbortSignal.timeout(8000)})
  const result=await res.json()
  assert.equal(res.status,200)
  assert.equal(result.choices[0].message.content,'你好')
  assert.equal(result.usage.completion_tokens,3)
  await gate.close()
  gate=null
  await core.close()
  assert.ok(!core.active)
  console.log('PASS simulated Metal device, process handshake, explicit failure, cancellation, UTF-8, HTTP and unload')
} finally {
  await gate?.close()
  await core.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
