import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { loopbackPort, ownedProcess } from '../core/process.mjs'
import { prepareMtp } from './mtp.mjs'
import { packFamily } from './qwen4-pack.mjs'
import { Qwen4Worker } from './qwen4-worker.mjs'
import { startLocalApi } from './qwen4-http.mjs'
import { platform } from '../platform/index.mjs'
import { modelGroup, readModelProfile } from './gguf.mjs'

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
    this.generation = 0
  }

  resolveCoreHost(backend) {
    return platform.serverPath(this.runtime, backend)
  }

  options(file) {
    const env = { ...process.env }
    const key =
      Object.keys(env).find((name) => name.toLowerCase() === 'path') ?? 'PATH'
    // Both CUDA workers use the same redistributable libraries when installed.
    const shared = file === platform.qwen4Host(this.runtime) && join(dirname(file),'..','runtime')
    env[key] = [join(dirname(file), 'runtime'), dirname(file), shared, env[key]]
      .filter(Boolean)
      .join(delimiter)
    return { cwd: dirname(file), env }
  }

  async devices() {
    return platform.devices(this.runtime)
  }

  async switchModel(model, backend, context, priorModel) {
    const epoch = this.generation
    const profile = await readModelProfile(model.path)
    if (epoch !== this.generation) throw Error("Startup cancelled")
    const previous = this.active
    const previousDraft = this.activeDraft
    await this.stopWorkers()
    if (epoch !== this.generation) throw Error("Startup cancelled")
    try {
      return await this.start(model, backend, context, profile)
    } catch (error) {
      if (previous && priorModel && epoch === this.generation) {
        try {
          await this.start({...priorModel,mtp:previousDraft}, previous.backend, previous.context)
        } catch (restore) {
          throw Error(error.message + '\n恢复原模型失败，' + restore.message)
        }
        throw Error(error.message + '\n已恢复原模型。')
      }
      throw error
    }
  }

  async start(model, selected = 'auto', customContext = null, profile = null) {
    const epoch = this.generation
    if (this.process || this.packed || this.conversion) throw Error('请先停止当前模型。')
    profile ??= await readModelProfile(model.path)
    if (epoch !== this.generation) throw Error("Startup cancelled")
    if (profile.draft) throw Error('请选择主模型。')
    const context = customContext ?? profile.context
    if (!Number.isSafeInteger(context) || context < 2048 || context > Math.min(profile.limit || 131072, 131072))
      throw Error('上下文长度超出模型支持的范围。')
    if (profile.family === packFamily) {
      if (!['auto','cuda'].includes(selected)) throw Error('DFlash2 需要 CUDA 后端。')
      return this.startPacked(profile,context)
    }
    const candidates = (await this.devices()).filter((d) =>
      d.names.length && (!model.mtp || d.backend === 'cuda') && (selected === 'auto' || d.backend === selected))
    if (!candidates.length) throw Error('所选 CUDA/Vulkan 运行时或 GPU 不可用。')
    const failed = []
    for (const { backend } of candidates) {
      if (epoch !== this.generation) throw Error('Startup cancelled')
      try {
        return await this.startCoreBackend(backend, model, profile, context)
      } catch (error) {
        await this.stopWorkers()
        if (epoch !== this.generation) throw error
        failed.push(backend.toUpperCase() + ' ' + error.message)
        this.report({ type: 'diagnostic', message: failed.at(-1) })
      }
    }
    throw Error(failed.join('\n'))
  }

  async startPacked(profile, context) {
    const epoch = this.generation
    const host = platform.qwen4Host(this.runtime)
    if (!existsSync(host)) throw Error('未安装 Qwen4 DFlash2 运行时。')
    const gpu = await platform.cudaMemory()
    if (gpu && (gpu.capability < 12 || gpu.capability >= 13))
      throw Error('此版本需要支持的 Blackwell 显卡。')
    const logDir = join(this.state,'logs')
    const kvRoot = join(this.state,'ssd-kv',profile.identity)
    await mkdir(logDir,{recursive:true})
    const logFile = join(logDir,'qwen4-'+Date.now()+'.log')
    if (epoch !== this.generation) throw Error("Startup cancelled")
    const worker = new Qwen4Worker(host,this.options(host),logFile)
    this.packed = worker
    this.report({type:'engine:loading',backend:'cuda',model:profile.label})
    try {
      const tuning = await worker.start(profile.path,context)
      const api = await startLocalApi(worker)
      const pid = worker.job.child.pid
      worker.job.finished.then(()=>{
        api.close()
        if (this.packed !== worker) return
        this.active = this.packed = null
        this.report({type:'engine:stopped',pid})
      })
      this.activeDraft = undefined
      this.active = {endpoint:api.endpoint, pid, backend:'cuda', kvRoot,
        identity:profile.identity, model:profile.label, context, profile, logFile,
        executionPath:packFamily, mtp:false, kvCapability:false, tuning}
      this.report({type:'engine:ready',...this.active})
      return this.active
    } catch (error) {
      await worker.close()
      if (this.packed === worker) this.packed = null
      throw error
    }
  }

  prepareDraft(options) {
    return prepareMtp(options)
  }

  async startCoreBackend(backend, model, profile, context) {
    const epoch = this.generation
    const host = this.resolveCoreHost(backend)
    const path = profile.path ?? await realpath(modelGroup(model.path).first)
    const { identity } = profile
    const kvRoot = join(this.state, 'ssd-kv', identity)
    const logDir = join(this.state, 'logs')
    await Promise.all([
      mkdir(kvRoot, { recursive: true }),
      mkdir(logDir, { recursive: true }),
    ])
    if (epoch !== this.generation) throw Error('Startup cancelled')
    let draft
    if (model.mtp) {
      if (backend !== 'cuda' || profile.family !== 'qwen4') throw Error('MTP requires Qwen4 CUDA')
      const controller = new AbortController()
      const {signal} = controller
      const done = this.prepareDraft({runtime:this.runtime, state:this.state, path:model.mtp, signal})
      this.conversion = {controller,done}
      try {
        this.report({type:'engine:loading', backend, model:'Qwen4 MTP · NVFP4'})
        draft = await done
        signal.throwIfAborted()
      } finally { this.conversion = null }
    }
    const port = await loopbackPort()
    if (epoch !== this.generation) throw Error('Startup cancelled')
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
      ...(draft ? ['--spec-type','draft-mtp','--spec-draft-model',draft,'--spec-draft-n-max','3'] : []),
      '--reasoning',
      'off',
      ...(backend === 'vulkan' ? ['--expert-route', '03'] : []),
    ]
    const options = this.options(host)
    if (backend === 'cuda' && profile.family === 'qwen4') {
      // The native writer keys the cache by the full shard set and expert layout.
      // Keep it separate from legacy caches and from conversation KV data.
      // In draft mode the native automatic policy skips main-weight conversion.
      if (draft) options.env.INFFLOW_ROUTE04_LOAD_NVFP4 = '1'
      options.env.INFFLOW_QWEN4_NVFP4_CACHE_DIR = join(this.state, 'cache', 'qwen4-nvfp4')
    }
    const job = ownedProcess(host, args, options)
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
    const attempts = profile.family === 'qwen4' ? 1200 : 360
    for (let i = 0; !stopped && i < attempts; i++) {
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
          if (draft && properties.mtp?.enabled !== true)
            throw Error('Ascend Core MTP initialization failed')
          this.activeDraft = model.mtp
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
            mtp: Boolean(properties.mtp?.enabled),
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
    this.generation++
    await this.stopWorkers()
  }

  async stopWorkers() {
    const conversion = this.conversion
    if (conversion) {
      conversion.controller.abort()
      // The startup caller handles failure. Shutdown waits for process exit
      // and the converter's finally block, including removal of partial files.
      await Promise.allSettled([conversion.done])
    }
    if (this.packed) await this.packed.close()
    if (this.process) await this.process.close()
  }
}
