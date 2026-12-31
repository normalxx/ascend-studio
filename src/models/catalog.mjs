import { freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { mkdir, stat, statfs } from 'node:fs/promises'
import {packBudget,ggufContext} from './vram.mjs'
import {expertSpace} from './qwen4-device.mjs'
import {graphRoom} from '../platform/graph.mjs'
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
  {
    id: 'qwen4-35b-a3b-nvfp4', packed:true,
    name:'Qwen4-35B-A3B', quant:'NVFP4 · DFlash2', ram:30, vram:7.5,
    parts:[{name:'Qwen4-35B-A3B-NVFP4.ascend', size:34384266513,
      sha256:'09bc931b1a7b8e2544fcc2b9d8c567f72e778fd4b4cbad0d7c21f7a74e3d07c0'}],
  },
  {
    id:'qwen35-9b-q4km', name:'Qwen3.5-9B', quant:'Q4_K_M', graph:true, ram:12, vram:7,
    repository:'unsloth/Qwen3.5-9B-GGUF', revision:'3885219b6810b007914f3a7950a8d1b469d598a5',
    parts:[{name:'Qwen3.5-9B-Q4_K_M.gguf',size:5680522464,
      sha256:'03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8'}],
  },
  {
    id:'qwen35-4b-q4km', name:'Qwen3.5-4B', quant:'Q4_K_M', graph:true, ram:8, vram:4,
    repository:'unsloth/Qwen3.5-4B-GGUF', revision:'e87f176479d0855a907a41277aca2f8ee7a09523',
    parts:[{name:'Qwen3.5-4B-Q4_K_M.gguf',size:2740937888,
      sha256:'00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4'}],
  },
]

// Packed and draft formats require the Windows CUDA runtime.
// Keep auxiliary weights out of the list of executable models. A shared
// pinned repository and revision ensure each projector matches its base.
export const projectors=[
  [4,2560,672423616,'cd88edcf8d031894960bb0c9c5b9b7e1fea6ebee02b9f7ce925a00d12891f864'],
  [9,4096,918166080,'f70dc3509053962b0d0d3ee8a7eacebf5d60aa560cad78254ae8698516ae029f'],
].map(([size,vision,bytes,sha256])=>{
  const {name,repository,revision}=catalog.find(m=>m.id==='qwen35-'+size+'b-q4km')
  return {id:'qwen35-'+size+'b-vision',name,repository,revision,graph:true,vision,quant:'mmproj F16',
    parts:[{name:'mmproj-F16.gguf',size:bytes,sha256}]}
})

export function downloadable(model, cuda = platform.backends.includes('cuda')) {
  return cuda || (!model.draft && !model.packed)
}

export function resolveDownload(id, source) {
  const model = [...catalog,...projectors].find(m => m.id === id)
  if (!model || !Object.hasOwn(sources, source)) throw Error('Unknown model or source')
  if (model.packed) {
    const url = sources[source]+'/jesdga/Qwen4-35B-A3B-Basalt/resolve/'+
      'e986e975935d96b01f491dd9f9bf4ca9dce112d5/Qwen4-35B-A3B-NVFP4.basalt'
    return {...model,parts:[{...model.parts[0],url}]}
  }
  const base = model.repository
    ? [sources[source],model.repository,'resolve',model.revision].join('/')
    : [sources[source], repository, 'resolve', revision, model.draft ? 'MTP' : model.quant].join('/')
  return { ...model, parts: model.parts.map(p => ({ ...p, url: base + '/' + p.name })) }
}

// Conservative guidance for GGUF at 8K and NVFP4 at its reference context. Static capacity is not a
// promise of speed, so report current pressure and unknown adapters separately.
export function suitability(model, hw) {
  if (model.draft && Number.isFinite(hw.gpu?.capability) &&
      (hw.gpu.capability<12 || hw.gpu.capability>=13)) return 'device'
  if (model.packed) {
    if (!hw.packed) return 'missingPack'
    if (!Number.isFinite(hw.gpu?.capability)) return 'unknown'
    if (hw.gpu.capability < 12 || hw.gpu.capability >= 13) return 'device'
  }
  if (!model.packed && !hw.cuda && !hw.vulkan && !hw.metal && !hw.graph && !hw.cpu) return 'runtime'
  if(!model.draft && !model.packed && hw.cpu && !hw.graph && !hw.cuda && !hw.vulkan && !hw.metal){
    const bytes=model.parts.reduce((n,p)=>n+p.size,0)+2*GiB
    return hw.ram<bytes?'memory':hw.available<bytes?'busy':'partial'
  }
  if (!model.draft && !model.packed && (hw.metal || hw.shared)) {
    // Firmware can reserve a device heap larger than all OS-visible RAM.
    // Use just the one device budget in that case, never their sum.
    const weights=model.parts.reduce((n,p)=>n+p.size,0)
    if (!hw.metal && hw.shared && hw.graphGpu?.total>hw.ram) {
      const {total,free}=hw.graphGpu
      if(!Number.isSafeInteger(free)||free<0||free>total)return 'unknown'
      if(graphRoom(total,8192)<weights)return 'memory'
      return hw.available>=2*GiB && graphRoom(free,8192)>=weights ? 'recommended' : 'busy'
    }
    const bytes = weights + 4*GiB
    if (hw.ram < bytes) return 'memory'
    return hw.available >= bytes ? 'recommended' : 'busy'
  }
  if (hw.ram < model.ram * GiB) return 'memory'
  if (!hw.gpu || !Number.isFinite(hw.gpu.total) || !Number.isFinite(hw.gpu.free) ||
      hw.gpu.total<=0 || hw.gpu.free<0 || hw.gpu.free>hw.gpu.total) return 'unknown'
  if (model.graph && (hw.vulkan || hw.graph) && hw.graphGpu && !hw.graphGpu.integrated) {
    const weights=model.parts.reduce((n,p)=>n+p.size,0)
    const {free,total}=hw.graphGpu
    if (!Number.isFinite(free) || !Number.isFinite(total) || total<=0 || free<0 || free>total) return 'unknown'
    const room=graphRoom(free,8192)
    if (total<3.5*GiB) return 'memory'
    if (hw.available < model.ram*.60*GiB || room<GiB) return 'busy'
    return room>=weights?'recommended':'partial'
  }
  if (!model.graph && hw.cuda && !model.draft) {
    // Reserve space for a useful expert cache, not just the smallest
    // context the runtime can allocate. A busy device can be retried.
    const requested=model.packed?66661:8192
    function fits(gpu) {
      try {
        const limit=model.packed?packBudget(gpu,requested).context:ggufContext(gpu,requested)
        return limit===requested && gpu.free>=6*GiB
      } catch {return false}
    }
    if(!fits({...hw.gpu,free:hw.gpu.total}))return 'memory'
    return fits(hw.gpu) && hw.available>=model.ram*.60*GiB?'recommended':'busy'
  }
  if (hw.gpu.total < model.vram * GiB) return 'memory'
  if (hw.available < model.ram * .60 * GiB || hw.gpu.free < Math.min(6,model.vram) * GiB) return 'busy'
  return 'recommended'
}

// Prefer models that fit now. A partial GPU offload is a fallback only.
export function suggestedModel(rows) {
  const good=rows.filter(m=>!m.draft && !m.vision && m.enough && m.room && !m.conflict)
  const fits=good.filter(m=>m.fit==='recommended')
  return fits.find(m=>m.packed) ?? fits[0] ??
    good.filter(m=>m.fit==='partial').sort((a,b)=>a.size-b.size)[0]
}

export async function describeCatalog(directory, devices, cacheRoot = directory, packed = false) {
  await mkdir(directory, {recursive: true})
  const ready = name => devices.some(d => d.backend === name && d.names.length)
  const [disk, cache, target, root, cudaGpu] = await Promise.all([
    statfs(directory), statfs(cacheRoot), stat(directory), stat(cacheRoot),
    ready('cuda') || packed ? platform.cudaMemory?.() : null,
  ])
  const adapter=devices.filter(d=>!['cpu','openvino'].includes(d.backend))
    .flatMap(d=>d.adapters??[])
    .sort((a,b)=>Number(!!a.integrated)-Number(!!b.integrated) || b.free-a.free)[0]
  const hw = {packed,cpu:ready('cpu'),graph:!!adapter, metal:ready('metal'), shared:!cudaGpu && !!adapter?.integrated, ram: totalmem(), available: freemem(), cuda: ready('cuda'),
    vulkan: ready('vulkan'), gpu:cudaGpu ?? adapter ?? null, disk: disk.bavail * disk.bsize,
    cache: cache.bavail * cache.bsize}
  const assets=[...catalog,...projectors].filter(m=>downloadable(m))
  const models = await Promise.all(assets.map(async model => {
    const {id, name, quant, parts} = model
    const status = await inventory(join(directory,id), parts)
    // Cache estimates include room to convert the draft before publication.
    const extra = model.packed || model.graph || !hw.cuda || !(cudaGpu?.capability>=12 && cudaGpu.capability<13)
      ? 0 : model.draft ? 2*GiB : expertSpace
    const shared = target.dev === root.dev
    const reserved=extra+(shared ? status.required : 0)
    const direct = extra===expertSpace && hw.cache<reserved
    const room = direct || hw.cache>=reserved
    return {id, name, quant, vision:model.vision, graph:!!model.graph, packed:!!model.packed, draft: !!model.draft, count: parts.length, room, direct,
      fit: model.vision ? 'vision' : model.draft && !hw.cuda ? 'runtime' : suitability(model, {...hw,graphGpu:adapter}),
      ...status, enough: status.required <= hw.disk}
  }))
  return {hw, models, suggested:suggestedModel(models)?.id}
}
