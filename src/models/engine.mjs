import { createWriteStream, existsSync } from 'node:fs'
import {totalmem} from 'node:os'
import { mkdir, realpath } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { loopbackPort, ownedProcess } from '../core/process.mjs'
import { prepareMtp } from './mtp.mjs'
import {packBudget,ggufContext} from './vram.mjs'
import {qwen4Device,cacheAvailable} from './qwen4-device.mjs'
import { packFamily } from './qwen4-pack.mjs'
import {preferMeasured} from './device-comparison.mjs'
import {autoDevices,retryableStart} from './auto-devices.mjs'
import {GraphWorker} from './graph-worker.mjs'
import {hipRoutes} from './hip-profile.mjs'
import {graphPath,graphContext,graphOptions} from '../platform/graph.mjs'
import { Qwen4Worker } from './qwen4-worker.mjs'
import { startLocalApi } from './qwen4-http.mjs'
import { platform } from '../platform/index.mjs'
import { modelGroup, readModelProfile, readVisionProfile } from './gguf.mjs'

export function verifyCore(properties, backend, family) {
  if (properties.engine !== 'ascend' || properties.model_alias !== 'ascend-local' ||
      properties.capabilities?.text_generation !== true ||
      (backend === 'vulkan' && (properties.execution_path !== 'ascend-ggml' || properties.expert_route !== '03')) ||
      (backend === 'cuda' && (properties.execution_path === 'ascend-ggml' ||
        (family === 'qwen4' && properties.execution_path !== 'ascend-native-qwen4'))))
    throw Error('Ascend Core 未返回预期的推理路径，已停止加载。')
}

// A pinned graph device must never silently move to a different GPU.
// Only the specialized CUDA service understands a separate MTP head.
export function executionRoutes(device,adapter,profile,model,mode) {
  const {backend,specialized}=device
  const graph=!!adapter
  const native=['cuda','vulkan'].includes(backend) && (specialized??!graph) &&
    !(backend==='cuda' && mode==='portable')
  if(profile.vision)return graph && !model.mtp && backend!=='openvino' ? ['graph'] : []
  if(model.mtp)return native && backend==='cuda' && !model.device ? ['native'] : []
  if(model.device)return graph ? ['graph'] : []
  if(!graph)return native ? ['native'] : []
  if(!native)return ['graph']
  // Keep streamed experts on the specialized path when the model cannot
  // reside in host RAM. Dense GGUFs use the generic graph directly.
  const preferGraph=!profile.experts || (backend==='vulkan' && profile.family==='qwen4' &&
    profile.size <= totalmem()+(adapter.integrated ? 0 : adapter.free ?? 0))
  return preferGraph ? ['graph','native'] : ['native','graph']
}

export class AscendCore {
  constructor(runtime, state, report, snapshots) {
    this.snapshots = snapshots
    this.runtime = resolve(runtime)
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
    const shared = platform.qwen4Host && file === platform.qwen4Host(this.runtime) && join(dirname(file),'..','runtime')
    env[key] = [join(dirname(file), 'runtime'), dirname(file), shared, env[key]]
      .filter(Boolean)
      .join(delimiter)
    return { cwd: dirname(file), env }
  }

  async cudaInfo() {
    return platform.cudaMemory?.()
  }

  async devices() {
    return platform.devices(this.runtime)
  }

  // Reserve before the first filesystem read or GPU probe. A switch owns
  // the same lease through shutdown, installation and any rollback.
  async #loading(operation) {
    if(this.starting || this.closing)throw Error('模型正在加载或卸载，请稍后重试。')
    const done=Promise.withResolvers()
    this.starting=done.promise
    try { return await operation() }
    finally {
      this.starting=null
      done.resolve()
    }
  }

  switchModel(model,backend,context,priorModel) {
    return this.#loading(()=>this.#switch(model,backend,context,priorModel))
  }

  async #switch(model, backend, context, priorModel) {
    const epoch = this.generation
    const profile = await readModelProfile(model.path)
    if (epoch !== this.generation) throw Error("Startup cancelled")
    const previous = this.active
    const previousDraft = this.activeDraft
    await this.stopWorkers()
    if (epoch !== this.generation) throw Error("Startup cancelled")
    try {
      return await this.#start(model, backend, context, profile)
    } catch (error) {
      if (previous && priorModel && epoch === this.generation) {
        try {
          await this.#start({...priorModel,device:previous.device,mtp:previousDraft,projectorPath:previous.profile?.vision?.path,projectorIdentity:previous.profile?.vision?.identity}, previous.backend, previous.context)
        } catch (restore) {
          throw Error(error.message + '\n恢复原模型失败，' + restore.message)
        }
        throw Error(error.message + '\n已恢复原模型。')
      }
      throw error
    }
  }

  start(model,selected='auto',customContext=null,profile=null) {
    return this.#loading(()=>this.#start(model,selected,customContext,profile))
  }

  async #start(model, selected, customContext, profile=null) {
    const epoch = this.generation
    if (this.port!==undefined && (!Number.isInteger(this.port) || this.port<0 || this.port>65535))
      throw Error('Invalid port')
    if (this.process || this.packed || this.conversion) throw Error('请先停止当前模型。')
    // Do not mistake the health response of a pre-existing listener for
    // ours, or convert a draft for a port which is already occupied.
    if(this.port)await loopbackPort(this.port)
    profile ??= await readModelProfile(model.path)
    if (epoch !== this.generation) throw Error("Startup cancelled")
    if (profile.draft||profile.projector) throw Error('请选择主模型。')
    if (model.projectorPath!=null) {
      const vision=await readVisionProfile(profile,model.projectorPath)
      if(model.projectorIdentity&&vision.identity!==model.projectorIdentity)throw Error('请重新选择视觉权重。')
      if (epoch!==this.generation) throw Error('Startup cancelled')
      // Keep the auxiliary file path private to this process during
      // renderer snapshots and broadcast events. Rollback still needs it.
      profile=Object.defineProperty({...profile},'vision',{value:vision})
    }
    const context = customContext ?? profile.context
    const ceiling=selected==='hip'?262144:131072
    if (!Number.isSafeInteger(context) || context < 2048 || context > Math.min(profile.limit || 131072, ceiling))
      throw Error('上下文长度超出模型支持的范围。')
    if (profile.family === packFamily) {
      if (!platform.qwen4Host || !['auto','cuda'].includes(selected)) throw Error('DFlash2 需要 CUDA 后端。')
      try {
        const packed=await this.startPacked(profile,context)
        packed.selection={mode:selected==='auto'?'auto':'manual',requestedContext:context,fallback:false}
        return packed
      } catch(error) {
        if(epoch!==this.generation || selected!=='auto' || model.device ||
           !model.ggufFallback || !retryableStart(error))throw error
        await this.stopWorkers()
        const alternate=await readModelProfile(model.ggufFallback.path)
        if(epoch!==this.generation)throw Error('Startup cancelled')
        if(alternate.family!=='qwen4'||alternate.draft||alternate.projector)throw error
        this.report({type:'diagnostic',message:'DFlash2 unavailable. Retrying the registered Qwen4 GGUF.'})
        const active=await this.#start(model.ggufFallback,'auto',Math.min(context,alternate.limit||context),alternate)
        active.selection={...active.selection,requestedContext:context,fromPack:true,fallback:true}
        return active
      }
    }
    if(selected==='auto' && model.device)throw Error('Select a backend with the device.')
    if(selected==='openvino'&&!model.device)throw Error('Select an explicit OpenVINO device.')
    const qwen=profile.family==='qwen4'
    const gpu=qwen && platform.windowsIntegrations ? await this.cudaInfo():null
    const mode=qwen && platform.windowsIntegrations ? qwen4Device(gpu):null
    const automatic=selected==='auto' && !model.device
    const wantedDraft=!!model.mtp
    // Ada runs the original routed quantization. An NVFP4 draft is not portable.
    if (qwen && mode && mode!=='nvfp4') {
      model={...model,mtp:undefined,directGGUF:true}
    }
    let candidates = (await this.devices()).filter(d =>
      !(d.backend==='cuda' && mode==='portable' && !d.adapters?.length) &&
      d.names.length && (automatic || !model.mtp || d.backend === 'cuda') &&
      (selected === 'auto' || d.backend === selected) &&
      (d.backend!=='openvino' || selected==='openvino'))
    if (!candidates.length)
      throw Error('所选推理后端不可用，请检查运行时与 GPU。')
    if(automatic){
      candidates=autoDevices(candidates,profile,context,mode)
      if(!model.mtp && model.calibration)
        candidates=await preferMeasured(candidates,model.calibration,this.runtime,profile,context)
    }
    const failed=[]
    const ready=active=>{
      if(active && active===this.active){
        const withoutDraft=wantedDraft&&!active.mtp
        active.selection={mode:automatic?'auto':'manual',requestedContext:context,
          fallback:!!(failed.length || active.tuning?.hipFallback || withoutDraft),withoutDraft}
      }
      return active
    }
    // MTP accelerates the selected main GGUF. In automatic mode a missing
    // converter, incompatible draft or failed worker must not strand it.
    if(automatic && model.mtp){
      const cuda=candidates.find(d=>d.backend==='cuda')
      if(cuda && executionRoutes(cuda,cuda.adapters?.[0],profile,model,mode).includes('native')){
        if(epoch!==this.generation)throw Error('Startup cancelled')
        try{
          return ready(await this.startCoreBackend('cuda',model,profile,ggufContext(gpu,context),undefined,true))
        }catch(error){
          await this.stopWorkers()
          if(epoch!==this.generation || !retryableStart(error))throw error
          failed.push('CUDA MTP · '+error.message)
        }
      }
      this.report({type:'diagnostic',message:'MTP unavailable. Retrying the selected GGUF without a draft.'})
      model={...model,mtp:undefined}
    }
    for (const device of candidates) {
      const {backend,adapters} = device
      const adapter = model.device
        ? adapters?.find(d=>d.name===model.device) : adapters?.[0]
      if (model.device && !adapter) {
        failed.push('GPU 已变更，请重新选择。')
        continue
      }
      if (epoch !== this.generation) throw Error('Startup cancelled')
      const routes = executionRoutes(device,adapter,profile,model,mode)
      if(!routes.length)failed.push(backend.toUpperCase()+' · 缺少兼容的推理运行时。')
      // Try all probed adapters before falling back to a different runtime.
      // A specialized service owns its device selection and runs only once.
      const attempts=routes.flatMap(route=>route==='graph'&&!model.device
        ? adapters.map(target=>({route,target})) : [{route,target:adapter}])
      for (const {route,target} of attempts) {
        if (epoch !== this.generation) throw Error('Startup cancelled')
        try {
          if (route==='graph') return ready(await this.startGraph(backend,target,profile,context,automatic))
          const effective=qwen && backend==='cuda'?ggufContext(gpu,context):context
          return ready(await this.startCoreBackend(backend,model,profile,effective,backend==='vulkan'?adapter:undefined,automatic))
        } catch (error) {
          await this.stopWorkers()
          if(!retryableStart(error) || epoch!==this.generation)throw error
          const tag=route==='graph'?route+'/'+target.name:route
          failed.push(backend.toUpperCase() + ' (' + tag + ') ' + error.message)
          this.report({type:'diagnostic',message:failed.at(-1)})
        }
      }
    }
    throw Error(failed.join('\n'))
  }

  async startGraph(backend, adapter, profile, requested, automatic=false) {
    const context=graphContext(profile,adapter,requested,backend)
    const epoch = this.generation
    const variants=backend==='hip'?hipRoutes(profile,adapter,context):['']
    const logDir = join(this.state,'logs')
    await mkdir(logDir,{recursive:true})
    for(const variant of variants){
      if (epoch !== this.generation) throw Error('Startup cancelled')
      const host=graphPath(this.runtime,backend,variant)
      const logFile=join(logDir,['graph',backend,variant,Date.now()].filter(Boolean).join('-')+'.log')
      const worker=new GraphWorker(host,graphOptions(host,backend,adapter),logFile,this.snapshots)
      try {
        return await this.startWorker({worker,backend,profile,context,logFile,epoch,
          executionPath:'ascend-graph-'+backend,setup:async()=>{
            const info=await worker.start(profile,context,backend,adapter,variant)
            // A driver can enumerate a device whose kernels cannot run.
            // Exercise the loaded graph before making its endpoint visible.
            // The optimized HIP worker performs its own native warm-up.
            if(automatic && platform.windowsIntegrations && platform.backends.includes(backend) &&
               !variant && backend!=='cpu'){
              const prompt=worker.prompt({messages:[{role:'user',content:'1'}]})
              await worker.generate({prompt,max:2,temperature:0,allowLookup:false},
                {signal:AbortSignal.timeout(90000)})
              info.preflight=true
            }
            if(variant!==variants[0])info.hipFallback=true
            return info
          }})
      } catch(error) {
        // startWorker has awaited close(). Do not retry after cancellation,
        // a port conflict, or when explicitly measuring a particular build.
        if(epoch!==this.generation || !retryableStart(error) || variant===variants.at(-1))throw error
        this.report({type:'diagnostic',message:'HIP '+variant+' unavailable. Retrying standard HIP on '+adapter.name+'.'})
      }
    }
  }

  async startPacked(profile, requested) {
    const epoch = this.generation
    const host = platform.qwen4Host(this.runtime)
    if (!existsSync(host)) throw Error('未安装 Qwen4 DFlash2 运行时。')
    const gpu = await this.cudaInfo()
    if (qwen4Device(gpu)!=='nvfp4')
      throw Error('此设备请在模型空间下载或选择一个 Qwen4-35B GGUF 主模型。')
    const logDir = join(this.state,'logs')
    await mkdir(logDir,{recursive:true})
    const logFile = join(logDir,'qwen4-'+Date.now()+'.log')
    if (epoch !== this.generation) throw Error("Startup cancelled")
    const {context}=packBudget(gpu,requested)
    const worker = new Qwen4Worker(host,this.options(host),logFile)
    return this.startWorker({worker,backend:'cuda',profile,context,logFile,epoch,
      executionPath:packFamily,setup:()=>worker.start(profile.path,requested,gpu,()=>this.cudaInfo())})
  }

  async startWorker({worker,backend,profile,context,logFile,epoch,executionPath,setup}) {
    this.packed = worker
    this.report({type:'engine:loading',backend,model:profile.label})
    let api
    try {
      const tuning = await setup()
      if (epoch !== this.generation) throw Error('Startup cancelled')
      api = await startLocalApi(worker,this.port)
      const job = worker.job
      if (epoch !== this.generation || job.child.exitCode != null || job.child.signalCode != null)
        throw Error('Startup cancelled')
      const pid = job.child.pid
      job.finished.then(()=>{
        api.close()
        if (this.packed !== worker) return
        this.active = this.packed = null
        this.report({type:'engine:stopped',pid})
      })
      this.activeDraft = undefined
      this.active = {endpoint:api.endpoint, pid, backend, device:tuning.device,
        identity:profile.identity, model:profile.label, context, profile, logFile,
        kvRoot:join(this.state,'ssd-kv',profile.identity),
        executionPath, mtp:!!tuning.mtpDepth, kvCapability:false, tuning}
      if (tuning.prefix) Object.defineProperty(this.active,'grantMemory',{value:api.grantMemory})
      if (worker.disk) Object.defineProperty(this.active,'enableSnapshots',{value:worker.disk.grant})
      this.report({type:'engine:ready',...this.active})
      return this.active
    } catch (error) {
      api?.close()
      await worker.close()
      if (this.packed === worker) this.packed = null
      throw error
    }
  }

  prepareDraft(options) {
    return prepareMtp(options)
  }

  async startCoreBackend(backend, model, profile, context, adapter, automatic=false) {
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
    if (automatic && backend==='cuda' && profile.family==='qwen4' && !model.directGGUF &&
        !(await cacheAvailable(this.state))) {
      if(model.mtp)throw Error('Not enough disk space for a new expert cache and draft.')
      model={...model,directGGUF:true}
    }
    if(epoch!==this.generation)throw Error('Startup cancelled')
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
    const port = await loopbackPort(this.port)
    if (epoch !== this.generation) throw Error('Startup cancelled')
    const logFile = join(logDir, `ascend-${backend}-${Date.now()}.log`)
    const log = createWriteStream(logFile)
    log.on('error', (error) =>
      this.report({ type: 'diagnostic', message: error.message }),
    )
    const args = [
      '--inf-engine',
      'ascend',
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
      // The separate CUDA service exposes its disk API only for compatible models.
      ...(backend === 'cuda' && profile.family === 'flash-next' ? ['--kv-root', kvRoot] : []),
      ...(draft ? ['--spec-type','draft-mtp','--spec-draft-model',draft,'--spec-draft-n-max','3'] : []),
      '--reasoning',
      'off',
      ...(backend === 'vulkan' ? ['--expert-route', '03'] : []),
      ...(adapter ? ['--device',adapter.name] : []),
    ]
    const options = this.options(host)
    if (backend === 'cuda' && profile.family === 'qwen4') {
      options.env.ASCEND_VRAM_FREE='device'
      // The native writer keys the cache by the full shard set and expert layout.
      // Keep it separate from legacy caches and from conversation KV data.
      // In draft mode the native automatic policy skips main-weight conversion.
      if (model.directGGUF) {
        options.env.ASCEND_ROUTE04_LOAD_NVFP4='0'
        delete options.env.ASCEND_QWEN4_NVFP4_CACHE_DIR
      } else {
        if (draft) options.env.ASCEND_ROUTE04_LOAD_NVFP4 = '1'
        options.env.ASCEND_QWEN4_NVFP4_CACHE_DIR = join(this.state, 'cache', 'qwen4-nvfp4')
      }
    }
    const finishLogs=platform.trackNativeLogs?.(host,logDir)
    let job
    try {job=ownedProcess(host,args,options)}
    catch (error) {
      log.end()
      finishLogs?.()
      throw error
    }
    this.process = job
    job.child.stdout.pipe(log, { end: false })
    job.child.stderr.pipe(log, { end: false })
    let stopped
    job.finished.then((result) => {
      stopped = result
      log.end()
      finishLogs?.(job.child.pid)
      if (this.process === job) {
        this.process = null
        this.active = null
        this.report({ type: 'engine:stopped', pid: job.child.pid })
      }
    })
    this.report({ type: 'engine:loading', backend, model: model.label })
    const endpoint = `http://127.0.0.1:${port}`
    const attempts = profile.family === 'qwen4' ? 1200 : 360
    for (let i = 0; !stopped && epoch === this.generation && i < attempts; i++) {
      try {
        const health = await fetch(`${endpoint}/health`, {
          signal: AbortSignal.timeout(700),
        })
        if (health.ok && !stopped && epoch === this.generation) {
          const properties = await fetch(`${endpoint}/props`, {
            signal: AbortSignal.timeout(1000),
          })
            .then((r) => r.json())
            .catch(() => ({}))
          if (stopped || this.process !== job || epoch !== this.generation) break
          verifyCore(properties, backend, profile.family)
          if (draft && properties.mtp?.enabled !== true)
            throw Error('Ascend Core MTP initialization failed')
          this.activeDraft = model.mtp
          this.active = {
            endpoint,
            backend,
            pid: job.child.pid,
            device: adapter?.name, gpu:adapter?.description,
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
            directGGUF: !!model.directGGUF && backend==='cuda',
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
    if (epoch !== this.generation) throw Error('Startup cancelled')
    throw new Error(
      stopped?.error?.message ?? (stopped ? 'Ascend Core 加载失败，请检查模型格式和可用内存。' : '加载超时。'),
    )
  }

  close() {
    if(this.closing) return this.closing
    this.generation++
    const startup=this.starting
    this.closing=Promise.resolve().then(async()=>{
      try { await this.stopWorkers() }
      finally { await startup }
    }).finally(()=>{this.closing=null})
    return this.closing
  }

  stopWorkers() {
    if(!this.stopping) this.stopping=this.#stop().finally(()=>{this.stopping=null})
    return this.stopping
  }

  async #stop() {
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
