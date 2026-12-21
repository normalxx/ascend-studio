// Use a real Vulkan adapter and a 4B Q4 GGUF. Cap only the reported free
// budget for one run. This is not a physical 4 GiB card or a VRAM limit.
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const profile=await readModelProfile(resolve(process.argv[2]))
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME || 'runtime')
const state=await mkdtemp(join(tmpdir(),'ascend-vram-'))
const core=new AscendCore(runtime,state,()=>{})
const devices=core.devices.bind(core)
const GiB=2**30
const observed=[]
try {
  for(const limited of [true,false]) {
    const list=await devices()
    const device=list.find(d=>d.backend==='vulkan')?.adapters?.find(d=>!d.integrated && d.free>=5*GiB)
    assert(device,'Requires a discrete Vulkan device with 5 GiB available')
    const actual=device.free
    if(limited) device.free=3*GiB
    core.devices=async()=>list
    const active=await core.start({...profile,device:device.name},'vulkan',8192)
    assert.equal(active.executionPath,'ascend-graph-vulkan')
    assert.equal(active.device,device.name)
    const layers=active.tuning.layers
    assert(limited ? layers>0 && layers<profile.blocks : layers>=profile.blocks)
    observed.push(layers)
    const res=await fetch(active.endpoint+'/v1/chat/completions',{method:'POST',
      headers:{'content-type':'application/json'},signal:AbortSignal.timeout(60000),
      body:JSON.stringify({model:'ascend-local',messages:[{role:'user',
        content:'What is 31+48? Give the number only.'}],temperature:0,max_tokens:64})})
    assert.equal(res.status,200)
    const {choices}=await res.json()
    assert.match(choices[0].message.content,/\b79\b/)
    console.log({gpu:active.tuning.gpu,actualMiB:Math.floor(actual/2**20),
      plannedMiB:Math.floor(device.free/2**20),layers,answer:79})
    await core.close()
  }
  assert(observed[1]>observed[0])
  console.log('PASS real Vulkan inference at two reported memory budgets')
} finally {
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
