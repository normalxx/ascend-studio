import assert from 'node:assert/strict'
import {matchingGGUF,qwen4Device} from '../../src/models/qwen4-device.mjs'
import {packFamily} from '../../src/models/qwen4-pack.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {qwen4Args} from '../../src/models/qwen4-worker.mjs'
import {catalog,suitability,suggestedModel} from '../../src/models/catalog.mjs'
const ada={capability:8.9}, bw={capability:12}
const packed={family:packFamily,id:'packed'}, gguf={path:'q4.gguf',id:'gguf',family:'qwen4'}
assert.equal(qwen4Device(ada),'gguf')
assert.equal(qwen4Device(bw),'nvfp4')
assert.equal(qwen4Device({capability:8.6}),'portable')
assert.equal(qwen4Device(null),'unknown')
assert.equal(matchingGGUF(packed,'auto',ada,[gguf,{...gguf,draft:true}]),gguf)
assert.equal(matchingGGUF(packed,'auto',bw,[gguf]),packed)
assert.equal(matchingGGUF(packed,'cuda',ada,[gguf]),packed)
for(const rows of [[],[gguf,{...gguf,id:'other'}],[{...gguf,draft:true}],[{...gguf,family:'auto'}]])
  assert.throws(()=>matchingGGUF(packed,'auto',ada,rows),/GGUF/)
// Architecture controls kernels. Reported memory only controls residency.
// Include driver-reserved space and a busy 16 GiB card with 8 GiB free.
for(const capability of [8.9,12])for(const totalMiB of [8151,16343]) {
  const gpu={capability,total:totalMiB * 2**20,free:(totalMiB-1250) * 2**20}
  const hw={gpu,packed:true,cuda:true,ram:32*2**30,available:24*2**30}
  assert.equal(suitability(catalog.find(m=>m.quant==='UD-Q4_K_M'),hw),'recommended')
  const fp4=capability===12
  for (const row of catalog.filter(m=>m.draft||m.packed))
    assert.equal(suitability(row,hw),fp4?'recommended':'device')
  assert.equal(matchingGGUF(packed,'auto',gpu,[gguf]),fp4?packed:gguf)
  if (fp4) {
    const args=qwen4Args('test.ascend',66661,gpu)
    assert.equal(args[args.indexOf('--expert-cache')+1],'auto')
    assert(args.includes('--vram-reserve-mib'))
  }
  if(totalMiB>16000) {
    const busy={...gpu,free:7000*2**20}
    assert.deepEqual(qwen4Args('test.ascend',66661,busy),qwen4Args('test.ascend',66661,{...busy,total:8151*2**20}))
    assert.equal(suitability(catalog[0],{...hw,gpu:{...gpu,free:5*2**30}}),'busy')
  }
}
console.log('PASS Ada and Blackwell at 8 and 16 GiB, including memory pressure')
const GiB=2**30
const reserved={ram:16*GiB,available:9*GiB,shared:true,graph:true,
  graphGpu:{integrated:true,total:54*GiB,free:52*GiB}}
const full=catalog.find(m=>m.quant==='UD-Q4_K_M')
assert.equal(suitability(full,reserved),'recommended')
assert.equal(suitability(full,{...reserved,graphGpu:{...reserved.graphGpu,free:24*GiB}}),'busy')
assert.equal(suitability(full,{...reserved,graphGpu:{...reserved.graphGpu,total:10*GiB,free:9*GiB}}),'memory')
function candidate(gpu,extra={}) {
  const hw={cuda:true,vulkan:true,packed:true,gpu,graphGpu:gpu,ram:32*GiB,available:24*GiB,...extra}
  const rows=catalog.map(m=>({...m,fit:suitability(m,hw),size:m.parts.reduce((n,p)=>n+p.size,0),enough:true,room:true}))
  return suggestedModel(rows)
}
for(const capability of [8.9,12]) {
  for(const capacity of [4,6,8,10,12,16,24,32]) {
    const gpu={capability,total:capacity*GiB-41*2**20,free:(capacity-1)*GiB}
    const choice=candidate(gpu)
    if(capacity<=6) {
      assert.equal(choice.name,'Qwen3.5-4B')
      assert.equal(choice.fit,capacity===4?'partial':'recommended')
    } else {
      assert.equal(choice.name,'Qwen4-35B-A3B')
      assert.equal(!!choice.packed,capability===12)
    }
    assert.equal(candidate({...gpu,free:0}),undefined)
    assert.equal(candidate({...gpu,free:gpu.total+1}),undefined)
    assert.equal(candidate(gpu,{available:2*GiB}),undefined)
    if(choice.packed) assert(qwen4Args('x',8192,gpu).includes('--vram-reserve-mib'))
  }
  const gpu={capability,total:16*GiB,free:5*GiB}
  assert.equal(candidate(gpu).name,'Qwen3.5-4B')
  const graphGpu={total:12*GiB,free:9*GiB}
  assert.equal(candidate(gpu,{graphGpu}).name,'Qwen3.5-9B')
  assert.equal(candidate(gpu,{graphGpu:{...graphGpu,free:0}}),undefined)
}
console.log('PASS 4/6/8/10/12/16/24/32 GiB catalog selection, pressure, separate CUDA and Vulkan budgets')
if(process.platform==='win32') {
  for(const gpu of [ada,bw,null,{capability:8.6}]) {
    const core=new AscendCore('.','.',()=>{})
    core.cudaInfo=async()=>gpu
    core.devices=async()=>[{backend:'cuda',names:['NVIDIA']},{backend:'vulkan',names:['Vulkan']}]
    core.startCoreBackend=async(backend,model)=>({backend,model})
    const result=await core.start({...gguf,mtp:'draft'},'auto',8192,gguf)
    assert.equal(result.backend,gpu?.capability===8.6?'vulkan':'cuda')
    assert.equal(result.model.mtp,gpu===bw?'draft':undefined)
    assert.equal(!!result.model.directGGUF,gpu!==bw)
  }
}
console.log('PASS Ada and Blackwell, absent and ambiguous GGUF, unsupported and unreported GPU')
