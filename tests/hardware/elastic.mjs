// Opt-in. Use a dedicated test GPU. No fake capacity or model responses.
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const state=await mkdtemp(join(tmpdir(),'ascend-elastic-'))
const core=new AscendCore(resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime'),state,()=>{})
const profile=await readModelProfile(process.env.ASCEND_TEST_NVFP4)
try {
  const requested=Number(process.argv[2]||8192)
  const before=await core.cudaInfo()
  const active=await core.start(profile,'cuda',requested)
  const w=core.packed
  const stats=()=>console.log(JSON.stringify(active.tuning))
  const ask=async()=>{
    const r=await fetch(active.endpoint+'/v1/chat/completions',{method:'POST',
      headers:{'content-type':'application/json'},signal:AbortSignal.timeout(60000),
      body:JSON.stringify({temperature:0,max_tokens:96,messages:[{role:'user',
        content:'What is 31+48? Reply with only the number.'}]})})
    assert.equal(r.status,200)
    assert.match((await r.json()).choices[0].message.content,/\b79\b/)
  }
  console.log('Free MiB at launch',before.free/2**20)
  stats()
  await ask()
  if(w.info.segmented) {
    // Exercise the real native reserve protocol between turns, while idle.
    const slots=w.info.expertSlots
    const free=Math.floor((await core.cudaInfo()).free/2**20)
    await w.resize(free+384)
    const reduced=w.info.expertSlots
    assert(reduced<slots)
    stats()
    w.sampledAt=0
    await ask()
    stats()
    assert(w.info.expertSlots>reduced)
  } else if (process.env.ASCEND_TEST_REDUCED==='1') assert(active.context<requested)
  assert.equal(active.pid,core.active.pid)
  console.log('PASS native memory budget and correct reply')
} finally {
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
