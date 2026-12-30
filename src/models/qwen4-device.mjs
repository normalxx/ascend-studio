import {packFamily} from './qwen4-pack.mjs'
import {statfs, readdir} from 'node:fs/promises'
import {join,basename} from 'node:path'

// The native service verifies the source identity before reusing a cache.
// On a fresh data volume with insufficient space, skip conversion entirely.
export const expertSpace=17*2**30
export async function cacheAvailable(state) {
  try {
    const volume=await statfs(state)
    if(volume.bavail*volume.bsize>=expertSpace)return true
    const entries=await readdir(join(state,'cache','qwen4-nvfp4'),{recursive:true})
    return entries.some(path=>basename(path)==='experts.ascend')
  } catch {return false}
}

// The Windows CUDA binaries contain Ada and desktop Blackwell kernels.
// Never infer FP4 support from a product name or the presence of a CUDA DLL.
export function qwen4Device(gpu) {
  const cc=gpu?.capability
  if (!Number.isFinite(cc)) return 'unknown'
  return cc>=12 && cc<13 ? 'nvfp4' : cc===8.9 ? 'gguf' : 'portable'
}

export function uniqueMain(models) {
  const matches=models.filter(m=>m.family==='qwen4' && !m.draft && /\.gguf$/i.test(m.path))
  return matches.length===1 ? matches[0] : undefined
}

export function matchingGGUF(selected,backend,gpu,models) {
  if (selected.family!==packFamily || backend!=='auto' || qwen4Device(gpu)==='nvfp4') return selected
  const match=uniqueMain(models)
  if(!match)
    throw Error('此设备请在模型空间下载或选择一个 Qwen4-35B GGUF 主模型。')
  return match
}
