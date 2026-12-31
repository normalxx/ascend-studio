import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { capture } from '../../core/process.mjs'

import {graphDevices} from '../graph.mjs'
import {hostBackends} from '../backends.mjs'

const drivers = {
  cuda: { library: 'nvcuda.dll', adapter: /NVIDIA/i },
  vulkan: { library: 'vulkan-1.dll', adapter: /AMD|Radeon|Intel|NVIDIA|GeForce/i },
}
export const backends = hostBackends('win32')

export function serverPath(runtime, backend) {
  if (!Object.hasOwn(drivers,backend)) throw new Error('Unsupported GPU backend')
  return join(runtime, 'ascend', backend, 'ascend-server.exe')
}

export async function devices(runtime) {
  const system = join(process.env.SystemRoot ?? 'C:/Windows', 'System32')
  // A successful native device probe is more precise than a display-driver list.
  // Start PowerShell only for an installed legacy service without a graph probe.
  const workers=await graphDevices(runtime,backends)
  let displays
  return Promise.all(workers.map(async graph=>{
    const {backend}=graph
    if(!Object.hasOwn(drivers,backend))return graph
    const host=serverPath(runtime,backend)
    const {library,adapter}=drivers[backend]
    const specialized=existsSync(host) && existsSync(join(system,library)) &&
      existsSync(join(dirname(host),'engines','ascend','ascend.dll'))
    if(!specialized||graph.names.length)return {...graph,specialized,installed:graph.installed||specialized}
    displays??=capture('powershell.exe',[
      '-NoProfile','-NonInteractive','-Command','Get-CimInstance Win32_VideoController | ForEach-Object Name',
    ]).then(value=>value.split(/\r?\n/).filter(Boolean)).catch(()=>[])
    const list=await displays
    const names=list.length?list.filter(name=>adapter.test(name)):[backend.toUpperCase()]
    return {...graph,backend,names,specialized,installed:true}
  }))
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
