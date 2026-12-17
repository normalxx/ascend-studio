import { createWriteStream } from 'node:fs'
import { mkdir, realpath } from 'node:fs/promises'
import { delimiter, dirname, join } from 'node:path'
import { loopbackPort, ownedProcess } from '../core/process.mjs'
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
  }

  resolveCoreHost(backend) {
    return platform.serverPath(this.runtime, backend)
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
    return platform.devices(this.runtime)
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
