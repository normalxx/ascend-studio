// A failed worker may still own most of the GPU. Exercise the real process
// and API lifecycle with a deliberately invalid accelerator handshake.
import assert from 'node:assert/strict'
import {mock} from 'node:test'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,basename} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {GraphWorker} from '../../src/models/graph-worker.mjs'
import {ownedProcess} from '../../src/core/process.mjs'

const state=await mkdtemp(join(tmpdir(),'hip-retry-'))
const device={name:'ROCm0',description:'Test adapter',hipProfile:'gfx1151',free:40*2**30,total:48*2**30}
const profile={architecture:'qwen35moe',family:'auto',blocks:40,embedding:2048,shards:1,size:21*2**30,
  experts:256,expertsUsed:8,vocabulary:248320,kvBytes:20480,path:'test.gguf',identity:'f'.repeat(20),label:'test',limit:262144}
const runs=[],events=[]
const core=new AscendCore(state,state,e=>events.push(e))
core.devices=async()=>[{backend:'hip',names:[device.description],adapters:[device]}]
const prev={...process.env}
const start=()=>core.start({path:profile.path,device:device.name},'hip',8192,profile)
const closed=job=>job.child.exitCode!=null || job.child.signalCode!=null
const launched=Promise.withResolvers()
let hold=false,valid=false
const launch=mock.method(GraphWorker.prototype,'launch',function(){
  assert.ok(runs.every(closed),'new child launched before the prior worker closed')
  const fast=basename(this.file).includes('gfx1151')
  const reply={type:'ready',protocol:1,backend:'hip',device,context:8192,offloaded:41,
    architecture:profile.architecture,prefix:true,...(fast?{
      device:{...device,hip_profile:'gfx1151',wave_size:32},hip_profile:'gfx1151',
      allocated_ctx:valid?8192:4096,batch:4096,ubatch:1024,vision:false,mtpDepth:0,lookahead:0,
      gpu_greedy:true,hip_reduction:true}:{})}
  const source=hold?'process.stdin.resume()':
    'process.stdin.once("data",()=>console.log('+JSON.stringify(JSON.stringify(reply))+'))'
  const job=ownedProcess(process.execPath,['-e',source],{stdio:['pipe','pipe','pipe']})
  runs.push(job)
  if(hold)launched.resolve()
  return job
})
const keys=['ASCEND_GRAPH_LOOKAHEAD','ASCEND_HIP_PROFILE','ASCEND_GRAPH_SAMPLING','ASCEND_HIP_REDUCE']
try{
  for(const key of keys)delete process.env[key]
  const active=await start()
  assert.equal(runs.length,2)
  assert.equal(runs[1].child.pid,active.pid)
  assert.equal(active.tuning.hipProfile,undefined)
  assert.equal(active.device,device.name)
  assert.equal((await fetch(active.endpoint+'/health')).status,200)
  assert.equal(events.filter(e=>e.type==='engine:ready').length,1)
  await core.close()
  assert.ok(runs.every(closed))

  process.env.ASCEND_HIP_PROFILE='gfx1151'
  await assert.rejects(start(),/HIP profile/)
  assert.equal(runs.length,3)
  assert.ok(runs.every(closed))

  delete process.env.ASCEND_HIP_PROFILE
  hold=true
  const rejected=assert.rejects(start())
  await launched.promise
  await core.close()
  await rejected
  assert.equal(runs.length,4)
  assert.ok(runs.every(closed))
  assert.equal(events.filter(e=>e.type==='engine:ready').length,1)
  hold=false
  valid=true
  const recovered=await start()
  assert.equal(runs.length,5)
  assert.equal(recovered.pid,runs[4].child.pid)
  assert.equal(recovered.tuning.hipProfile,'gfx1151')
  assert.equal(recovered.tuning.allocatedContext,8192)
  assert.equal(recovered.tuning.hipReduction,true)
  assert.equal(events.filter(e=>e.type==='engine:ready').length,2)
  await core.close()
  assert.ok(runs.every(closed))
  console.log('PASS HIP teardown, fallback, strict selection, cancel during startup and recovery')
}finally{
  launch.mock.restore()
  await core.close()
  await Promise.all(runs.map(job=>job.close()))
  for(const name of keys){
    if(prev[name]===undefined)delete process.env[name]
    else process.env[name]=prev[name]
  }
  await rm(state,{recursive:true,force:true})
}
