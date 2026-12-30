import assert from 'node:assert/strict'
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {graphPath,matchHipAdapter,graphOptions} from '../../src/platform/graph.mjs'
import {hipRoutes,verifyHipProfile} from '../../src/models/hip-profile.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {AscendCore} from '../../src/models/engine.mjs'

const gib=2**30
const base={name:'ROCm0',description:'AMD GPU',total:48*gib,free:44*gib}
const fast={...base,hip_profile:'gfx1151',wave_size:32,free:42*gib}
const probe={backend:'hip',protocol:1,type:'devices',devices:[fast]}
const gpu=matchHipAdapter([base],probe)
assert.deepEqual(gpu,{...base,hipProfile:'gfx1151',free:fast.free})
for(const patch of [{hip_profile:'gfx1150'},{wave_size:64},{name:'ROCm1'},{total:96*gib},
                    {description:'second GPU'},{free:-1}]){
  assert.equal(matchHipAdapter([base],{...probe,devices:[{...fast,...patch}]}),undefined)
}
assert.equal(matchHipAdapter([base,base],probe),undefined)
assert.equal(matchHipAdapter([base],{...probe,devices:[fast,fast]}),undefined)
assert.equal(matchHipAdapter([base],{...probe,backend:'vulkan'}),undefined)
assert.throws(()=>graphPath('runtime','cuda','gfx1151'))
assert.throws(()=>graphPath('runtime','hip','../gfx1151'))
assert.match(basename(graphPath('runtime','hip','gfx1151')),/^ascend-graph-gfx1151(\.exe)?$/)

if(process.platform==='win32'){
  // An installed release may already have a restricted HIP bundle.
  // Exercise both layouts without consulting or changing the developer's runtime.
  const runtime=await mkdtemp(join(tmpdir(),'ascend-hip-env-'))
  const before=process.env.ROCM_PATH
  try{
    const path=join(runtime,'sdk')
    const childPath=backend=>{
      const {env}=graphOptions(graphPath(runtime,backend),backend)
      return Object.entries(env).find(([key])=>key.toLowerCase()==='path')[1].split(';')
    }
    process.env.ROCM_PATH=path
    assert.equal(childPath('hip')[2],join(path,'bin'))
    assert.ok(!childPath('cuda').includes(join(path,'bin')))
    process.env.ROCM_PATH='relative'
    assert.ok(!childPath('hip').includes(join('relative','bin')))
    process.env.ROCM_PATH=path
    const hip=join(runtime,'ascend','hip')
    await mkdir(hip,{recursive:true})
    await writeFile(join(hip,'gfx1151-only'),'')
    const {env}=graphOptions(graphPath(runtime,'hip'),'hip')
    assert.equal(env.ROCM_PATH,undefined)
    assert.equal(process.env.ROCM_PATH,path)
    assert.deepEqual(childPath('hip').slice(0,2),[join(hip,'runtime'),hip])
    assert.ok(!childPath('hip').includes(join(path,'bin')))
  }finally{
    if(before===undefined)delete process.env.ROCM_PATH
    else process.env.ROCM_PATH=before
    await rm(runtime,{recursive:true,force:true})
  }
}

const profile={architecture:'qwen35moe',family:'auto',shards:1,blocks:40,embedding:2048,experts:256,
  expertsUsed:8,vocabulary:248320,kvBytes:20480,size:21*gib,limit:262144,path:'model.gguf'}
const ctx=135168
const force={ASCEND_HIP_PROFILE:'gfx1151'}
assert.deepEqual(hipRoutes(profile,gpu,ctx,{}),['gfx1151',''])
assert.deepEqual(hipRoutes(profile,gpu,ctx,force),['gfx1151'])
assert.deepEqual(hipRoutes(profile,gpu,ctx,{ASCEND_HIP_PROFILE:'generic'}),[''])
assert.throws(()=>hipRoutes(profile,gpu,ctx,{ASCEND_HIP_PROFILE:'unsupported'}))
assert.deepEqual(hipRoutes(profile,gpu,ctx,{ASCEND_GRAPH_LOOKAHEAD:'4'}),[''])
for(const patch of [{architecture:'qwen4exp'},{shards:2},{blocks:41},{embedding:3072},{experts:128},
                    {expertsUsed:4},{vocabulary:151936},{kvBytes:0},{fileType:7},{vision:{}},{nextn:1},
                    {draft:true},{size:0},{size:Number.NaN}]){
  assert.deepEqual(hipRoutes({...profile,...patch},gpu,ctx,{}),[''])
  assert.throws(()=>hipRoutes({...profile,...patch},gpu,ctx,force))
}
for(const patch of [{name:'ROCm1'},{hipProfile:null},{free:0},{total:0},{free:22*gib},{free:NaN}])
  assert.deepEqual(hipRoutes(profile,{...gpu,...patch},ctx,{}),[''])
const tighter={...gpu,free:25*gib}
assert.deepEqual(hipRoutes(profile,tighter,8192,{}),['gfx1151',''])
assert.deepEqual(hipRoutes(profile,tighter,ctx,{}),[''])
// One additional token forces another full block of KV, not just one row.
const exact={...profile,size:tighter.free-Math.floor(tighter.free/10)-8192*20480-128*2**20-20480}
assert.deepEqual(hipRoutes(exact,tighter,8192,{}),['gfx1151',''])
assert.deepEqual(hipRoutes(exact,tighter,8193,{}),[''])
const ready={allocated_ctx:ctx,backend:'hip',hip_profile:'gfx1151',device:fast,architecture:profile.architecture,
  offloaded:41,vision:false,batch:4096,ubatch:1024,prefix:true,mtpDepth:0,lookahead:0,
  gpu_greedy:true,hip_reduction:true}
assert.equal(verifyHipProfile(ready,'gfx1151',ctx,{}).hipReduction,true)
assert.equal(verifyHipProfile(ready,'gfx1151',ctx-1,{}).allocatedContext,ctx)
assert.throws(()=>verifyHipProfile(ready,'gfx1151',ctx+1,{}))
assert.equal(verifyHipProfile({...ready,hip_reduction:false},'gfx1151',ctx,{ASCEND_HIP_REDUCE:'off'}).hipReduction,false)
assert.equal(verifyHipProfile({...ready,hip_reduction:false,gpu_greedy:false},'gfx1151',ctx,
  {ASCEND_GRAPH_SAMPLING:'host'}).gpuGreedy,false)
assert.throws(()=>verifyHipProfile(ready,'',ctx,{}))
for(const patch of [{backend:'cuda'},{device:base},{allocated_ctx:undefined},{allocated_ctx:ctx+256},{offloaded:40},{batch:2048},{ubatch:512},
                    {prefix:false},{hip_reduction:false},{gpu_greedy:false},{lookahead:2},{mtpDepth:1}])
  assert.throws(()=>verifyHipProfile({...ready,...patch},'gfx1151',ctx,{}))

// Token strings can exceed the 128 KiB metadata window. Read only the array
// length for selection, then leave full model validation to the worker.
const header=await mkdtemp(join(tmpdir(),'hip-header-'))
try{
  const file=join(header,'sample.gguf')
  const u32=value=>{const data=Buffer.alloc(4);data.writeUInt32LE(value);return data}
  const u64=value=>{const data=Buffer.alloc(8);data.writeBigUInt64LE(BigInt(value));return data}
  const str=value=>Buffer.concat([u64(Buffer.byteLength(value)),Buffer.from(value)])
  const fields={block_count:40,embedding_length:2048,expert_count:256,expert_used_count:8,
    context_length:262144,full_attention_interval:4,'attention.head_count_kv':2,
    'attention.key_length':256,'attention.value_length':256}
  const make=async (type,length,kind=8)=>{
    await writeFile(file,Buffer.concat([Buffer.from('GGUF'),u32(3),u64(500),u64(Object.keys(fields).length+3),
      str('general.architecture'),u32(8),str('qwen35moe'),
      str('general.file_type'),u32(4),u32(type),
      ...Object.entries(fields).flatMap(([key,value])=>[str('qwen35moe.'+key),u32(4),u32(value)]),
      str('tokenizer.ggml.tokens'),u32(9),u32(kind),u64(length)]))
    return readModelProfile(file)
  }
  const matched=await make(15,248320)
  assert.equal(matched.kvBytes,20480)
  assert.equal(matched.expertsUsed,8)
  assert.equal(matched.vocabulary,248320)
  assert.deepEqual(hipRoutes(matched,gpu,ctx,{}),['gfx1151',''])
  for(const mismatch of [[14,248320],[15,248319],[15,248320,4]])
    assert.deepEqual(hipRoutes(await make(...mismatch),gpu,ctx,{}),[''])
}finally{await rm(header,{recursive:true,force:true})}

// Exercise the actual startup loop, including the epoch check on retries.
const state=await mkdtemp(join(tmpdir(),'ascend-hip-'))
const previous={...process.env}
try {
  delete process.env.ASCEND_GRAPH_LOOKAHEAD
  delete process.env.ASCEND_HIP_PROFILE
  const calls=[],events=[]
  const core=new AscendCore(state,state,e=>events.push(e))
  core.devices=async()=>[{backend:'hip',adapters:[gpu],names:[gpu.description]}]
  let failure='driver'
  core.startWorker=async({worker,context,backend})=>{
    calls.push([basename(worker.file).replace(/\.exe$/,''),context,backend])
    if(worker.file.includes('ascend-graph-gfx1151')){
      if(failure==='cancel')core.generation++
      throw Object.assign(Error(failure),{code:failure})
    }
    return 'standard'
  }
  const start=()=>core.start({path:profile.path,device:gpu.name},'hip',ctx,profile)
  assert.equal(await start(),'standard')
  assert.deepEqual(calls,[['ascend-graph-gfx1151',ctx,'hip'],['ascend-graph',ctx,'hip']])
  assert.ok(events.some(e=>e.type==='diagnostic' && /ROCm0/.test(e.message)))
  for(failure of ['cancel','EADDRINUSE','driver']){
    calls.length=0
    if(failure==='driver')process.env.ASCEND_HIP_PROFILE='gfx1151'
    await assert.rejects(start())
    assert.deepEqual(calls,[['ascend-graph-gfx1151',ctx,'hip']])
  }
  await assert.rejects(core.start(profile,'hip',262145,profile))
  await assert.rejects(core.start(profile,'cuda',ctx,profile))
} finally {
  for(const key of ['ASCEND_GRAPH_LOOKAHEAD','ASCEND_HIP_PROFILE'])
    if(previous[key]===undefined)delete process.env[key]
    else process.env[key]=previous[key]
  await rm(state,{recursive:true,force:true})
}
console.log('HIP worker selection, budget, execution evidence and retry policy passed')
