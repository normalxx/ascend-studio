// The pinned graph rounds a unified context up to 256 tokens. Budget the
// complete allocation, including the last partially used block.
const allocatedTokens=context=>Math.ceil(context/256)*256

// One tested text graph. Check geometry, not filenames or marketing names.
// The worker checks Q4_K_M from the full metadata again after loading.
export function hipRoutes(profile,adapter,context,env=process.env) {
  const mode=env.ASCEND_HIP_PROFILE ?? 'auto'
  if(mode==='generic')return ['']
  if(!['auto','gfx1151'].includes(mode))throw Error('Unknown HIP profile')
  const free=Math.min(adapter.free,adapter.total)
  const reserve=Math.max(2*2**30,Math.floor(free/10))+allocatedTokens(context)*20480+128*2**20
  const compatible=adapter.hipProfile==='gfx1151' && adapter.name==='ROCm0' &&
    profile.architecture==='qwen35moe' && !profile.vision && !profile.draft && !profile.nextn &&
    profile.shards===1 && profile.blocks===40 && profile.embedding===2048 &&
    profile.experts===256 && profile.expertsUsed===8 && profile.vocabulary===248320 &&
    profile.kvBytes===20480 && (profile.fileType==null || profile.fileType===15) &&
    Number.isSafeInteger(profile.size) && profile.size>0 &&
    Number.isSafeInteger(context) && context>=2048 && context<=Math.min(profile.limit||131072,262144) &&
    Number.isSafeInteger(free) && profile.size<=free-reserve &&
    [undefined,'auto','0','off'].includes(env.ASCEND_GRAPH_LOOKAHEAD)
  if(mode==='gfx1151'){
    if(!compatible)throw Error('Requested HIP profile unavailable for this device, model or memory budget')
    return ['gfx1151']
  }
  return compatible?['gfx1151','']:['']
}

export function verifyHipProfile(ready,profile,context,env) {
  if(!profile){
    if(ready.hip_profile!=null || ready.device?.hip_profile!=null)throw Error('Unexpected HIP profile')
    return
  }
  const greedy=!env.ASCEND_GRAPH_SAMPLING || env.ASCEND_GRAPH_SAMPLING==='backend'
  const reduction=greedy && env.ASCEND_HIP_REDUCE!=='off'
  if(profile!=='gfx1151' || ready.backend!=='hip' || ready.hip_profile!==profile ||
     ready.device?.hip_profile!==profile || ready.device?.wave_size!==32 || ready.device?.name!=='ROCm0' ||
     ready.architecture!=='qwen35moe' || ready.offloaded!==41 || ready.vision!==false ||
     ready.allocated_ctx!==allocatedTokens(context) ||
     ready.batch!==Math.min(context,4096) || ready.ubatch!==1024 || ready.prefix!==true ||
     ready.mtpDepth!==0 || ready.lookahead!==0 || ready.gpu_greedy!==greedy ||
     ready.hip_reduction!==reduction)throw Error('HIP profile did not initialize on the selected GPU')
  return {hipProfile:profile,allocatedContext:ready.allocated_ctx,batch:ready.batch,ubatch:ready.ubatch,gpuGreedy:greedy,hipReduction:reduction}
}
