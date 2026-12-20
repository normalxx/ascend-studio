import {packFamily} from './qwen4-pack.mjs'

// The Windows CUDA binaries contain Ada and desktop Blackwell kernels.
// Never infer FP4 support from a product name or the presence of a CUDA DLL.
export function qwen4Device(gpu) {
  const cc=gpu?.capability
  if (!Number.isFinite(cc)) return 'unknown'
  return cc>=12 && cc<13 ? 'nvfp4' : cc===8.9 ? 'gguf' : 'portable'
}

export function matchingGGUF(selected,backend,gpu,models) {
  if (selected.family!==packFamily || backend!=='auto' || qwen4Device(gpu)==='nvfp4') return selected
  const matches=models.filter(m=>m.family==='qwen4' && !m.draft && /\.gguf$/i.test(m.path))
  if(matches.length!==1)
    throw Error('此设备请在模型空间下载或选择一个 Qwen4-35B GGUF 主模型。')
  return matches[0]
}
