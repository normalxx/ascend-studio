import {existsSync} from 'node:fs'
import {join,delimiter,dirname,resolve} from 'node:path'
import {freemem,totalmem} from 'node:os'
import {backends} from './backends.mjs'
import {fitContext} from '../models/vram.mjs'
import {capture} from '../core/process.mjs'

export function graphPath(runtime, backend) {
  if (!Object.hasOwn(backends,backend)) throw Error('Unsupported graph backend')
  return join(runtime, 'ascend', backend, 'ascend-graph' + (process.platform==='win32' && backend!=='metal' ? '.exe' : ''))
}

export function graphAdapters(probe, backend) {
  if (probe?.protocol !== 1 || probe.type !== 'devices' || probe.backend !== backend ||
      !Array.isArray(probe.devices)) return []
  if (!Object.hasOwn(backends,backend)) return []
  const validName = backends[backend].device
  return probe.devices.filter(d =>
    typeof d?.name==='string' && validName.test(d.name) &&
    typeof d.description === 'string' && d.description.trim() &&
    Number.isSafeInteger(d.total) && d.total >= 0 && Number.isSafeInteger(d.free) && d.free >= 0
  ).sort((a,b) => Number(!!a.integrated)-Number(!!b.integrated) || b.free-a.free)
}

// Use packaged side-by-side dependencies before consulting the caller's PATH.
export function graphOptions(file) {
  const env={...process.env}
  const key=Object.keys(env).find(k=>k.toLowerCase()==='path')??'PATH'
  env[key]=[join(dirname(file),'runtime'),dirname(file),env[key]].filter(Boolean).join(delimiter)
  return {cwd:dirname(file),env}
}

export async function graphDevices(runtime,ids) {
  return Promise.all(ids.map(async backend=>{
    const probe=await probeGraph(runtime,backend)
    return {backend,...probe,names:probe.adapters.map(d=>d.description),specialized:false}
  }))
}

export async function probeGraph(runtime, backend) {
  const file = resolve(graphPath(runtime,backend))
  if (!existsSync(file)) return {installed:false, adapters:[]}
  try {
    const output = await capture(file,['--probe'],graphOptions(file))
    const adapters = graphAdapters(JSON.parse(output),backend)
    if(new Set(adapters.map(d=>d.name)).size!==adapters.length)throw Error('Ambiguous adapter ID')
    if(backend==='cpu')for(const cpu of adapters)Object.assign(cpu,{integrated:true,total:totalmem(),free:freemem()})
    return {installed:true, adapters}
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
  if(backend==='cpu' && adapter?.free && profile.size)
    return fitContext(requested,adapter.free-profile.size-512*2**20,profile.kvBytes||96*1024)
  if (!adapter?.total || adapter.integrated || backend==='metal' || !profile.blocks || !profile.size)
    return requested
  const oneLayer=Math.ceil(profile.size/profile.blocks)
  return fitContext(requested,adapter.free-oneLayer-256*2**20,profile.kvBytes||96*1024)
}

export function planLayers(profile, adapter, context, backend) {
  if (!adapter?.name) throw Error('No GPU available')
  if (backend==='cpu') {
    if (adapter.name!=='CPU') throw Error('Invalid CPU device')
    return 0
  }
  if (adapter.free===0 && adapter.total>0 && backend!=='metal' && !adapter.integrated)
    throw Error('显存不足，无法将模型层放入 GPU。')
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
