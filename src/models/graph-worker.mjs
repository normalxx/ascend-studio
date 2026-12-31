import {freemem} from 'node:os'
import {verifyHipProfile} from './hip-profile.mjs'
import {InferenceQueue} from './inference-queue.mjs'
import {snapshotLimit} from './graph-cache.mjs'
import {createWriteStream} from 'node:fs'
import {StringDecoder} from 'node:string_decoder'
import {ownedProcess} from '../core/process.mjs'
import {planLayers,planLookahead,replayReserve,graphRoom} from '../platform/graph.mjs'
import {expertPlan,verifyExpertPlan,planEmbedded} from './moe-placement.mjs'
import {verifyImageTimings} from './image-input.mjs'
import {chatPrompt} from './qwen4-chat.mjs'

const errors = {
  context:'Context length exceeded',
  device:'GPU unavailable',
  offload:'No model layers on requested GPU',
  load:'Cannot load GGUF weights',
  allocate:'Cannot allocate model context',
  metadata:'Invalid GGUF metadata',
  template:'Unsupported GGUF chat template',
  image:'Invalid image or image encoding failed',
  projector:'Cannot load the selected vision projector',
  cancel:'Generation cancelled',
}

// Keep the text model's placement and replay reserve. If the remaining
// discrete memory is too small, run the image encoder on the CPU.
export function planProjector(profile,context,adapter,backend,layers,lookahead,available=freemem()){
  const vision=profile.vision
  if(!vision)return
  const required=vision.size+384*2**20
  const shared=adapter.integrated||backend==='cpu'||backend==='metal'
  const spare=graphRoom(adapter.free,context,profile.kvBytes)-profile.size-replayReserve(profile,lookahead)
  const measure=layers===-1&&!shared&&['cuda','vulkan'].includes(backend)
  const gpu=measure || (layers===-1&&spare>=required&&['cuda','vulkan','metal'].includes(backend))
  if(!gpu && ((shared&&spare<required) || available<required+512*2**20))
    throw Error('Not enough free memory for the vision projector')
  return {path:vision.path,gpu,measure,size:vision.size,allow_cpu:available>=required+512*2**20}
}

export function validateGraph(info, backend, adapter, context) {
  if (info?.type !== 'ready' || info.protocol !== 1 || info.backend !== backend ||
      info.device?.name !== adapter.name || info.device.description !== adapter.description ||
      !Number.isSafeInteger(info.offloaded) || (backend==='cpu' ? info.offloaded!==0 || adapter.name!=='CPU' : info.offloaded<1) || info.context !== context ||
      !/^[a-z0-9_-]+$/i.test(info.architecture ?? ''))
    throw Error(backend==='cpu'?'GGUF worker did not confirm CPU execution':'GGUF worker did not confirm GPU execution')
  return {backend, context, device:adapter.name, gpu:adapter.description,
    layers:info.offloaded, architecture:info.architecture, prefix:info.prefix === true}
}

// The worker emits JSONL except for explicitly sized checkpoint frames. Bytes
// may contain newlines, NUL or non-UTF-8 data and can span any pipe boundary.
export async function* graphFrames(source) {
  let partial=Buffer.alloc(0), header, bytes, pos=0
  for await (const chunk of source) {
    let i=0
    while (i<chunk.length) {
      if (header) {
        const n=Math.min(bytes.length-pos,chunk.length-i)
        chunk.copy(bytes,pos,i,i+n)
        i+=n
        pos+=n
        if (pos===bytes.length) {
          yield {...header,bytes}
          header=bytes=undefined
        }
        continue
      }
      const eol=chunk.indexOf(10,i)
      const slice=chunk.subarray(i,eol<0?chunk.length:eol)
      if (partial.length+slice.length>2**20) throw Error('GGUF frame overflow')
      const line=partial.length ? Buffer.concat([partial,slice]) : slice
      if (eol<0) {partial=line; break}
      partial=Buffer.alloc(0)
      i=eol+1
      const frame=JSON.parse(line.toString())
      if (frame.type!=='checkpoint') {yield frame;continue}
      if (!Number.isSafeInteger(frame.size) || frame.size<=0 || frame.size>snapshotLimit)
        throw Error('Invalid GGUF checkpoint size')
      header=frame
      bytes=Buffer.allocUnsafe(frame.size)
      pos=0
    }
  }
  if (header || partial.length) throw Error('Incomplete GGUF frame')
}

// Counters are evidence of work performed, not permission to execute a
// draft. A legacy worker may omit them but never report a partial triplet.
export function verifyDraftTimings(t,info,eligible) {
  const int=n=>Number.isSafeInteger(n)&&n>=0
  if(t.expert_row_ops!=null&&(!int(t.expert_row_ops)||t.expert_row_ops>0xffffffff||
      (t.expert_row_ops&&!(info.rowSpan>=0))))throw Error('Invalid expert dispatch counter')
  if(t.direct_replay_graph!=null&&(typeof t.direct_replay_graph!=='boolean'||
    (t.direct_replay_graph&&(info.backend!=='cuda'||info.architecture!=='qwen35'||!info.lookahead))))
    throw Error('Invalid recurrent graph')
  if(info.backend==='openvino'){
    const device=info.device.slice(2)
    const value=t.openvino_device
    if(!int(t.openvino_calls)||t.openvino_calls<1||t.openvino_calls>0xffffffff||typeof value!=='string'||
       !/^(?:CPU|NPU|GPU)(?:\.[0-9]{1,6})?$/.test(value)||
       value!==device&&!value.startsWith(device+'.'))
      throw Error('OpenVINO did not execute on the selected device')
  }else if(t.openvino_calls!==undefined||t.openvino_device!==undefined)
    throw Error('Unexpected OpenVINO execution report')
  const max=eligible?info.lookahead??0:0
  const width=t.lookup_max??0
  if(!int(width)||width>max)throw Error('Invalid lookup budget')
  if(t.lookup_peak!==undefined&&(!int(t.lookup_peak)||t.lookup_peak>width||t.lookup_peak===1||
    !int(t.lookup_offered)||t.lookup_peak>t.lookup_offered||
    !int(t.lookup_trials)||t.lookup_peak*t.lookup_trials<t.lookup_offered||
    t.lookup_trials*2>t.lookup_offered||
    (t.lookup_peak>8&&(t.lookup_trials<2||!(t.lookup_accepted>=6)))))
    throw Error('Invalid continuation span')
  const widths=t.mtp_widths
  if((info.adaptive || widths!==undefined) && (!Array.isArray(widths)||widths.length!==4||
    !widths.every((n,i)=>int(n)&&(!n||i<(info.mtpDepth??0)))||
    widths.reduce((sum,n)=>sum+n,0)!==t.mtp_rounds||
    widths.reduce((sum,n,i)=>sum+n*(i+1),0)!==t.mtp_offered))
    throw Error('Invalid draft histogram')
  let accepted=0
  for(const [prefix,depth,steps] of [['lookup',width,'trials'],['mtp',Math.min(width,info.mtpDepth??0),'rounds']]){
    const offered=t[prefix+'_offered'],used=t[prefix+'_accepted'],rounds=t[prefix+'_'+steps]
    if([offered,used,rounds].every(n=>n===undefined))continue
    if(![offered,used,rounds].every(int)||used>offered||rounds>t.predicted_n||
        offered>depth*rounds||(!depth&&(offered||rounds))||
        (prefix==='mtp'&&rounds>offered))throw Error('Invalid draft timings')
    accepted+=used
  }
  if(accepted>Math.max(0,t.predicted_n-1)||
      (t.mtp_failures!=null&&(!int(t.mtp_failures)||t.mtp_failures>1))||
      (t.mtp_device_rows!=null&&(typeof t.mtp_device_rows!=='boolean'||(t.mtp_device_rows&&!info.mtpDepth))))
    throw Error('Invalid draft results')
}

// Allow a quarter of free physical RAM over a 3 GiB reserve. The limit
// covers serialized inactive prefixes and the entry being restored together.
export function clientCacheMiB(free=freemem(),value=process.env.ASCEND_GRAPH_PREFIX_MIB) {
  if(!Number.isSafeInteger(free)||free<=3*2**30)return 0
  const cap=/^(?:0|[1-9]\d{0,2})$/.test(value)?Number(value):256
  return Math.min(256,cap,Math.floor((free/2**20-3072)/4))
}

export function verifyCheckpoint(t,info,keyed){
  const {checkpoint_device:device,device_cache_n:tokens,checkpoint_mib:mib}=t
  if(!info.deviceState && device===undefined && tokens===undefined && mib===undefined &&
     !info.rewind && t.anchor_n===undefined && t.anchor_position===undefined &&
     t.anchor_device===undefined && t.anchor_mib===undefined &&
     t.state_trimmed===undefined && t.reparked===undefined)return
  const {anchor_n:edge=0,anchor_position:position=0}=t
  if(typeof device!=='boolean'||!Number.isSafeInteger(tokens)||tokens<0||
    !Number.isSafeInteger(edge)||!Number.isSafeInteger(position)||position<0||edge<0||
    (position&&(!keyed||!info.rewind||position>=t.prompt_n||position%512))||
    ((info.rewind || t.anchor_mib!==undefined || t.anchor_device!==undefined) &&
      (typeof t.anchor_device!=='boolean' || !Number.isSafeInteger(t.anchor_mib) ||
       t.anchor_mib<0 || t.anchor_mib>128 || !!position!==!!t.anchor_mib ||
       (t.anchor_device&&(!info.deviceState||!position))))||
    (edge&&(edge!==position||edge!==t.cache_n||t.disk_n||t.memory_n))||
    !Number.isSafeInteger(mib)||mib<0||mib>256||
    (device&&(!info.deviceState||mib<1||mib>128))||
    (t.state_trimmed!==undefined && typeof t.state_trimmed!=='boolean')||
    (t.reparked!==undefined && typeof t.reparked!=='boolean')||
    (t.reparked&&(!info.deviceState||!keyed))|| (t.state_trimmed&&!info.deviceState)||
    (tokens&&(!info.deviceState||tokens!==t.memory_n))||
    (!keyed&&(mib||tokens||t.cache_n)))
    throw Error('Invalid checkpoint counters')
}

export class GraphWorker {
  constructor(file, options, logFile, snapshots) {
    this.snapshots = snapshots
    this.file = file
    this.options = options
    this.logFile = logFile
    this.queue = new InferenceQueue()
    this.serial = 0
  }

  async next() {
    const {done,value} = await this.lines.next()
    if (done) throw Error('GGUF worker stopped')
    return value
  }

  send(msg) {
    if (this.closing || !this.job?.child.stdin.writable) throw Error('GGUF worker unavailable')
    this.job.child.stdin.write(JSON.stringify(msg)+'\n')
  }

  launch() {
    return ownedProcess(this.file,[],{...this.options,stdio:['pipe','pipe','pipe']})
  }

  async start(profile, context, backend, adapter, variant='') {
    const layers = planLayers(profile,adapter,context,backend)
    const expert=expertPlan(profile,adapter,context,backend,layers)
    const lookahead = planLookahead(profile,adapter,context,backend,layers,process.env.ASCEND_GRAPH_LOOKAHEAD,expert)
    if (expert && lookahead) expert.budgetMiB-=Math.ceil(replayReserve(profile,lookahead)/2**20)
    const raw=process.env.ASCEND_GRAPH_POOL
    const pool=raw==='off'?-1:/^(?:0|[1-9]\d?|100)$/.test(raw)?Number(raw):
      backend==='cpu'||layers>0?50:-1
    const threads=/^[1-9]\d?$/.test(process.env.ASCEND_GRAPH_THREADS)?Number(process.env.ASCEND_GRAPH_THREADS):0
    const head=planEmbedded(profile,expert,backend,context,lookahead)
    const projector=planProjector(profile,context,adapter,backend,layers,lookahead)
    this.context = context
    this.executionPath = 'ascend-graph-'+backend
    if (this.closing) throw Error('Startup cancelled')
    const job = this.launch()
    this.job = job
    const log = createWriteStream(this.logFile)
    log.on('error',()=>{})
    job.child.stderr.pipe(log)
    job.child.stdin.on('error',()=>job.child.kill())
    this.lines = graphFrames(job.child.stdout)
    const timer = setTimeout(()=>job.child.kill(),600000)
    try {
      this.send({path:profile.path,context,backend,device:adapter.name,layers,lookahead,expert,head,pool,threads,projector})
      const ready = await this.next()
      if (ready.type === 'error') throw Error(errors[ready.error] ?? 'GGUF initialization failed')
      this.info = validateGraph(ready,backend,adapter,context)
      Object.assign(this.info,verifyHipProfile(ready,variant,context,this.options.env))
      if(projector){
        const free=ready.vision_free_mib,need=ready.vision_need_mib
        const gpu=projector.measure ? (need>0&&free>=need) : projector.gpu
        if(ready.vision!==true||ready.vision_gpu!==gpu||ready.architecture!=='qwen35'||
          ![free,need].every(x=>Number.isSafeInteger(x)&&x>=0)||
          (!projector.measure&&(free||need))||(projector.measure&&!gpu&&!projector.allow_cpu)||
          (need&&need<Math.ceil(projector.size/2**20)+384))
          throw Error('Worker cannot verify the requested vision projector')
        this.info.vision=true
        this.info.projectorDevice=gpu?adapter.name:'CPU'
        if(projector.measure)this.info.projectorBudget={freeMiB:free,requiredMiB:need}
      }else if(ready.vision)throw Error('Unexpected vision projector')
      if(ready.device_state){
        if(ready.device_state!==true||!['cuda','vulkan'].includes(backend)||projector||
            !this.info.prefix||this.info.architecture!=='qwen35'||layers>0)
          throw Error('Unexpected device checkpoint support')
        this.info.deviceState=true
      }
      if(ready.rewind){
        if(ready.rewind!==true||projector||!this.info.prefix||this.info.architecture!=='qwen35')
          throw Error('Unexpected prefix rewind support')
        this.info.rewind=true
      }
      this.agentBank=ready.agent_bank===true && this.info.prefix
      const actual=verifyExpertPlan(expert,ready.expert)
      if(actual)this.info.experts=actual
      if (ready.lookahead != null) {
        if (![0,lookahead].includes(ready.lookahead)) throw Error('Invalid worker rollback budget')
        this.info.lookahead=ready.lookahead
      }
      if(ready.rowSpan!=null){
        if(![-1,0,16,32,64,128,256,512,1024].includes(ready.rowSpan))throw Error('Invalid CPU row limit')
        this.info.rowSpan=ready.rowSpan
      }
      if(ready.threads!=null){
        if(!Number.isInteger(ready.threads)||ready.threads<1||ready.threads>32||![-1,pool].includes(ready.pool))
          throw Error('Invalid CPU thread budget')
        this.info.threads=ready.threads
        this.info.pool=ready.pool
      }
      if(ready.mtpDepth!=null && ready.mtpDepth!==0){
        if(!head || actual?.mode!=='resident' || ready.mtpDepth!==head.depth ||
            !(this.info.lookahead>=head.depth) || this.info.architecture!=='qwen4exp')
          throw Error('Invalid embedded head response')
        if((ready.adaptive??false)!==!!head.adaptive)
          throw Error('Invalid draft policy')
        this.info.mtpDepth=ready.mtpDepth
        this.info.adaptive=!!head.adaptive
      }
      if (ready.snapshot_v1===true && this.info.prefix && this.snapshots) {
        this.disk=this.snapshots.worker(this.file,profile,this.info)
        this.info.snapshots=true
      }
      return this.info
    } catch (error) {
      await this.close()
      throw error
    } finally { clearTimeout(timer) }
  }

  prompt(body) {
    return chatPrompt(body,!this.info.architecture.startsWith('qwen'),this.info.vision===true)
  }

  count(body, signal) {
    return this.request({type:'count'},this.prompt(body),{signal})
  }

  generate({prompt,max,temperature=0,top_p=0.95,top_k=20,seed,scope,allowLookup=true}, options) {
    if (!Number.isSafeInteger(max) || max < 1 || max > 131072 ||
        !Number.isFinite(temperature) || temperature < 0 || temperature > 2 ||
        !Number.isFinite(top_p) || top_p < 0 || top_p > 1 ||
        !Number.isSafeInteger(top_k) || top_k < 0 || top_k > 1000000 ||
        (seed != null && (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff)))
      throw Error('Invalid generation parameters')
    return this.request({type:'generate',max:Math.min(max,this.context-1),temperature,top_p,top_k,seed:seed ?? undefined,
      allow_lookup:allowLookup&&!prompt.tools?.length,
      scope:typeof scope==='string' && /^(?:agent-[a-f0-9]{28}|client-[a-f0-9]{32})$/.test(scope) ? scope : ''},prompt,options)
  }

  request(params,prompt,{signal,onText}={}) {
    return this.queue.run(signal,async()=>{
      signal?.throwIfAborted()
      const image=prompt.image
      if(image){
        if(!this.info.vision||prompt.tools?.length)throw Error('Invalid vision request')
        params={...params,allow_lookup:false,scope:''}
      }
      const cold=this.scope!==params.scope
      const internal=params.scope?.startsWith('agent-')
      const client=params.scope?.startsWith('client-') ? clientCacheMiB() : 0
      const disk=internal && this.disk ? await this.disk.begin(params.scope,cold) : undefined
      const agent=internal && this.agentBank && !disk ? clientCacheMiB() : 0
      signal?.throwIfAborted()
      const id = ++this.serial
      const decoder = new StringDecoder('utf8')
      let text = '', pieces = 0, timer, complete = false
      const idle = setTimeout(()=>this.job.child.kill(),180000)
      const cancel = () => {
        try { this.send({id,type:'stop'}) } catch {}
        timer = setTimeout(()=>this.job.child.kill(),15000)
      }
      signal?.addEventListener('abort',cancel,{once:true})
      try {
        const {text:input,plain,turns} = prompt
        this.send({...params,id,...(image?{image:{w:image.w,h:image.h,offset:image.offset,size:image.bytes.length}}:{}),
          ...(client?{client_mib:client}:{}),...(agent?{agent_mib:agent}:{}),...(turns ? {turns} : {text:input,plain}),
          ...(disk ? {restore_bytes:disk.bytes?.length ?? 0,checkpoint_min:disk.min,
            persisted:!cold && this.persisted} : {})})
        if (image)this.job.child.stdin.write(image.bytes)
        if (disk?.bytes) {
          this.job.child.stdin.write(disk.bytes)
          delete disk.bytes
        }
        for (;;) {
          const message = await this.next()
          idle.refresh()
          if (message.id !== id) throw Error('GGUF response mismatch')
          if (message.type === 'checkpoint') {
            if (!disk?.save || this.committing) throw Error('Unexpected GGUF checkpoint')
            this.committing = disk.save(message.bytes,signal)
            continue
          }
          if (message.type === 'error') {
            this.scope=undefined
            complete = true
            signal?.throwIfAborted()
            throw Error(errors[message.error] ?? 'GGUF generation failed')
          }
          if (params.type === 'count') {
            if (message.type !== 'count' || !Number.isInteger(message.tokens) || message.tokens < 1 ||
                message.tokens > this.context) throw Error('GGUF tokenizer failed')
            complete = true
            signal?.throwIfAborted()
            return message.tokens
          }
          if (message.type === 'token' && /^(?:[a-f0-9]{2})*$/.test(message.hex)) {
            const chunk = decoder.write(Buffer.from(message.hex,'hex'))
            if (++pieces > params.max) throw Error('GGUF output overflow')
            text += chunk
            if (chunk && !signal?.aborted) onText?.(chunk)
            continue
          }
          const {timings:t} = message
          if (message.type !== 'done' || !['length','stop'].includes(message.reason) ||
              t?.predicted_n !== pieces || !Number.isSafeInteger(t.prompt_n) ||
              !Number.isSafeInteger(t.cache_n) || t.cache_n < 0 || t.cache_n >= t.prompt_n ||
              t.prompt_n+pieces > this.context) throw Error('Incomplete GGUF output')
          verifyDraftTimings(t,this.info,params.allow_lookup && params.temperature===0)
          if(this.info.hipProfile && t.backend_sampled_n!==(this.info.gpuGreedy && params.temperature===0?pieces:0))
            throw Error('HIP sampler did not run as requested')
          verifyImageTimings(t,image)
          complete = true
          signal?.throwIfAborted()
          const end = decoder.end()
          if (end) onText?.(end)
          const hit=t.memory_n??0
          if(!Number.isSafeInteger(hit)||hit<0||(hit&&(!cold||(!client&&!agent)||hit!==t.cache_n||t.disk_n)))
            throw Error('Invalid GGUF memory cache count')
          verifyCheckpoint(t,this.info,!!params.scope)
          const restored=t.disk_n ?? 0
          if (!Number.isSafeInteger(restored) || restored<0 || restored>t.cache_n ||
              (restored && disk?.read!=='candidate')) throw Error('Invalid GGUF cache count')
          const result={text:text+end,finish_reason:message.reason,timings:t}
          this.scope=params.scope
          if (disk) {
            const status=restored ? 'hit' : disk.read==='candidate' ? 'mismatch' : disk.read
            const write=this.committing ? await this.committing : disk.write
            const matched=t.prompt_n-1===t.cache_n
            this.persisted=write==='committed' || (matched && (!!restored || (!cold && this.persisted)))
            result.kv_cache={
              ...(status==='warm'?{}:{read:{status,matched_tokens:restored,prompt_tokens:t.prompt_n}}),
              write:{status:write},
            }
          } else this.persisted=false
          signal?.throwIfAborted()
          return result
        }
      } finally {
        clearTimeout(timer)
        clearTimeout(idle)
        signal?.removeEventListener('abort',cancel)
        if (!complete) await this.close()
        if (this.committing) {await this.committing;this.committing=null}
      }
    })
  }

  async close() {
    this.closing = true
    this.queue.close()
    if (this.job) await this.job.close()
    await this.committing
  }
}
