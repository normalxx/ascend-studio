import { createHash } from 'node:crypto'
import { open, realpath } from 'node:fs/promises'
import { basename } from 'node:path'
import { fullModel, readPack } from './qwen4-pack.mjs'
import { platform } from '../platform/index.mjs'

// FP16 K+V bytes for the graph worker. Only trust complete, bounded scalar
// geometry. Recurrent layers need separate fixed scratch, not one KV row per token.
export function kvFootprint(get,arch) {
  const val=key=>get(arch+'.'+key)
  const blocks=val('block_count'), heads=val('attention.head_count_kv')
  const key=val('attention.key_length'),value=val('attention.value_length')
  const valid=n=>Number.isSafeInteger(n)&&n>0&&n<=4096
  if(![blocks,key,value].every(valid))return
  // Some sliding-window models use different geometry on alternating blocks.
  // Count a full window per layer as an upper bound even if a worker can trim it.
  if(Array.isArray(heads)){
    const pattern=val('attention.sliding_window_pattern')
    const sk=val('attention.key_length_swa'),sv=val('attention.value_length_swa')
    if(heads.length!==blocks || !heads.every(valid) ||
       !Array.isArray(pattern) || pattern.length!==blocks ||
       !pattern.every(x=>x===0||x===1) || !valid(sk) || !valid(sv))return
    let sum=0
    for(let i=0;i<blocks;i++)sum+=heads[i]*(pattern[i]?sk+sv:key+value)*2
    if(sum>=1024 && sum<=4*2**20)return sum
    return
  }
  if(!valid(heads))return
  const interval=val('full_attention_interval')
  const hybrid=['qwen35','qwen35moe','qwen4exp','qwen3next'].includes(arch)
  const trunk=blocks-(hybrid&&val('nextn_predict_layers')===1?1:0)
  if(trunk<1)return
  const rows=hybrid&&Number.isInteger(interval)&&interval>=1&&interval<=trunk?Math.ceil(trunk/interval):trunk
  // Qwen4 has a separate K-only indexer. The pinned loader stores the
  // raw and pooled key rows side by side in FP16 for each attention block.
  const index=arch==='qwen4exp'?val('attention.indexer.key_length'):0
  if(arch==='qwen4exp'&&!valid(index))return
  const bytes=rows*(heads*(key+value)+2*index)*2
  if(bytes>=1024 && bytes<=4*2**20)return bytes
}

// Qwen3.5 hybrid recurrence stores convolution history and a state matrix
// per recurrent block. Use FP32 storage as a conservative per-step bound.
export function rollbackFootprint(get,arch) {
  if(!['qwen35','qwen35moe','qwen4exp'].includes(arch))return
  const val=key=>get(arch+'.'+key)
  const [total,interval,conv,inner,groups,state]=['block_count','full_attention_interval',
    'ssm.conv_kernel','ssm.inner_size','ssm.group_count','ssm.state_size'].map(val)
  const head=val('nextn_predict_layers')??0
  if(![0,1].includes(head) || !Number.isSafeInteger(total))return
  const blocks=total-head
  if(![blocks,interval,conv,inner,groups,state].every(n=>Number.isSafeInteger(n) && n>0) ||
     blocks>1024 || interval<2 || interval>blocks || blocks%interval || conv>64 ||
     inner>65536 || groups>512 || state>4096)return
  const perLayer=(conv-1)*(inner+2*groups*state)+inner*state
  const bytes=(blocks-blocks/interval)*perLayer*4
  if(bytes>0 && bytes<=512*2**20)return bytes
}

// Compact recurrent replay uses one state matrix plus depth+1 columns of
// convolution history, key/value vectors, gates and betas. PLE convolutions
// on Qwen4 add another row per selected block. Only use the smaller bound
// when all the required metadata is available and consistent.
export function replayFootprint(get,arch) {
  if(!rollbackFootprint(get,arch))return
  const val=key=>get(arch+'.'+key)
  const total=val('block_count')-(val('nextn_predict_layers')??0)
  const count=total-total/val('full_attention_interval')
  const [inner,groups,state,rank]=['inner_size','group_count','state_size','time_step_rank'].map(k=>val('ssm.'+k))
  if(!Number.isSafeInteger(rank)||rank<1||rank>1024||rank*state!==inner)return
  let columns=count*(2*inner+3*groups*state+2*rank)
  if(arch==='qwen4exp') {
    const layers=val('ple.layers')
    const shape=['ple.ngram_size','hyper_connection.count','embedding_length'].map(val)
    if(!Array.isArray(layers) || !layers.length || layers.length>total ||
      !layers.every(n=>Number.isSafeInteger(n)&&n>=0&&n<total) ||
      !shape.every(n=>Number.isSafeInteger(n)&&n>=1&&n<=65536))return
    columns+=layers.length*shape.reduce((a,b)=>a*b,1)
  }
  const bytes=columns*4
  if(bytes>0 && bytes<=64*2**20)return bytes
}

// The adapter owns exact geometry checks and memory planning. Only read a
// bounded prefix of scalar and geometry fields. No model field is a CLI switch.
function readHeader(bytes) {
  if (bytes.length < 24 || bytes.toString('ascii', 0, 4) !== 'GGUF' ||
      ![2, 3].includes(bytes.readUInt32LE(4))) throw Error('GGUF 文件头无效。')
  const values = new Map()
  const count = Number(bytes.readBigUInt64LE(16))
  let pos = 24
  function take(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > bytes.length - pos) throw new RangeError()
    pos += n
    return pos - n
  }
  function string() {
    const size = Number(bytes.readBigUInt64LE(take(8)))
    return bytes.toString('utf8', take(size), pos)
  }
  try {
    for (let i = 0; i < Math.min(count, 512); i++) {
      const key = string()
      const type = bytes.readUInt32LE(take(4))
      if (type === 8) values.set(key, string())
      else if (type === 4) values.set(key, bytes.readUInt32LE(take(4)))
      else if (type === 9) {
        const element = bytes.readUInt32LE(take(4))
        const length = Number(bytes.readBigUInt64LE(take(8)))
        if (key==='tokenizer.ggml.tokens' && element===8)values.set(key,length)
        if (element === 9 || length > 4096) break
        if (length<=1024 && (key.endsWith('.attention.head_count_kv') || key.endsWith('.ple.layers')) && [4,5].includes(element)) {
          values.set(key,Array.from({length},()=>bytes.readUInt32LE(take(4))))
          continue
        }
        if (length<=1024 && key.endsWith('.attention.sliding_window_pattern') && element===7) {
          values.set(key,Array.from(bytes.subarray(take(length),pos)))
          continue
        }
        if (element === 8) {
          for (let j = 0; j < length; j++) string()
          continue
        }
        take(length * [1,1,2,2,4,4,4,1,0,0,8,8,8][element])
      } else take([1,1,2,2,4,4,4,1,0,0,8,8,8][type])
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
  }
  const arch = values.get('general.architecture')
  const blocks = values.get('qwen4exp.block_count')
  const family = arch !== 'qwen4exp' ? 'auto'
    : [40, 41].includes(blocks) && values.get('qwen4exp.embedding_length') === 2048
      && values.get('qwen4exp.expert_count') === 256 && values.get('tokenizer.ggml.pre') === 'qwen4' ? 'qwen4'
      : blocks === 48 ? 'flash-next' : 'auto'
  const tensors = Number(bytes.readBigUInt64LE(8))
  const draft = ['qwen4exp','qwen4exp-mtp'].includes(arch) && tensors > 0 && tensors < 128 &&
    values.get('qwen4exp.nextn_predict_layers') === 1 && values.get('qwen4exp.embedding_length') === 2048 &&
    values.get('qwen4exp.expert_count') === 256
  const projector=arch==='clip'||values.get('general.type')==='mmproj'
  const projection=values.get('clip.projector_type')==='qwen3vl_merger' ?
    values.get('clip.vision.projection_dim') : undefined
  return { family, draft, projector, projection, embedding:values.get(arch+'.embedding_length'), architecture:arch, nextn:values.get(arch+'.nextn_predict_layers'), kvBytes:kvFootprint(k=>values.get(k),arch),
    rollbackBytes:rollbackFootprint(k=>values.get(k),arch), replayBytes:replayFootprint(k=>values.get(k),arch),
    vocabulary:values.get('tokenizer.ggml.tokens'), fileType:values.get('general.file_type'),
    expertsUsed:values.get(arch+'.expert_used_count'), blocks:values.get(arch+'.block_count'),
    experts:values.get(arch+'.expert_count'), limit: values.get(arch + '.context_length') }
}

const splitName = /-(\d{5})-of-(\d{5})(\.gguf)$/i
export function modelGroup(path) {
  const parts = path.match(splitName)
  if (parts && (+parts[1]<1 || +parts[1]>+parts[2] || +parts[2]>1024))
    throw Error('GGUF 分片编号无效。')
  const first = parts ? path.slice(0, -parts[0].length) + '-00001' + parts[0].slice(6) : path
  const key = platform.modelPathKey(first)
  return {first, key, shards:parts ? Number(parts[2]) : 1,
    label:basename(first).replace(splitName,'').replace(/\.gguf$/i,'')}
}

export async function inspectModels(paths) {
  const groups = new Map(), skipped = []
  for (const path of paths) {
    if (!fullModel.test(path) && !/\.gguf$/i.test(path) || /^(?:mmproj|mtp)[-_.]/i.test(basename(path))) continue
    try {
      const {first,key} = modelGroup(await realpath(path))
      if (!groups.has(key)) groups.set(key, first)
    } catch (e) { skipped.push('无法读取所选 GGUF 文件。') }
  }
  const found = []
  for (const first of groups.values()) {
    try {
      const profile = await readModelProfile(first)
      if (profile.projector) skipped.push('请将视觉权重附加到主模型。')
      else if (profile.draft) skipped.push('请使用导入 MTP。')
      else found.push(profile)
    }
    catch (e) { skipped.push(e.message) }
  }
  if (!found.length) throw Error(skipped[0] || '未找到可加载的 GGUF 主模型。')
  return {found, skipped}
}

// Fold older per-file registrations without losing references to existing chats.
export async function reconcileModels(data) {
  const groups = new Map(), ids = new Map()
  for (const item of data.models) {
    let group
    try { group = modelGroup(await realpath(item.path).catch(()=>item.path)) }
    catch { item.size=null; groups.set(item.id,item); continue }
    const previous = groups.get(group.key)
    if (previous) {
      ids.set(item.id, previous.id)
      if (!previous.limits && item.limits) previous.limits=item.limits
      continue
    }
    groups.set(group.key, item)
    if (!fullModel.test(item.path) && group.shards===1 && !splitName.test(item.path) && item.family) continue
    if (!item.label || splitName.test(item.label)) item.label = group.label
    item.path = group.first
    item.shards = group.shards
    try {
      const profile = await readModelProfile(group.first)
      item.path = profile.path
      item.size = profile.size
      item.family = profile.family
      if (fullModel.test(item.path)) item.label = profile.label
    } catch { item.size=null }
  }
  data.models = [...groups.values()]
  for (const key of ['defaultLocalId','selectedModel','helperId'])
    if (ids.has(data[key])) data[key]=ids.get(data[key])
  for (const s of data.sessions) {
    if (ids.has(s.localId)) s.localId=ids.get(s.localId)
    for (const m of s.messages || [])
      if (ids.has(m.resumeLocalId)) m.resumeLocalId=ids.get(m.resumeLocalId)
  }
}

export async function readModelProfile(modelPath) {
  const group = modelGroup(modelPath)
  const path = await realpath(group.first).catch(() => {
    throw Error('无法打开模型分片 1/' + group.shards + '，请确认文件完整。')
  })
  if (fullModel.test(path)) return readPack(path)
  if (!/\.gguf$/i.test(path)) throw Error('请选择 GGUF 文件。')
  const parts = path.match(splitName)
  const count = modelGroup(path).shards
  const hash = createHash('sha256').update('ascend-v1')
  let info, totalBytes = 0
  for (let i = 1; i <= count; i++) {
    const shard = parts ? path.slice(0, -parts[0].length) + '-' + String(i).padStart(5, '0') + parts[0].slice(6) : path
    const file = await open(shard, 'r').catch(() => {
      throw Error('无法打开模型分片 ' + i + '/' + count + '，请确认文件完整。')
    })
    try {
      const { size, mtimeMs } = await file.stat()
      totalBytes += size
      const buffer = Buffer.alloc(i === 1 ? 131072 : 24)
      const { bytesRead } = await file.read(buffer)
      const header = readHeader(buffer.subarray(0, bytesRead))
      info ??= header
      hash.update(JSON.stringify([shard, size, mtimeMs]))
    } finally { await file.close() }
  }
  return {
    path, label: modelGroup(path).label, shards: count,
    size: totalBytes,
    architecture:info.architecture, nextn:info.nextn, kvBytes:info.kvBytes, rollbackBytes:info.rollbackBytes, replayBytes:info.replayBytes,
    blocks:info.blocks, experts:info.experts,
    ...(info.architecture==='qwen35moe'?{vocabulary:info.vocabulary,expertsUsed:info.expertsUsed,fileType:info.fileType}:{}),
    matched: info.family !== 'auto',
    family: info.family, draft: count === 1 && info.draft,
    ...(info.projector?{projector:true,projection:info.projection}:{}),
    ...(info.embedding?{embedding:info.embedding}:{}),
    context: Math.min(info.limit || 8192, 8192),
    limit: info.limit,
    identity: hash.digest('hex').slice(0, 20),
  }
}

export function matchesVision(profile,projector){
  return profile.architecture==='qwen35'&&!profile.draft&&!profile.experts&&
    Number.isSafeInteger(profile.embedding)&&profile.embedding>=256&&profile.embedding<=32768&&
    !!projector?.projector&&projector.architecture==='clip'&&projector.shards===1&&
    projector.projection===profile.embedding
}

export async function readVisionProfile(profile,file){
  if(typeof file!=='string'||!file||!/\.gguf$/i.test(file))throw Error('Invalid vision projector')
  const projector=await readModelProfile(file)
  if(!matchesVision(profile,projector))throw Error('Select a matching Qwen3.5 vision projector GGUF.')
  return {path:projector.path,size:projector.size,identity:projector.identity}
}
