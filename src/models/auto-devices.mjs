import {graphContext,graphRoom,planLayers} from '../platform/graph.mjs'
import {hipRoutes} from './hip-profile.mjs'

// The numbers below order viable placements, not GPU products. Do not add
// two GPUs' memory, or count dedicated UMA reservations as free host RAM.
function placement(device,adapter,profile,context,mode) {
  const {backend}=device
  if(backend==='cpu')return 90
  const streaming=backend==='cuda' && device.specialized && profile.family==='qwen4' &&
    ['gguf','nvfp4'].includes(mode)
  if(!adapter)return streaming?0:60
  if(!profile.size||!Number.isSafeInteger(adapter.free)||adapter.total<=0)return 40
  if(adapter.free<=0)return 80
  try {
    const effective=graphContext(profile,adapter,context,backend)
    const layers=planLayers(profile,adapter,effective,backend)
    const resident=layers===-1 && graphRoom(Math.min(adapter.free,adapter.total),effective,profile.kvBytes)>=profile.size
    const shorter=effective<context ? 3 : 0
    if(backend==='hip' && hipRoutes(profile,adapter,effective,{})[0]==='gfx1151')return shorter
    // The specialized Qwen worker streams experts on demand and manages
    // the remaining memory dynamically. It need not fit the whole GGUF.
    if(streaming && adapter.name==='CUDA0')return shorter
    if(resident && !adapter.integrated)return shorter
    if(resident && backend==='hip')return 5+shorter
    if(!adapter.integrated && layers>0)return 10+shorter
    if(resident)return 20+shorter
    return 35+shorter
  } catch {
    // The allocation may still work on a native streaming service.
    return 75
  }
}

// Probes return native runtimes in platform preference order. Stable ties
// retain that order. The native service is never duplicated per adapter.
export function autoDevices(devices,profile,context,mode) {
  const order=new Map([['cuda',0],['hip',1],['sycl',2],['metal',3],['vulkan',4],['opencl',5],['cpu',6]])
  const ranked=devices.filter(d=>d.backend!=='openvino').map(device=>{
    const targets=(device.adapters??[]).map(adapter=>({
      adapter,priority:placement(device,adapter,profile,context,mode)
    })).sort((a,b)=>a.priority-b.priority || Number(!!a.adapter.integrated)-Number(!!b.adapter.integrated) ||
      (b.adapter.free??0)-(a.adapter.free??0))
    const candidate=targets.length ? {...device,adapters:targets.map(t=>t.adapter)} : device
    return {candidate,priority:targets[0]?.priority??placement(device,null,profile,context,mode)}
  })
  return ranked.sort((a,b)=>a.priority-b.priority ||
    (order.get(a.candidate.backend)??4)-(order.get(b.candidate.backend)??4)).map(r=>r.candidate)
}

// Never treat cancellation, a busy API port, or a rejected explicit
// selection as an opportunity to quietly load on a different device.
export function retryableStart(error) {
  return !['EADDRINUSE','ABORT_ERR','ERR_ABORTED'].includes(error?.code) &&
    error?.name!=='AbortError' && error?.message!=='Startup cancelled'
}
