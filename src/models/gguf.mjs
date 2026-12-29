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
  if(![blocks,heads,key,value].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4096))return
  const interval=val('full_attention_interval')
  const hybrid=['qwen35','qwen35moe','qwen4exp','qwen3next'].includes(arch)
  const rows=hybrid&&Number.isInteger(interval)&&interval>=1&&interval<=blocks?Math.ceil(blocks/interval):blocks
  const bytes=rows*heads*(key+value)*2
  if(bytes>=1024 && bytes<=4*2**20)return bytes
}

// Qwen3.5 hybrid recurrence stores convolution history and a state matrix
// per recurrent block. Use FP32 storage as a conservative per-step bound.
export function rollbackFootprint(get,arch) {
  if(arch!=='qwen35')return
  const val=key=>get(arch+'.'+key)
  const [blocks,interval,conv,inner,groups,state]=['block_count','full_attention_interval',
    'ssm.conv_kernel','ssm.inner_size','ssm.group_count','ssm.state_size'].map(val)
  if(![blocks,interval,conv,inner,groups,state].every(n=>Number.isSafeInteger(n) && n>0) ||
     blocks>1024 || interval<2 || interval>blocks || blocks%interval || conv>64 ||
     inner>65536 || groups>512 || state>4096)return
  const perLayer=(conv-1)*(inner+2*groups*state)+inner*state
  const bytes=(blocks-blocks/interval)*perLayer*4
  if(bytes>0 && bytes<=512*2**20)return bytes
}

// The adapter owns exact geometry checks and memory planning. Only read a
// bounded scalar prefix here. Never interpret a model field as a CLI switch.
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
        if (element === 9 || length > 4096) break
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
  return { family, draft, architecture:arch, kvBytes:kvFootprint(k=>values.get(k),arch),
    rollbackBytes:rollbackFootprint(k=>values.get(k),arch), blocks:values.get(arch+'.block_count'),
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
      if (profile.draft) skipped.push('请使用导入 MTP。')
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
    architecture:info.architecture, kvBytes:info.kvBytes, rollbackBytes:info.rollbackBytes, blocks:info.blocks, experts:info.experts,
    matched: info.family !== 'auto',
    family: info.family, draft: count === 1 && info.draft,
    context: Math.min(info.limit || 8192, 8192),
    limit: info.limit,
    identity: hash.digest('hex').slice(0, 20),
  }
}
