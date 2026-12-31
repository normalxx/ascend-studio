import assert from 'node:assert/strict'
import {join} from 'node:path'
import {graphAdapters,graphOptions,planLayers,planLookahead} from '../../src/platform/graph.mjs'
import {verifyDraftTimings} from '../../src/models/graph-worker.mjs'

const GiB=2**30
const backend='openvino'
const profile={blocks:32,architecture:'qwen35',size:3*GiB,kvBytes:32768,rollbackBytes:50*2**20}
const device={name:'OVCPU',description:'Intel CPU',integrated:true,free:7*GiB,total:16*GiB}
const gpu={...device,name:'OVGPU.0',description:'Intel Graphics'}
const npu={...device,name:'OVNPU',description:'Intel AI Boost'}
const probe={type:'devices',protocol:1,backend,devices:[
  device,gpu,npu,{...gpu,name:'OVGPU.1',description:'NVIDIA GPU'},
  ...['OV','OVAUTO','OVGPU.0:CPU','GPU','OVCPUx','OVNPU.1234','OVNPU.0.0'].map(name=>({...device,name}))
]}
assert.deepEqual(graphAdapters(probe,backend),[device,gpu,npu])
const file=join('runtime','ascend','openvino','ascend-graph')
const bad={GGML_OPENVINO_DEVICE:'AUTO:CPU,GPU',GGML_OPENVINO_STATEFUL_EXECUTION:'1',
  GGML_OPENVINO_CACHE_DIR:'external',GGML_OPENVINO_GPU_CONFIG:'bad',GGML_OPENVINO_NPU_CONFIG:'bad'}
const saved=Object.keys(bad).map(key=>[key,process.env[key]])
try{
  Object.assign(process.env,bad)
  for(const adapter of [device,gpu,npu]){
    const env=graphOptions(file,backend,adapter).env
    assert.equal(env.GGML_OPENVINO_DEVICE,adapter.name.slice(2))
    assert.equal(env.GGML_OPENVINO_STATEFUL_EXECUTION,'0')
    assert.equal(env.GGML_OPENVINO_CACHE_DIR,undefined)
    assert.equal(env.GGML_OPENVINO_GPU_CONFIG,undefined)
    assert.notEqual(env.GGML_OPENVINO_NPU_CONFIG,'bad')
    assert.equal(env.GGML_OPENVINO_NPUW_FUNCALL_FOR_ALL,adapter===npu?'NO':undefined)
    assert.equal(env.GGML_OPENVINO_NPU_COMPILER_TYPE,adapter===npu?'PLUGIN':undefined)
    assert.equal(env.GGML_OPENVINO_COMPILATION_NUM_THREADS,adapter===npu?'4':undefined)
    assert.equal(env.GGML_OPENVINO_PREFILL_CHUNK_SIZE,adapter===npu?'64':undefined)
    assert.equal(process.env.GGML_OPENVINO_DEVICE,bad.GGML_OPENVINO_DEVICE)
    assert.equal(planLayers(profile,adapter,8192,backend),-1)
    assert.throws(()=>planLayers(profile,{...adapter,free:3*GiB},8192,backend),/complete OpenVINO/)
    assert.equal(planLookahead(profile,adapter,8192,backend,-1,'8'),0)
  }
  assert.equal(graphOptions(file,backend).env.GGML_OPENVINO_DEVICE,'CPU')
  assert.throws(()=>graphOptions(file,backend,{name:'OVMULTI:GPU,CPU'}))
}finally{
  for(const [k,v] of saved)if(v===undefined)delete process.env[k];else process.env[k]=v
}

for(const dev of [device,gpu,npu]){
  const info={backend,device:dev.name}
  const valid={predicted_n:10,openvino_device:dev.name.slice(2),openvino_calls:11}
  const verify=(overrides={})=>verifyDraftTimings({...valid,...overrides},info,false)
  verify()
  if(dev===npu)verify({openvino_device:'NPU.0'})
  for(const openvino_device of [undefined,'',null,'GPU.01','NPU.0.other','AUTO:GPU,CPU',dev===device?'GPU':'CPU'])
    assert.throws(()=>verify({openvino_device}),/OpenVINO/)
  for(const openvino_calls of [undefined,0,-2,1.5,Infinity])
    assert.throws(()=>verify({openvino_calls}),/OpenVINO/)
  assert.throws(()=>verifyDraftTimings(valid,{backend:'cuda'},false),/OpenVINO/)
}
console.log('PASS OpenVINO selection, isolated child configuration, memory and completed inference proof')
