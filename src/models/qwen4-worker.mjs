import {InferenceQueue} from './inference-queue.mjs'
import { createInterface } from 'node:readline'
import { createWriteStream } from 'node:fs'
import { ownedProcess } from '../core/process.mjs'
import { packContext, readPack, tokenDecoder } from './qwen4-pack.mjs'

import {freeMiB,packBudget,parseResize,observeMemory} from './vram.mjs'

export function qwen4Args(path, context, gpu) {
  if (!Number.isSafeInteger(context) || context < 2048 || context > packContext)
    throw Error('Invalid Qwen4 context')
  const {reserveMiB:reserve,context:planned,segmented}=packBudget(gpu,context)
  return ['--serve','--model',path,'--max-context',String(planned),'--kv','int8',
    '--prefill','auto','--expert-cache','auto','--stop-eos','--prompt-cache','0',
    '--conversation-cache-mib','0','--suffix-draft','0','--spec','8','--drafter','dflash2',
    ...(segmented?['--vram-elastic','--vram-segment-mib','128']:[]),
    // Long prompts periodically evict many slots for KV. Amortize the
    // routing update over two decode windows on the elastic-KV path.
    ...(reserve&&!segmented?['--adapt-every','2']:[]),
    ...(reserve?['--adapt-swaps','64','--vram-reserve-mib',String(reserve)]:[])]
}

export function requestLine({max, temperature=0, top_p=0.95, top_k=20, seed, ids, prompt}, context) {
  if (!Number.isSafeInteger(max) || max<1 || max>=context ||
      !Number.isFinite(temperature) || temperature<0 || temperature>2 ||
      !Number.isFinite(top_p) || top_p<0 || top_p>1 ||
      !Number.isSafeInteger(top_k) || top_k<0 || top_k>248320 ||
      (seed != null && (!Number.isSafeInteger(seed) || seed<0))) throw Error('Invalid sampling parameters')
  const options = (temperature ? ' temperature='+temperature : '') +
    ' top_p='+top_p+' top_k='+top_k+(seed == null ? '' : ' seed='+seed)
  if (ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length+max>context ||
        !ids.every(n=>Number.isInteger(n) && n>=0 && n<248320)) throw Error('Invalid input tokens')
    return 'GEN '+max+options+' '+ids.join(',')+'\n'
  }
  const {text, plain} = prompt
  const size = Buffer.byteLength(text)
  if (plain.some(([a,b]) => !Number.isSafeInteger(a) || !Number.isSafeInteger(b) ||
      a<0 || b<=a || b>size)) throw Error('Invalid prompt spans')
  const spans = plain.length ? ' plain='+plain.map(([a,b])=>a+':'+b).join(',') : ''
  return 'GENT '+max+options+' clip=1 '+size+spans+'\n'+text
}

export function parseDone(line, count) {
  const [,n,p,pm,dm,reason,accepted,offered,reused] = line.split(/\s+/)
  if (!['stop','length','eos','cancel'].includes(reason) ||
      ![n,p,accepted,offered,reused].every(v=>Number.isSafeInteger(+v) && +v>=0) ||
      +n!==count || +accepted>+offered || +reused>+p || !Number.isFinite(+pm) || !Number.isFinite(+dm) ||
      +pm<0 || +dm<0) throw Error('Invalid generation counters')
  return {finish_reason:reason==='eos' ? 'stop' : reason, timings:{
    prompt_n:+p, prompt_ms:+pm, prompt_per_second:+pm>0 ? 1000*(+p-reused)/pm : 0,
    predicted_n:+n, predicted_ms:+dm, predicted_per_second:+dm>0 ? 1000*n/dm : 0,
    cache_n:+reused, draft_accepted:+accepted, draft_offered:+offered,
  }}
}

export class Qwen4Worker {
  constructor(file, options, logFile) {
    this.file = file
    this.options = options
    this.logFile = logFile
    this.queue = new InferenceQueue()
  }

  async start(path, requested, gpu, sample) {
    const budget=packBudget(gpu,requested)
    const {context}=budget
    this.sample=sample
    const args = qwen4Args(path,context,gpu)
    this.words = await readPack(path,true)
    if (this.closing) throw Error('Startup cancelled')
    const job = ownedProcess(this.file,args,{...this.options,stdio:['pipe','pipe','pipe']})
    this.job = job
    const log = createWriteStream(this.logFile,{flags:'a'})
    log.on('error',()=>{})
    job.child.stderr.pipe(log)
    const metrics=createInterface({input:job.child.stderr,crlfDelay:Infinity})
    metrics.on('line',line=>{if (this.info) observeMemory(this.info,line)})
    job.child.stdin.on('error',()=>job.child.kill())
    const lines = createInterface({input:job.child.stdout,crlfDelay:Infinity})
    this.lines = lines[Symbol.asyncIterator]()
    this.context = context
    const info = {}
    const timer = setTimeout(()=>job.child.kill(),300000)
    try {
      for (;;) {
        const line = await this.next()
        if (line.startsWith('INFO ')) {
          for (const pair of line.slice(5).split(' ')) {
            const [name,value] = pair.split('=')
            if (['kv','spec','quant','expert_slots','ram_experts_mib','text_prompt','batch_slots'].includes(name))
              info[name] = value
          }
        }
        if (!line.startsWith('READY ')) continue
        if (Number(line.split(' ')[1]) !== context || info.kv !== 'int8' || info.spec !== '8' ||
            info.quant !== 'NVFP4' || info.text_prompt !== '1' || info.batch_slots !== '1' ||
            !(Number(info.expert_slots)>0) || !(Number(info.ram_experts_mib)>0))
          throw Error('Qwen4 NVFP4, resident experts or INT8 KV unavailable')
        this.info = {kv:'int8', drafter:'dflash2', window:8, expertSlots:+info.expert_slots,
          residentMiB:+info.ram_experts_mib,minimumSlots:+info.expert_slots,
          fullSlots:+info.expert_slots,requested,...budget}
        return this.info
      }
    } catch (error) {
      await this.close()
      throw error
    } finally { clearTimeout(timer) }
  }

  async next() {
    const {done,value} = await this.lines.next()
    if (done) throw Error('Qwen4 runtime stopped')
    return value
  }

  // Called inside the same queue as GEN. A delayed VRAM reply must never
  // be interpreted as the next generation's output.
  async resize(reserve) {
    const timer=setTimeout(()=>this.job.child.kill(),12000)
    try {
      this.job.child.stdin.write('VRAM '+reserve+'\n')
      const line=await this.next()
      const counters=parseResize(line)
      Object.assign(this.info,counters,{liveReserveMiB:reserve})
      this.info.minimumSlots=Math.min(this.info.minimumSlots,counters.expertSlots)
    } catch(error) {
      this.closing=true
      this.job.child.kill()
      throw error
    } finally {clearTimeout(timer)}
  }

  async rebalance() {
    const t=this.info
    if (!this.sample || !t?.segmented || Date.now()-this.sampledAt<1000) return
    const free=freeMiB(await this.sample())
    this.sampledAt=Date.now()
    if (free===null || this.closing) return
    const guard=t.reserveMiB
    // The native allocator checks the real device again before changing
    // its segment map. Avoid oscillation when demand changes by one page.
    if (free<guard-64) await this.resize(guard+128)
    else if (free>guard+192 && t.expertSlots<t.fullSlots) await this.resize(guard)
  }

  generate(request, {signal, onText, onToken} = {}) {
    const line = requestLine(request,this.context)
    return this.queue.run(signal,async () => {
      signal?.throwIfAborted()
      if (this.closing || !this.job) throw Error('Qwen4 runtime is unavailable')
      await this.rebalance()
      signal?.throwIfAborted()
      if (this.closing) throw Error('Qwen4 runtime is unavailable')
      const input = this.job.child.stdin
      const decode = tokenDecoder(this.words)
      let text = '', tokens = 0, cancelTimer, terminal = false
      const idle = setTimeout(()=>this.job.child.kill(),180000)
      const abort = () => {
        input.write('STOP\n')
        cancelTimer = setTimeout(()=>this.job.child.kill(),15000)
      }
      signal?.addEventListener('abort',abort,{once:true})
      try {
        input.write(line)
        for (;;) {
          const msg = await this.next()
          idle.refresh()
          if (msg.startsWith('T ')) {
            const id = Number(msg.slice(2))
            const part = decode(id)
            tokens++
            text += part
            if (!signal?.aborted) {
              if (part) onText?.(part)
              onToken?.(id)
            }
          } else if (/^ERR(?:_| )/.test(msg)) {
            terminal = true
            throw Error(msg.includes('context') ? 'Context length exceeded' : 'Qwen4 generation failed')
          } else if (msg.startsWith('DONE ')) {
            terminal = true
            signal?.throwIfAborted()
            const end = decode()
            if (end) onText?.(end)
            return {text:text+end, ...parseDone(msg,tokens)}
          }
        }
      } finally {
        // Never let an unfinished response leak into the next request.
        if (!terminal) {
          this.closing = true
          this.queue.close()
          this.job.child.kill()
        }
        clearTimeout(idle)
        clearTimeout(cancelTimer)
        signal?.removeEventListener('abort',abort)
      }
    })
  }

  async close() {
    this.closing = true
    this.queue.close()
    if (this.job) await this.job.close()
  }
}
