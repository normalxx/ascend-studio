// Exercise the Ada dispatch policy on a CUDA test machine. The GPU stays real.
import assert from 'node:assert/strict'
import {mkdtemp,readdir,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
const profile=await readModelProfile(process.env.ASCEND_TEST_QWEN4)
assert.equal(profile.family,'qwen4')
const state=await mkdtemp(join(tmpdir(),'ascend-original-'))
const core=new AscendCore(resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime'),state,()=>{})
try {
  const gpu=await core.cudaInfo()
  console.log('CUDA capability',gpu?.capability,'routing as 8.9')
  core.cudaInfo=async()=>({...gpu,capability:8.9})
  const active=await core.start({...profile,mtp:'must-not-open.gguf'},'cuda',8192)
  assert.equal(active.executionPath,'ascend-native-qwen4')
  assert(active.directGGUF&&!active.mtp)
  const r=await fetch(active.endpoint+'/v1/chat/completions',{method:'POST',
    headers:{'content-type':'application/json'},signal:AbortSignal.timeout(150000),
    body:JSON.stringify({model:'ascend-local',temperature:0,max_tokens:384,
      messages:[{role:'user',content:'Explain how a database uses a B-tree. Give one example in about 100 words.'}]})})
  assert.equal(r.status,200)
  const {choices,timings}=await r.json()
  assert.match(choices[0].message.content,/tree|index|node/i)
  assert(timings.predicted_per_second>0)
  assert(!(await readdir(state,{recursive:true})).some(name=>/\.ascend$/.test(name)))
  console.log('PASS original GGUF, zero FP4 cache or draft',profile.shards,
    timings.prompt_n,timings.predicted_n,timings.predicted_per_second)
} finally {
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
