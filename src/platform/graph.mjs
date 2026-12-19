import {existsSync} from 'node:fs'
import {join} from 'node:path'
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

// Only plan GPU layers for the generic graph path. Expert streaming and CUDA
// have their own planners. A partial placement still requires a real GPU.
export function planLayers(profile, adapter, context, backend) {
  if (!adapter?.name) throw Error('No GPU available')
  if (!adapter.free || !profile.size) return -1
  const GiB = 2**30
  const reserve = Math.max(0.75*GiB, adapter.free*0.14, context*96*1024)
  const room = Math.max(0, adapter.free-reserve)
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
