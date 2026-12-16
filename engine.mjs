import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, open, realpath } from 'node:fs/promises'
import { basename, delimiter, dirname, join } from 'node:path'
import { capture, loopbackPort, ownedProcess } from './process.mjs'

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
  return { family, limit: values.get(arch + '.context_length') }
}

const splitName = /-(\d{5})-of-(\d{5})(\.gguf)$/i
export function modelGroup(path) {
  const parts = path.match(splitName)
  if (parts && (+parts[1]<1 || +parts[1]>+parts[2] || +parts[2]>1024))
    throw Error('GGUF 分片编号无效。')
  const first = parts ? path.slice(0, -parts[0].length) + '-00001' + parts[0].slice(6) : path
  const key = process.platform === 'win32' ? first.replaceAll('/','\\').toLowerCase() : first
  return {first, key, shards:parts ? Number(parts[2]) : 1,
    label:basename(first).replace(splitName,'').replace(/\.gguf$/i,'')}
}

export async function inspectModels(paths) {
  const groups = new Map(), skipped = []
  for (const path of paths) {
    if (!/\.gguf$/i.test(path) || /^(?:mmproj|mtp)[-_.]/i.test(basename(path))) continue
    try {
      const {first,key} = modelGroup(await realpath(path))
      if (!groups.has(key)) groups.set(key, first)
    } catch (e) { skipped.push('无法读取所选 GGUF 文件。') }
  }
  const found = []
  for (const first of groups.values()) {
    try { found.push(await readModelProfile(first)) }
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
    if (group.shards===1 && !splitName.test(item.path)) continue
    if (!item.label || splitName.test(item.label)) item.label = group.label
    item.path = group.first
    item.shards = group.shards
    try {
      const profile = await readModelProfile(group.first)
      item.path = profile.path
      item.size = profile.size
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
    matched: info.family !== 'auto',
    family: info.family,
    context: Math.min(info.limit || 8192, 8192),
    limit: info.limit,
    identity: hash.digest('hex').slice(0, 20),
  }
}

export function verifyCore(properties, backend, family) {
  if (properties.engine !== 'infflow' || properties.model_alias !== 'ascend-local' ||
      properties.capabilities?.text_generation !== true ||
      (backend === 'vulkan' && (properties.execution_path !== 'infflow-ggml' || properties.expert_route !== '03')) ||
      (backend === 'cuda' && (properties.execution_path === 'infflow-ggml' ||
        (family === 'qwen4' && properties.execution_path !== 'infflow-native-qwen4'))))
    throw Error('Ascend Core 未返回预期的推理路径，已停止加载。')
}

export class AscendCore {
  constructor(runtime, state, report) {
    this.runtime = runtime
    this.state = state
    this.report = report
  }

  resolveCoreHost(backend) {
    return join(this.runtime, 'ascend', backend, 'ascend-server.exe')
  }

  options(file) {
    const env = { ...process.env }
    const key =
      Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
    env[key] = [join(dirname(file), 'runtime'), dirname(file), env[key]]
      .filter(Boolean)
      .join(delimiter)
    return { cwd: dirname(file), env }
  }

  async devices() {
    const system = join(process.env.SystemRoot ?? 'C:/Windows', 'System32')
    const displays = await capture('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | ForEach-Object Name',
    ]).then((value) => value.split(/\r?\n/).filter(Boolean)).catch(() => [])
    return ['cuda', 'vulkan'].map((backend) => {
      const host = this.resolveCoreHost(backend)
      const installed = existsSync(host) &&
        existsSync(join(dirname(host), 'engines', 'infflow', 'infflow.dll'))
      const cuda = backend === 'cuda'
      const driver = existsSync(join(system, cuda ? 'nvcuda.dll' : 'vulkan-1.dll'))
      const names = installed && driver ? displays.filter((s) =>
        (cuda ? /NVIDIA/i : /AMD|Radeon|Intel|NVIDIA|GeForce/i).test(s)) : []
      if (!names.length && !displays.length && installed && driver) names.push(backend.toUpperCase())
      return { backend, installed, names }
    })
  }

  async switchModel(model, backend, context, priorModel) {
    const profile = await readModelProfile(model.path)
    const previous = this.active
    await this.close()
    try {
      return await this.start(model, backend, context, profile)
    } catch (error) {
      if (previous && priorModel) {
        try {
          await this.start(priorModel, previous.backend, previous.context)
        } catch (restore) {
          throw Error(error.message + '\n恢复原模型失败，' + restore.message)
        }
        throw Error(error.message + '\n已恢复原模型。')
      }
      throw error
    }
  }

  async start(model, selected = 'auto', customContext = null, profile = null) {
    if (this.process) throw Error('请先停止当前模型。')
    profile ??= await readModelProfile(model.path)
    const context = customContext ?? profile.context
    if (!Number.isSafeInteger(context) || context < 2048 || context > Math.min(profile.limit || 131072, 131072))
      throw Error('上下文长度超出模型支持的范围。')
    const candidates = (await this.devices()).filter((d) =>
      d.names.length && (selected === 'auto' || d.backend === selected))
    if (!candidates.length) throw Error('所选 CUDA/Vulkan 运行时或 GPU 不可用。')
    const failed = []
    for (const { backend } of candidates) {
      try {
        return await this.startCoreBackend(backend, model, profile, context)
      } catch (error) {
        await this.close()
        failed.push(backend.toUpperCase() + ' ' + error.message)
        this.report({ type: 'diagnostic', message: failed.at(-1) })
      }
    }
    throw Error(failed.join('\n'))
  }

  async startCoreBackend(backend, model, profile, context) {
    const host = this.resolveCoreHost(backend)
    const path = profile.path ?? await realpath(modelGroup(model.path).first)
    const { identity } = profile
    const kvRoot = join(this.state, 'ssd-kv', identity)
    const logDir = join(this.state, 'logs')
    await Promise.all([
      mkdir(kvRoot, { recursive: true }),
      mkdir(logDir, { recursive: true }),
    ])
    const port = await loopbackPort()
    const logFile = join(logDir, `ascend-${backend}-${Date.now()}.log`)
    const log = createWriteStream(logFile)
    log.on('error', (error) =>
      this.report({ type: 'diagnostic', message: error.message }),
    )
    const args = [
      '--inf-engine',
      'infflow',
      '--model',
      path,
      '--alias',
      'ascend-local',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--ctx-size',
      String(context),
      // Qwen4 requires FP16 in-memory KV. Graph workers have no disk snapshot API.
      ...(backend === 'cuda' && profile.family === 'flash-next' ? ['--kv-root', kvRoot] : []),
      '--reasoning',
      'off',
      ...(backend === 'vulkan' ? ['--expert-route', '03'] : []),
    ]
    const job = ownedProcess(host, args, this.options(host))
    this.process = job
    job.child.stdout.pipe(log, { end: false })
    job.child.stderr.pipe(log, { end: false })
    let stopped
    job.finished.then((result) => {
      stopped = result
      log.end()
      if (this.process === job) {
        this.process = null
        this.active = null
        this.report({ type: 'engine:stopped', pid: job.child.pid })
      }
    })
    this.report({ type: 'engine:loading', backend, model: model.label })
    const endpoint = `http://127.0.0.1:${port}`
    for (let i = 0; !stopped && i < 360; i++) {
      try {
        const health = await fetch(`${endpoint}/health`, {
          signal: AbortSignal.timeout(700),
        })
        if (health.ok && !stopped) {
          const properties = await fetch(`${endpoint}/props`, {
            signal: AbortSignal.timeout(1000),
          })
            .then((r) => r.json())
            .catch(() => ({}))
          if (stopped || this.process !== job) break
          verifyCore(properties, backend, profile.family)
          this.active = {
            endpoint,
            backend,
            pid: job.child.pid,
            kvRoot,
            identity,
            // Ascend Core exposes the actual capacity per sequence, which may differ from the launch request.
            context: [
              properties.n_ctx_seq,
              properties.default_generation_settings?.n_ctx,
              context,
            ].find((n) => Number.isSafeInteger(n) && n > 0),
            model: model.label,
            logFile,
            profile,
            executionPath: properties.execution_path ?? 'native',
            route: properties.expert_route,
            kvCapability: properties.capabilities?.kv_store === true,
          }
          this.report({ type: 'engine:ready', ...this.active })
          return this.active
        }
      } catch (error) {
        if (error.message.startsWith('Ascend Core')) throw error
        /* The port becomes available only when model loading has progressed. */
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    await job.close()
    throw new Error(
      stopped?.error?.message ?? (stopped ? 'Ascend Core 加载失败，请检查模型格式和可用内存。' : '加载超时。'),
    )
  }

  async close() {
    if (this.process) await this.process.close()
  }
}
