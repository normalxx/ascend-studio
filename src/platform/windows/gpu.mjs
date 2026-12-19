import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { capture } from '../../core/process.mjs'

import {probeGraph} from '../graph.mjs'

const drivers = {
  cuda: { library: 'nvcuda.dll', adapter: /NVIDIA/i },
  vulkan: { library: 'vulkan-1.dll', adapter: /AMD|Radeon|Intel|NVIDIA|GeForce/i },
}
export const backends = Object.freeze(Object.keys(drivers))

export function serverPath(runtime, backend) {
  if (!backends.includes(backend)) throw new Error('Unsupported GPU backend')
  return join(runtime, 'ascend', backend, 'ascend-server.exe')
}

export async function devices(runtime) {
  const system = join(process.env.SystemRoot ?? 'C:/Windows', 'System32')
  const graph = await probeGraph(runtime, 'vulkan')
  const displays = await capture('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_VideoController | ForEach-Object Name',
  ]).then(value => value.split(/\r?\n/).filter(Boolean)).catch(() => [])
  return backends.map(backend => {
    const host = serverPath(runtime, backend)
    const installed = existsSync(host) &&
      existsSync(join(dirname(host), 'engines', 'infflow', 'infflow.dll'))
    const { library, adapter } = drivers[backend]
    const ready = installed && existsSync(join(system, library))
    const names = ready ? displays.filter(name => adapter.test(name)) : []
    if (ready && !displays.length) names.push(backend.toUpperCase())
    if (backend === 'vulkan' && graph.installed) {
      return {...graph, backend, specialized:installed, names:graph.adapters.length ? graph.adapters.map(d=>d.description) : names}
    }
    return {backend, installed, names, specialized:installed}
  })
}

export async function cudaMemory() {
  const system = join(process.env.SystemRoot ?? 'C:/Windows', 'System32')
  const info = await capture(join(system, 'nvidia-smi.exe'), [
    '--query-gpu=memory.total,memory.free,compute_cap', '--format=csv,noheader,nounits',
  ]).catch(() => '')
  // Use the primary device only. Memory on independent GPUs is not additive.
  const [total, free, capability] = info.split(/\r?\n/)[0].split(',').map(Number)
  return total > 0 && free >= 0 && free <= total
    ? { total: total * 2 ** 20, free: free * 2 ** 20, capability } : null
}
