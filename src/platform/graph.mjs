import {existsSync} from 'node:fs'
import {join,delimiter,dirname,resolve,isAbsolute} from 'node:path'
import {freemem,totalmem} from 'node:os'
import {backends} from './backends.mjs'
import {fitContext} from '../models/vram.mjs'
import {capture} from '../core/process.mjs'

export function graphPath(runtime, backend, variant = '') {
  if (!Object.hasOwn(backends,backend)) throw Error('Unsupported graph backend')
  if(variant!=='' && !(backend==='hip' && variant==='gfx1151'))throw Error('Unsupported graph variant')
  const name=variant?'ascend-graph-'+variant:'ascend-graph'
  return join(runtime, 'ascend', backend, name + (process.platform==='win32' && backend!=='metal' ? '.exe' : ''))
}

export function graphAdapters(probe, backend) {
  if (probe?.protocol !== 1 || probe.type !== 'devices' || probe.backend !== backend ||
      !Array.isArray(probe.devices)) return []
  if (!Object.hasOwn(backends,backend)) return []
  const validName = backends[backend].device
  return probe.devices.filter(d =>
    typeof d?.name==='string' && validName.test(d.name) &&
    typeof d.description === 'string' && d.description.trim() &&
    (backend!=='openvino' || !d.name.startsWith('OVGPU') || /\bIntel\b/i.test(d.description)) &&
    Number.isSafeInteger(d.total) && d.total >= 0 && Number.isSafeInteger(d.free) && d.free >= 0
  ).sort((a,b) => Number(!!a.integrated)-Number(!!b.integrated) || b.free-a.free)
}

// Use packaged side-by-side dependencies before consulting the caller's PATH.
export function graphOptions(file,backend,adapter) {
  const env={...process.env}
  const key=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH'
  // On Windows, HIP SDK installs can expose only a root variable.
  // Limit this search path to the HIP child, after any bundled runtime.
  const bundled=backend==='hip' && existsSync(join(dirname(file),'gfx1151-only'))
  if(bundled){
    // Resolve architecture data and BLAS from this distribution, never
    // combine a packaged library with a different user's SDK data.
    for(const k of Object.keys(env))
      if(/^(ROCM_PATH|HIP_PATH|ROCBLAS_TENSILE_LIBPATH|HIPBLASLT_TENSILE_LIBPATH)$/i.test(k))delete env[k]
  }
  const sdk=backend==='hip' && process.platform==='win32' && (env.ROCM_PATH || env.HIP_PATH)
  const vendor=sdk && isAbsolute(sdk) && !sdk.includes(delimiter) && join(sdk,'bin')
  env[key]=[join(dirname(file),'runtime'),dirname(file),vendor,env[key]].filter(Boolean).join(delimiter)
  if(backend==='openvino'){
    // The OpenVINO backend takes its device from a process property.
    // Never inherit a different target, stateful mode or shared model cache.
    for(const k of Object.keys(env))if(/^GGML_OPENVINO_/i.test(k))delete env[k]
    if(adapter&&!backends.openvino.device.test(adapter.name))throw Error('Invalid OpenVINO device')
    env.GGML_OPENVINO_DEVICE=adapter?adapter.name.slice(2):'CPU'
    env.GGML_OPENVINO_STATEFUL_EXECUTION='0'
    if(adapter?.name.startsWith('OVNPU')){
      env.GGML_OPENVINO_NPUW_FUNCALL_FOR_ALL='NO'
      env.GGML_OPENVINO_COMPILATION_NUM_THREADS='4'
      env.GGML_OPENVINO_NPU_COMPILER_TYPE='PLUGIN'
      env.GGML_OPENVINO_PREFILL_CHUNK_SIZE='64'
    }
  }
  return {cwd:dirname(file),env}
}

export async function graphDevices(runtime,ids) {
  return Promise.all(ids.map(async backend=>{
    const probe=await probeGraph(runtime,backend)
    return {backend,...probe,names:probe.adapters.map(d=>d.description),specialized:false}
  }))
}

// Some iGPU drivers report shared address space instead of the OS budget.
// Leave room for the app, staging and unrelated foreground programs.
export function sharedBudget(adapter,available=freemem(),hostTotal=0) {
  if(!adapter.integrated || !Number.isSafeInteger(available) || available<0)return adapter
  // With a firmware GPU reservation, Windows can expose *less* physical
  // RAM than the free device heap. Subtract even the entire system pool
  // before trusting that excess. Never add shared and reserved capacity.
  const reserved=Number.isSafeInteger(hostTotal) && hostTotal>=available && hostTotal>0 &&
    adapter.free<=adapter.total ? adapter.free-hostTotal : 0
  const budget=Math.max(0,reserved,available-Math.max(512*2**20,Math.floor(available/10)))
  const limit=Math.min(adapter.total || budget,adapter.free ?? budget,budget)
  return {...adapter,free:limit,hostLimited:true}
}

// A second HIP build is optional. Never remap the chosen ordinal between
// workers. If either probe is ambiguous, retain the standard HIP path.
export function matchHipAdapter(devices,probe) {
  const candidates=graphAdapters(probe,'hip')
  if(devices.length!==1 || candidates.length!==1 || probe.devices.length!==1)return
  const [base]=devices,[fast]=candidates
  if(base.name!=='ROCm0' || fast.name!==base.name || fast.description!==base.description ||
     fast.total!==base.total || fast.hip_profile!=='gfx1151' || fast.wave_size!==32)return
  return {...base,free:Math.min(base.free,fast.free),hipProfile:'gfx1151'}
}

export async function probeGraph(runtime, backend) {
  const file = resolve(graphPath(runtime,backend))
  if (!existsSync(file)) return {installed:false, adapters:[]}
  try {
    const output = await capture(file,['--probe'],graphOptions(file,backend))
    const adapters = graphAdapters(JSON.parse(output),backend)
    if(new Set(adapters.map(d=>d.name)).size!==adapters.length)throw Error('Ambiguous adapter ID')
    const restricted=backend==='hip' && existsSync(join(dirname(file),'gfx1151-only'))
    if(backend==='hip' && adapters.length===1 && (restricted || process.env.ASCEND_HIP_PROFILE!=='generic')){
      const companion=graphPath(runtime,backend,'gfx1151')
      if(existsSync(companion))try{
        const extra=await capture(companion,['--probe'],graphOptions(companion,backend))
        const match=matchHipAdapter(adapters,JSON.parse(extra))
        if(match)adapters[0]=match
      }catch{/* A missing runtime dependency must not disable generic HIP. */}
    }
    // Other AMD targets are supported by portable backends. A generic
    // HIP runtime installed separately may cover additional architectures.
    if(restricted && !adapters[0]?.hipProfile)return {installed:true, adapters:[]}
    if(backend==='cpu')for(const cpu of adapters)Object.assign(cpu,{integrated:true,total:totalmem(),free:freemem()})
    const hostTotal=process.platform==='win32' && backend==='vulkan' ? totalmem() : 0
    const bounded=['vulkan','opencl','openvino'].includes(backend)
      ? adapters.map(adapter=>sharedBudget(adapter,freemem(),hostTotal)) : adapters
    return {installed:true, adapters:bounded}
  } catch {
    return {installed:true, adapters:[], probeFailed:true}
  }
}

// The catalog uses the same estimate at 8K as the loader at the actual
// context length. Keep scratch space separate from model weights.
export function graphRoom(free,context,kvBytes=96*1024) {
  if (!Number.isFinite(free) || free<=0 || !Number.isSafeInteger(context) || context<1) return 0
  return Math.max(0,free-Math.max(0.75*2**30,free*0.14,context*kvBytes+256*2**20))
}

// Only plan GPU layers for the generic graph path. Expert streaming and CUDA
// have their own planners. A partial placement still requires a real GPU.
// Leave at least one block and compute scratch on a discrete GPU. A
// constrained device can still serve a shorter context and host layers.
export function graphContext(profile,adapter,requested,backend) {
  if((adapter?.hostLimited || (backend==='hip' && adapter?.integrated)) && profile.size)
    return fitContext(requested,adapter.free-profile.size-384*2**20,profile.kvBytes||96*1024)
  if(backend==='cpu' && adapter?.free && profile.size)
    return fitContext(requested,adapter.free-profile.size-512*2**20,profile.kvBytes||96*1024)
  if (!adapter?.total || adapter.integrated || backend==='metal' || !profile.blocks || !profile.size)
    return requested
  const oneLayer=Math.ceil(profile.size/profile.blocks)
  return fitContext(requested,adapter.free-oneLayer-256*2**20,profile.kvBytes||96*1024)
}

export function planLayers(profile, adapter, context, backend) {
  if (!adapter?.name) throw Error('No GPU available')
  if (backend==='openvino'){
    if(!backends.openvino.device.test(adapter.name)||!(adapter.free>0) ||
       !(profile.size>0) || graphRoom(adapter.free,context,profile.kvBytes)<profile.size)
      throw Error('Not enough memory for a complete OpenVINO placement.')
    return -1
  }
  if (backend==='cpu') {
    if (adapter.name!=='CPU') throw Error('Invalid CPU device')
    return 0
  }
  if (adapter.free===0 && adapter.total>0 && backend!=='metal' && !adapter.integrated)
    throw Error('显存不足，无法将模型层放入 GPU。')
  if (adapter.hostLimited && (adapter.free<=0 ||
      (profile.size && adapter.free<profile.size+context*(profile.kvBytes||96*1024)+384*2**20)))
    throw Error('GGUF 超出可用统一内存，请选择较小的量化模型。')
  if (!adapter.free || !profile.size) return -1
  const room = graphRoom(adapter.free,context,profile.kvBytes)
  if (room >= profile.size) return -1
  if (backend === 'metal' || adapter.integrated) {
    // Shared memory cannot be counted a second time as a separate CPU pool.
    if (adapter.total && profile.size > adapter.total*1.15)
      throw Error('GGUF 超出可用统一内存，请选择较小的量化模型。')
    return -1
  }
  const layers = Math.floor((profile.blocks ?? 0)*room/profile.size)
  if (layers < 1) throw Error('显存不足，无法将模型层放入 GPU。')
  return layers
}

const compactReplay=profile=>Number.isSafeInteger(profile.replayBytes) &&
  profile.replayBytes>0 && profile.replayBytes<profile.rollbackBytes

// Reserve one extra column for the selected token, plus per-step
// scheduling and logits headroom. Fall back to a full-state bound.
export function replayReserve(profile,depth) {
  if(!depth)return 0
  return depth*4*2**20+(compactReplay(profile)?(depth+1)*profile.replayBytes:depth*profile.rollbackBytes)
}

// Keep the requested context and layer placement ahead of speculation.
// Reserve for allocator/scratch growth before adding recurrent rollback rows.
export function planLookahead(profile,adapter,context,backend,layers,setting,placement) {
  if(backend==='openvino')return 0
  const auto = setting == null || setting === 'auto'
  const routed=['qwen35moe','qwen4exp'].includes(profile.architecture) && profile.experts>1
  if (backend!=='cpu' && ((layers!==-1 && !placement) || adapter?.integrated)) return 0
  if ((!routed && profile.architecture!=='qwen35') || !Number.isSafeInteger(profile.rollbackBytes) ||
      profile.rollbackBytes<=0 || ![profile.kvBytes,profile.size,adapter?.free].every(n=>Number.isSafeInteger(n) && n>0)) return 0
  const gpu=['cuda','vulkan'].includes(backend)
  const dense=gpu && layers===-1 && !routed && !placement
  // Costed on dense CUDA with compact recurrent replay. Other device
  // families retain their shorter automatic budgets until measured.
  const wide=dense && backend==='cuda' && compactReplay(profile)
  const explicit=/^[2-8]$/.test(setting) || (dense && /^(?:12|16|24|32)$/.test(setting))
  const target=auto ? (wide?32:gpu?8:backend==='cpu'?3:0) : explicit?Number(setting):0
  if (!target) return 0
  // Keep at least 90% of the pre-planned MoE budget for the shared
  // tensors and experts. Charge the replay reservation before placement.
  const slack=placement ? Math.floor(placement.budgetMiB*0.1)*2**20 :
    graphRoom(adapter.free,context,profile.kvBytes)-profile.size-192*2**20
  return [target,24,16,12,8,7,5,3].find(n=>n<=target && replayReserve(profile,n)<=slack)??0
}
