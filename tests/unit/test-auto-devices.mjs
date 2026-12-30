import assert from 'node:assert/strict'
import {autoDevices,retryableStart} from '../../src/models/auto-devices.mjs'
import {uniqueMain} from '../../src/models/qwen4-device.mjs'
import {AscendCore} from '../../src/models/engine.mjs'

const GiB=2**30
const dense={family:'auto',architecture:'qwen35',size:5*GiB,blocks:32,kvBytes:32768}
const routed={family:'qwen4',architecture:'qwen4exp',size:32*GiB,blocks:41,kvBytes:25600,experts:256}
const card=(name,free,integrated=false)=>({name,description:name,total:Math.max(8,free)*GiB,free:GiB*free,integrated})
const device=(backend,...adapters)=>({backend,adapters,names:adapters.map(a=>a.name),specialized:false})
const cpu=device('cpu',card('CPU',22,true))
const cuda=device('cuda',card('CUDA0',7))
const hip=device('hip',{...card('ROCm0',53,true),hipProfile:'gfx1151'})
const vulkan=device('vulkan',card('Vulkan0',12,true),card('Vulkan1',7))
const opencl=device('opencl',card('GPUOpenCL',12,true))
const choose=(devices,profile=dense,mode)=>autoDevices(devices,profile,8192,mode)
const list=[cpu,opencl,vulkan,cuda,device('openvino',card('OVCPU',16))]
assert.deepEqual(choose(list).map(d=>d.backend),['cuda','vulkan','opencl','cpu'])
assert.equal(choose(list)[1].adapters[0].name,'Vulkan1')
assert.equal(vulkan.adapters[0].name,'Vulkan0')
assert.equal(choose([device('cuda',card('CUDA0',3),card('CUDA1',4)),vulkan])[0].backend,'vulkan')
assert.equal(choose([device('cuda',card('CUDA0',0),card('CUDA1',9)),cpu])[0].adapters[0].name,'CUDA1')
assert.equal(choose([device('cuda',card('CUDA0',1)),vulkan,cpu])[0].backend,'vulkan')
assert.equal(choose([cpu,hip,vulkan],{...routed,architecture:'qwen35moe',family:'auto'})[0].backend,'hip')
assert.equal(choose([hip,{...cuda,specialized:true}],routed,'nvfp4')[0].backend,'cuda')
assert.equal(choose([cpu,device('openvino',card('OVCPU',15))])[0].backend,'cpu')
const streamOnly={backend:'cuda',names:['GPU'],specialized:true,adapters:[]}
assert.equal(choose([vulkan,streamOnly],routed,'gguf')[0].backend,'cuda')
assert.equal(choose([vulkan,streamOnly],dense)[0].backend,'vulkan')
for(const e of [{code:'EADDRINUSE'},{name:'AbortError'},{code:'ABORT_ERR'},Error('Startup cancelled')])
  assert.equal(retryableStart(e),false)
assert.ok(retryableStart(Error('device lost')))
const gguf={family:'qwen4',path:'main.gguf'}
assert.equal(uniqueMain([gguf,{...gguf,draft:true},{...gguf,path:'expert.ascend'}]),gguf)
assert.equal(uniqueMain([gguf,{...gguf,path:'second.gguf'}]),undefined)

const order=[]
function instance(devices) {
  order.length=0
  const core=new AscendCore('.','.',()=>{})
  core.devices=async()=>devices
  core.cudaInfo=async()=>({total:8*GiB,free:7*GiB,capability:12})
  core.startGraph=async(backend,adapter)=>{
    order.push(adapter.name)
    if(backend!=='cpu')throw Error('unsupported kernels')
    return core.active={backend}
  }
  return core
}
let core=instance(list)
const active=await core.start({},'auto',8192,dense)
assert.equal(active.backend,'cpu')
assert.equal(active.selection.fallback,true)
assert.deepEqual(order,['CUDA0','Vulkan1','Vulkan0','GPUOpenCL','CPU'])
core=instance([cpu,cuda])
await assert.rejects(core.start({device:'CUDA0'},'cuda',8192,dense),/unsupported kernels/)
assert.deepEqual(order,['CUDA0'])
for(const e of [Object.assign(Error('port'),{code:'EADDRINUSE'}),new DOMException('stop','AbortError')]){
  core=instance([cpu,cuda])
  core.startGraph=async b=>{order.push(b);throw e}
  await assert.rejects(core.start({},'auto',8192,dense),err=>err===e)
  assert.deepEqual(order,['cuda'])
}
if(process.platform==='win32'){
  core=instance([cpu,{...cuda,specialized:true}])
  core.startCoreBackend=async (backend,model)=>{
    order.push(model.mtp??'main')
    if(model.mtp)throw Error('unsupported draft')
    return core.active={backend,mtp:false}
  }
  const plain=await core.start({...gguf,mtp:'draft'},'auto',8192,routed)
  assert.deepEqual(order,['draft','main'])
  assert.equal(plain.backend,'cuda')
  assert.ok(plain.selection.fallback && plain.selection.withoutDraft)
  core=instance([cpu])
  const onCPU=await core.start({...gguf,mtp:'missing'},'auto',8192,routed)
  assert.equal(onCPU.backend,'cpu')
  assert.equal(onCPU.selection.withoutDraft,true)
  assert.deepEqual(order,['CPU'])
}
console.log('PASS memory ranking, independent adapters, strict pins, startup failures, draft and cancellation')
