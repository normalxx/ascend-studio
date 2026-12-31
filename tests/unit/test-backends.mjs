import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {platformFor} from '../../src/platform/index.mjs'
import {backends} from '../../src/platform/backends.mjs'
import {graphAdapters,graphContext,graphPath,planLayers} from '../../src/platform/graph.mjs'
import {executionRoutes} from '../../src/models/engine.mjs'
import {kvFootprint} from '../../src/models/gguf.mjs'
import {validateGraph} from '../../src/models/graph-worker.mjs'
import {suitability} from '../../src/models/catalog.mjs'
const G=2**30
const all=['cuda','hip','sycl','musa','cann','vulkan','opencl','openvino','cpu']
for(const arch of ['x64','arm64'])assert.deepEqual(platformFor('linux',arch).backends,all)
assert.throws(()=>platformFor('linux','ia32'))
assert.throws(()=>graphPath('runtime','__proto__'))
const devices={cuda:'CUDA0',vulkan:'Vulkan1',metal:'MTL0',hip:'ROCm0',sycl:'SYCL0',
  cann:'CANN0',musa:'MUSA0',opencl:'GPUOpenCL',openvino:'OVNPU',cpu:'CPU'}
assert.deepEqual(Object.keys(backends).sort(),Object.keys(devices).sort())
const profile={blocks:32,size:3*G,architecture:'qwen35',family:'auto'}
for(const [backend,name] of Object.entries(devices)){
  const device={name,description:'Fixture',free:5*G,total:8*G}
  const probe={type:'devices',protocol:1,backend,devices:[device,{...device,name:'../unsafe'}]}
  assert.deepEqual(graphAdapters(probe,backend),[device])
  assert.deepEqual(graphAdapters({...probe,backend:'fake'},backend),[])
  const row={...probe,type:'ready',context:8192,offloaded:backend==='cpu'?0:33,device,architecture:'qwen35'}
  assert.equal(validateGraph(row,backend,device,8192).layers,row.offloaded)
  assert.throws(()=>validateGraph({...row,offloaded:backend==='cpu'?33:0},backend,device,8192))
  assert.equal(planLayers(profile,device,8192,backend),backend==='cpu'?0:-1)
  assert.deepEqual(executionRoutes({backend,specialized:false},device,profile,{},null),['graph'])
}
const hardware={backend:'cuda',specialized:true}
const gpu={name:'CUDA0',total:8*G,free:6*G}
const moe={...profile,experts:256,family:'qwen4'}
assert.deepEqual(executionRoutes(hardware,gpu,moe,{},'nvfp4'),['native','graph'])
assert.deepEqual(executionRoutes(hardware,gpu,moe,{},'portable'),['graph'])
assert.deepEqual(executionRoutes(hardware,gpu,moe,{mtp:{}},'nvfp4'),['native'])
assert.deepEqual(executionRoutes(hardware,gpu,moe,{mtp:{}},'portable'),[])
assert.deepEqual(executionRoutes(hardware,gpu,profile,{},null),['graph','native'])
assert.deepEqual(executionRoutes(hardware,gpu,profile,{device:'CUDA0'},null),['graph'])
assert.deepEqual(executionRoutes(hardware,null,profile,{device:'CUDA0'},null),[])
const geometry={'block_count':32,'attention.key_length':256,'attention.value_length':256,
  'attention.head_count_kv':4,'full_attention_interval':4}
const get=k=>geometry[k.slice(k.indexOf('.')+1)]
assert.equal(kvFootprint(get,'qwen35'),32768)
assert.equal(kvFootprint(get,'llama'),131072)
assert.equal(kvFootprint(()=>undefined,'unknown'),undefined)
assert.equal(kvFootprint(()=>4294967295,'fake'),undefined)
assert.ok(graphContext({...profile,kvBytes:32768},gpu,98304,'cuda')>
  graphContext({...profile,kvBytes:131072},gpu,98304,'cuda'))
assert.throws(()=>graphContext(profile,{free:G},4096,'cpu'))
assert.equal(suitability({parts:[{size:2*G}]},{cpu:true,ram:8*G,available:7*G}),'partial')
for(const args of [['--backend','nope'],['--device','CUDA0'],['--port','80'],['--context','NaN']]){
  const p=spawnSync(process.execPath,[join('scripts','serve.mjs'),...args],{encoding:'utf8',timeout:12000})
  assert.equal(p.status,1)
  assert.match(p.stderr,/Unsupported|Invalid|Select a backend/)
}
console.log('PASS backend inventory, device placement, graph routing, KV geometry, invalid service options')
