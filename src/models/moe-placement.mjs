const MiB=2**20
const integer=n=>Number.isSafeInteger(n)&&n>0

// The ordinary layer plan is always available as a fallback. Only request
// alternate placement on discrete adapters and partially offloaded GGUFs.
export function expertPlan(profile,adapter,context,backend,layers,env=process.env) {
  if(!['cuda','vulkan'].includes(backend)||adapter.integrated||!integer(layers)||
    !integer(adapter.free)||!integer(profile.size)||!integer(context)||!integer(profile.experts)||
    profile.experts<2||!integer(profile.blocks)||profile.blocks>512||profile.draft)return
  const shards=profile.shards??1
  if(!integer(shards)||shards>128)return
  const policy=env.ASCEND_GRAPH_EXPERTS??'auto'
  // Restrict auto placement to families exercised with the native reader.
  const known=['qwen35moe','qwen4exp','gemma4'].includes(profile.architecture)
  const mode=policy!=='auto'?policy:!known?'layers':'resident'
  if(!['resident','host','cache'].includes(mode) || (mode==='cache'&&backend!=='cuda'))return
  const bytes=integer(profile.kvBytes)?profile.kvBytes:128*1024
  // KV on all layers, graph work buffers, driver and desktop headroom.
  const reserve=Math.max(1024*MiB,adapter.free*0.16)+bytes*context
  // An optional ceiling keeps comparisons repeatable. Never increase the
  // hardware budget in response to a setting.
  const cap=Number(env.ASCEND_GRAPH_EXPERT_MIB)
  const budgetMiB=Math.min(Math.floor((adapter.free-reserve)/MiB),integer(cap)?cap:Infinity)
  if(!integer(budgetMiB)||budgetMiB<512)return
  const share=Number(env.ASCEND_GRAPH_CPU_SHARE??0)
  return {mode,budgetMiB,shards,share:mode==='cache'&&share>=0&&share<=1?share:0}
}

export function verifyExpertPlan(request,reply) {
  if(!reply || reply.mode==='layers')return
  const {mode,hostGroups,deviceGroups,cacheMiB,requestedCacheMiB,weightsMiB}=reply
  if(!request || mode!==request.mode || !integer(hostGroups) || !Number.isInteger(deviceGroups) ||
    deviceGroups<0 || hostGroups+deviceGroups>512 || !Number.isSafeInteger(weightsMiB) || weightsMiB<0 ||
    !Number.isSafeInteger(cacheMiB) || (mode==='cache'?cacheMiB<1:cacheMiB!==0) ||
    !Number.isSafeInteger(requestedCacheMiB) || requestedCacheMiB<0 ||
    (mode==='cache'?requestedCacheMiB<256:requestedCacheMiB!==0) ||
    (mode!=='resident'&&deviceGroups) ||
    weightsMiB+Math.max(requestedCacheMiB,cacheMiB)>request.budgetMiB+1)
    throw Error('Inconsistent expert placement')
  return {mode,hostGroups,deviceGroups,cacheMiB,requestedCacheMiB,weightsMiB}
}
