// Byte budgets for a single worker. Device capability selects the kernels
// elsewhere. Never add free memory across devices or count host RAM twice.
const MiB=2**20
export function freeMiB(gpu) {
  if (!Number.isSafeInteger(gpu?.free) || gpu.free<0 ||
      !Number.isSafeInteger(gpu.total) || gpu.total<gpu.free || gpu.total<=0) return null
  return Math.floor(gpu.free/MiB)
}

// A requested context is an upper bound. Round only when it must shrink.
export function fitContext(requested,bytes,bytesPerToken) {
  if (!Number.isSafeInteger(requested) || requested<2048 || !Number.isFinite(bytes) ||
      !Number.isFinite(bytesPerToken) || bytesPerToken<=0) throw Error('Invalid context budget')
  const capacity=Math.floor(bytes/bytesPerToken)
  if (capacity<2048) throw Error('显存不足，无法将模型层放入 GPU。')
  return capacity>=requested?requested:Math.floor(capacity/1024)*1024
}

// Qwen4-35B complete pack. Observed INT8 K/V grows by ~12 KiB per token.
// Allow for fixed projections, head, scratch and a minimum prefill working
// set of experts. Native allocation after loading is authoritative.
export function packBudget(gpu,requested) {
  const free=freeMiB(gpu)
  if (free===null) return {context:requested,reserveMiB:null}
  const reserveMiB=Math.max(256,Math.ceil(free/448)*16)
  const room=free-3328-320-640-reserveMiB
  const context=fitContext(requested,room*MiB,12*1024)
  const kvMiB=Math.ceil(context*12/1024)
  // Segmented expert resizing and elastic KV are mutually exclusive in
  // the worker. Bind KV up front only when it uses little of this budget.
  const segmented=kvMiB<=room/8
  return {context,reserveMiB,kvMiB,segmented,freeMiB:free}
}

// GGUF uses the native service's own expert planner. Account for a larger
// K/V working set when the file has no verified compressed-KV metadata.
export function ggufContext(gpu,requested) {
  const free=freeMiB(gpu)
  return free===null ? requested : fitContext(requested,(free-3584)*MiB,32*1024)
}

export function parseResize(line) {
  if(!line.startsWith('VRAM ')) throw Error('Qwen4 live resizing unavailable')
  const get=key=>{
    const raw=line.split(' ').find(s=>s.startsWith(key+'='))?.split('=')[1]
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(+raw)) throw Error('Invalid VRAM counters')
    return +raw
  }
  const expertSlots=get('expert_slots'), fullSlots=get('expert_slots_full')
  if (!expertSlots || expertSlots>fullSlots) throw Error('Invalid expert placement')
  return {expertSlots,fullSlots,expertMiB:get('expert_cache_mib'),freeAfterMiB:get('vram_free_mib')}
}

// Native status is diagnostic only. Never use log text as a command.
export function observeMemory(info,line) {
  const row=/elastic KV: (?:\d+ -> )?(\d+) cells backed.*expert cache \d+ -> (\d+) slots/.exec(line)
  if(row && +row[1]<=info.context+1024 && +row[2]>0 && +row[2]<=10240) {
    info.kvCells=+row[1]
    info.peakKVCells=Math.max(info.peakKVCells||0,info.kvCells)
    info.expertSlots=+row[2]
    info.minimumSlots=Math.min(info.minimumSlots,info.expertSlots)
  }
}
