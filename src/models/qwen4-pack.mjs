import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'

// The reference NVFP4 distribution is a v2 container, distinct from the
// per-model expert-only caches. Paths and executable flags never come from it.
export const packContext = 66661
export const fullModel = /\.(?:ascend|nvfp4|basalt)$/i
export const packFamily = 'qwen4-dflash2'

const digest = data => createHash('sha256').update(data).digest('hex')
function check(ok) {
  if (!ok) throw Error('请选择含 DFlash2 的完整 Qwen4 NVFP4 模型，专家缓存不能单独加载。')
}

async function readBytes(file, offset, length) {
  const bytes = Buffer.alloc(length)
  const {bytesRead} = await file.read(bytes,0,length,offset)
  check(bytesRead === length)
  return bytes
}

export function directory(bytes, size) {
  check(bytes.length >= 64 && bytes.toString('ascii',0,8) === 'BASALTMF' &&
    bytes.readUInt32LE(8) === 2 && bytes.readBigUInt64LE(16) === BigInt(size))
  const count = bytes.readUInt32LE(12)
  check(count > 0 && count <= 256 && 64 + count * 128 <= bytes.length)
  const sections = new Map()
  for (let i=0; i<count; i++) {
    const pos = 64 + i * 128
    const name = bytes.toString('utf8',pos,pos+64).split('\0')[0]
    const start = Number(bytes.readBigUInt64LE(pos+64))
    const length = Number(bytes.readBigUInt64LE(pos+72))
    check(name && !sections.has(name) && start >= 65536 && length > 0 &&
      Number.isSafeInteger(start+length) && start+length <= size)
    for (const s of sections.values()) check(start >= s.start+s.length || s.start >= start+length)
    sections.set(name,{start,length,sha:bytes.toString('hex',pos+80,pos+112)})
  }
  for (const name of ['meta','tokenizer/vocab.json','tokenizer/merges.txt','tokenizer/tokenizer.json',
    'dense','dense_i8','head_i8','gguf','experts','experts.layout','dflash2']) check(sections.has(name))
  return sections
}

export async function readPack(path, withVocab = false) {
  const file = await open(path,'r')
  try {
    const {size,mtimeMs} = await file.stat()
    const header = await readBytes(file,0,65536)
    const sections = directory(header,size)
    async function section(key, maxBytes) {
      const {start,length,sha} = sections.get(key)
      check(length <= maxBytes)
      const data = await readBytes(file,start,length)
      check(digest(data) === sha)
      return data
    }
    const meta = JSON.parse(await section('meta',32*2**20))
    const kv = meta.gguf_kv
    check(kv?.['general.architecture'] === 'qwen4exp' && kv['qwen4exp.block_count'] === 40 &&
      kv['qwen4exp.embedding_length'] === 2048 && kv['qwen4exp.expert_count'] === 256 &&
      meta.dflash2?.block === 8 && meta.dflash2?.layers === 5 &&
      sections.get('experts').length === 18119557120)
    if (withVocab) {
      const config = JSON.parse(await section('tokenizer/tokenizer.json',1024*1024))
      check(config.pre === 'qwen4' && config.vocab_size === 248320)
      const vocab = JSON.parse(await section('tokenizer/vocab.json',16*2**20))
      const words = new Array(config.vocab_size)
      for (const [token, id] of Object.entries(vocab)) {
        check(Number.isInteger(id) && id >= 0 && id < words.length && words[id] === undefined)
        words[id] = token
      }
      check(words[248045] === '<|im_start|>' && words[248046] === '<|im_end|>')
      return words
    }
    return {
      path, label:'Qwen4-35B-A3B · NVFP4 · DFlash2', size, shards:1, matched:true,
      family:packFamily, context:packContext, limit:packContext, draft:false,
      identity:digest(JSON.stringify([path, size, mtimeMs, digest(header)])).slice(0,20),
    }
  } finally { await file.close() }
}

// Reconstruct byte-level tokens before UTF-8 decoding. One code point can span
// several output tokens, including across stream chunks.
const byteMap = new Map()
let extra = 256
for (let b=0; b<=255; b++) {
  const direct = b>=33 && b<=126 || b>=161 && b<=172 || b>=174
  byteMap.set(String.fromCodePoint(direct ? b : extra++), b)
}
export function tokenDecoder(words) {
  const utf8 = new TextDecoder()
  return id => {
    if (id == null) return utf8.decode()
    if (id === 248044 || id === 248046) return ''
    const token = words[id]
    if (typeof token !== 'string') throw Error('Invalid output token')
    const bytes = []
    for (const ch of token) {
      if (byteMap.has(ch)) bytes.push(byteMap.get(ch))
      else bytes.push(...Buffer.from(ch))
    }
    return utf8.decode(Uint8Array.from(bytes),{stream:true})
  }
}
