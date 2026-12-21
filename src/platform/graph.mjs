import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {fitContext} from '../models/vram.mjs'
import {capture} from '../core/process.mjs'

export function graphPath(runtime, backend) {
  if (!['metal', 'vulkan'].includes(backend)) throw Error('Unsupported graph backend')
  return join(runtime, 'ascend', backend, 'ascend-graph' + (backend === 'vulkan' ? '.exe' : ''))
}

export function graphAdapters(probe, backend) {
  if (probe?.protocol !== 1 || probe.type !== 'devices' || probe.backend !== backend ||
      !Array.isArray(probe.devices)) return []
  const validName = backend === 'vulkan' ? /^Vulkan\d+$/ : /^(MTL|Metal)\d+$/
  return probe.devices.filter(d =>
    validName.test(d?.name) && typeof d.description === 'string' && d.description.trim() &&
    Number.isSafeInteger(d.total) && d.total >= 0 && Number.isSafeInteger(d.free) && d.free >= 0
  ).sort((a,b) => Number(!!a.integrated)-Number(!!b.integrated) || b.free-a.free)
}

export async function probeGraph(runtime, backend) {
  const file = graphPath(runtime,backend)
  if (!existsSync(file)) return {installed:false, adapters:[]}
  try {
    const output = await capture(file,['--probe'])
    const adapters = graphAdapters(JSON.parse(output),backend)
    return {installed:true, adapters}
  } catch {
    return {installed:true, adapters:[], probeFailed:true}
  }
}

// The catalog uses the same estimate at 8K as the loader at the actual
// context length. Keep scratch space separate from model weights.
export function graphRoom(free,context) {
  if (!Number.isFinite(free) || free<=0 || !Number.isSafeInteger(context) || context<1) return 0
  return Math.max(0,free-Math.max(0.75*2**30,free*0.14,context*96*1024))
}

// Only plan GPU layers for the generic graph path. Expert streaming and CUDA
// have their own planners. A partial placement still requires a real GPU.
// Leave at least one block and compute scratch on a discrete GPU. A
// constrained device can still serve a shorter context and host layers.
export function graphContext(profile,adapter,requested,backend) {
  if (!adapter?.total || adapter.integrated || backend!=='vulkan' || !profile.blocks || !profile.size)
    return requested
  const oneLayer=Math.ceil(profile.size/profile.blocks)
  return fitContext(requested,adapter.free-oneLayer-256*2**20,96*1024)
}

export function planLayers(profile, adapter, context, backend) {
  if (!adapter?.name) throw Error('No GPU available')
  if (adapter.free===0 && adapter.total>0 && backend==='vulkan' && !adapter.integrated)
    throw Error('显存不足，无法将模型层放入 GPU。')
  if (!adapter.free || !profile.size) return -1
  const room = graphRoom(adapter.free,context)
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
