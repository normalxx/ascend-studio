import { freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { mkdir, stat, statfs } from 'node:fs/promises'
import { platform } from '../platform/index.mjs'
import { inventory } from './download.mjs'

const GiB = 1024 ** 3
export const sources = {
  huggingface: 'https://huggingface.co',
  mirror: 'https://hf-mirror.com',
}

const repository = 'unsloth/Qwen4-35B-A3B-GGUF'
const revision = '3260a77d6f04ad2a5b227b1915b6a1d148140fad'
export const catalog = [
  {
    id: 'qwen4-35b-a3b-ud-q4_k_m',
    name: 'Qwen4-35B-A3B', quant: 'UD-Q4_K_M', ram: 30, vram: 7.5,
    parts: [
      { name: 'Qwen4-35B-A3B-UD-Q4_K_M-00001-of-00002.gguf', size: 23664328800,
        sha256: 'd37d19099ff3c2eebc58c0bea9e0919fb4a1a4697d61e6081660762489b5f433' },
      { name: 'Qwen4-35B-A3B-UD-Q4_K_M-00002-of-00002.gguf', size: 11520258240,
        sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    id: 'qwen4-35b-a3b-q8_0',
    name: 'Qwen4-35B-A3B', quant: 'Q8_0', ram: 60, vram: 7.5,
    parts: [
      { name: 'Qwen4-35B-A3B-Q8_0-00001-of-00002.gguf', size: 38232743776,
        sha256: '6c05843b3969dfe5cddd363859390cbd3c945442feee71928c03a15ac539ba04' },
      { name: 'Qwen4-35B-A3B-Q8_0-00002-of-00002.gguf', size: 21760487616,
        sha256: '537fac733dd303202d4d13e517fd27eb0726b4e6452a45ae6540fa5db067ba0e' },
    ],
  },
  {
    id: 'qwen4-35b-a3b-mtp-q8_0', draft: true,
    name: 'Qwen4-35B-A3B · MTP', quant: 'Q8_0', ram: 30, vram: 7.5,
    parts: [
      {name:'mtp-Qwen4-35B-A3B-Q8_0.gguf', size:2006805984,
        sha256:'09ee7bbed8eb6e8108c4d5eadbfb34f24e899a74ebae65a6675e7b0d660d7cf6'},
    ],
  },
]

export function resolveDownload(id, source) {
  const model = catalog.find(m => m.id === id)
  if (!model || !Object.hasOwn(sources, source)) throw Error('Unknown model or source')
  const base = [sources[source], repository, 'resolve', revision, model.draft ? 'MTP' : model.quant].join('/')
  return { ...model, parts: model.parts.map(p => ({ ...p, url: base + '/' + p.name })) }
}

// Conservative guidance for the default 8K context. Static capacity is not a
// promise of speed, so report current pressure and unknown adapters separately.
export function suitability(model, hw) {
  if (!hw.cuda && !hw.vulkan) return 'runtime'
  if (hw.ram < model.ram * GiB) return 'memory'
  if (!hw.cuda || !hw.gpu) return 'unknown'
  if (hw.gpu.total < model.vram * GiB) return 'memory'
  if (hw.available < model.ram * .60 * GiB || hw.gpu.free < 6 * GiB) return 'busy'
  return 'recommended'
}

export async function describeCatalog(directory, devices, cacheRoot = directory) {
  await mkdir(directory, {recursive: true})
  const ready = name => devices.some(d => d.backend === name && d.names.length)
  const [disk, cache, target, root, gpu] = await Promise.all([
    statfs(directory), statfs(cacheRoot), stat(directory), stat(cacheRoot),
    ready('cuda') ? platform.cudaMemory() : null,
  ])
  const hw = {ram: totalmem(), available: freemem(), cuda: ready('cuda'),
    vulkan: ready('vulkan'), gpu, disk: disk.bavail * disk.bsize,
    cache: cache.bavail * cache.bsize}
  const models = await Promise.all(catalog.map(async model => {
    const {id, name, quant, parts} = model
    const status = await inventory(join(directory,id), parts)
    // Cache estimates include room to convert the draft before publication.
    const extra = model.draft ? 2 : 17
    const shared = target.dev === root.dev
    const room = hw.cache >= extra * GiB + (shared ? status.required : 0)
    return {id, name, quant, draft: !!model.draft, count: parts.length, room,
      fit: model.draft && !hw.cuda ? 'runtime' : suitability(model, hw),
      ...status, enough: status.required <= hw.disk}
  }))
  return {hw, models}
}
