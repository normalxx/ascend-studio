// Compare a trusted, separately built llama-server with the local worker.
// Both see the same serialized prompt, no prefix hit and greedy decoding.
// No executable or model is fetched by this opt-in test.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {mkdtemp,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir,cpus} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {prompts as repeated,expected,holdout,revisions} from './lookup-fixture.mjs'
import {chatPrompt} from '../../src/models/qwen4-chat.mjs'

const file=resolve(process.argv[2] || process.env.ASCEND_GGUF)
const rowsPair=process.argv.slice(3).includes('--rows-pair')
const rowsValue=process.env.ASCEND_GRAPH_ROWS||'auto'
const adaptivePair=process.argv.slice(3).includes('--adaptive-pair')
const spanPair=process.argv.slice(3).includes('--span-pair')
const span=process.env.ASCEND_GRAPH_LOOKAHEAD
const replayPair=process.argv.slice(3).includes('--replay-pair')
const internal=adaptivePair||rowsPair||spanPair||replayPair
const reference=internal?undefined:resolve(process.env.ASCEND_STOCK_SERVER)
const profile=await readModelProfile(file)
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME || 'runtime')
const ctx=8192, threads=Math.min(12,Math.max(1,Math.floor(cpus().length/2)))
const device=process.env.ASCEND_DEVICE || 'CUDA0'
assert.match(device,/^CUDA[0-9]+$/)
const flags=process.argv.slice(3)
const revised=flags.includes('--revisions')
const mtp=flags.includes('--mtp')?(adaptivePair?4:Number(process.env.ASCEND_GRAPH_MTP)):0
if(adaptivePair)assert.ok(mtp&&!rowsPair&&!flags.includes('--mtp-pair'),'Use --adaptive-pair with --mtp only')
if(flags.includes('--mtp')){
  assert.ok([1,2,3,4].includes(mtp),'Set ASCEND_GRAPH_MTP to a depth from 1 to 4')
  assert.equal(profile.architecture,'qwen4exp')
}else assert.ok(!Number(process.env.ASCEND_GRAPH_MTP),'Use --mtp for draft comparisons')
const experts=!!mtp||flags.includes('--moe')
if(rowsPair){
  assert.ok(experts&&!flags.includes('--mtp-pair'),'Use --rows-pair with --moe or --mtp')
  assert.match(rowsValue,/^(auto|16|32|64|128|256|512|1024)$/)
}
if(replayPair)assert.ok(!adaptivePair&&!rowsPair&&!experts&&!spanPair&&profile.architecture==='qwen35')
if(spanPair){
  assert.ok(!adaptivePair&&!rowsPair&&!experts&&profile.architecture==='qwen35')
  assert.match(span,/^(12|16|24|32)$/)
}
const transfer=!flags.includes('--ordinary')&&(flags.includes('--moe')||revised||flags.includes('--holdout'))
const tasks=experts?[revisions[1],holdout[1]]:revised?revisions:holdout
let placement
if(experts){
  assert.ok(['qwen4exp','qwen35moe'].includes(profile.architecture))
  assert.ok(!process.env.ASCEND_GRAPH_CPU_SHARE||Number(process.env.ASCEND_GRAPH_CPU_SHARE)===0)
}
const records=transfer || process.argv.slice(3).includes('--records')
const prompts=transfer ? tasks.map(t=>t.prompt) : records ? [repeated[2]] : [
  'Explain how a database uses a B-tree. Give one example in about 100 words.',
  '用中文解释如何用单元测试验证订单的退款逻辑。列出四种情况，每种写一句话。',
  'Write a JavaScript function that returns the first duplicate number in an array, and two assertions. Only show code.'
]
const hash=text=>createHash('sha256').update(text).digest('hex')
const dir=await mkdtemp(join(tmpdir(),'ascend-paired-'))
const results=[]
async function port() {
  const probe=createServer()
  probe.listen(0,'127.0.0.1')
  await once(probe,'listening')
  const value=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  return value
}

async function stock(mode) {
  const p=await port(), endpoint='http://127.0.0.1:'+p
  const args=['--host','127.0.0.1','--port',String(p),'-m',file,'-c',String(ctx),'-np','1',
    '--fit','off','--device',device,'-ngl','all','-b','512','-ub','256','-t',String(threads),'-tb',String(threads),
    '--log-colors','off','--log-verbosity','4','--no-webui','--no-cache-prompt','--cache-ram','0','--ctx-checkpoints','0','--no-kv-unified','--no-context-shift','--no-warmup',
    ...(placement?['--load-mode','mmap',...(placement.mode==='cache'?
      ['--cpu-moe','--moe-cache-mib',String(placement.requestedCacheMiB),'--moe-cache-cpu-share','0']:
      ['--n-cpu-moe',String(placement.hostGroups)])]:[]),
    ...(mode!=='reference' ? ['--backend-sampling']:[]),
    ...(mode==='draft-mtp'?['--spec-type','draft-mtp','--spec-draft-n-max',String(mtp),
      '--spec-draft-n-ubatch','64','--spec-draft-backend-sampling']:[]),
    ...(mode==='ngram' ? ['--spec-type','ngram-simple','--spec-ngram-simple-size-n','4',
      '--spec-ngram-simple-size-m',process.env.ASCEND_COMPARE_DEPTH||'8','--spec-ngram-simple-min-hits','1']:[])]
  const child=spawn(reference,args,{stdio:['ignore','pipe','pipe'],windowsHide:true})
  let log='', fail, offload,cacheMiB
  for(const pipe of [child.stdout,child.stderr])pipe.setEncoding('utf8').on('data',s=>{
    const joined=log+s
    log=joined.slice(-8192)
    const hit=joined.match(/offloaded (\d+)\/(\d+) layers/)
    if(hit) offload=hit
    if(process.env.ASCEND_COMPARE_DEBUG)for(const line of s.split('\n'))
      if(/moe cache|moe.cache|offloaded|CUDA.+model buffer size|n_cpu_moe|cache-mib/i.test(line))console.log(line.slice(0,264))
    const size=joined.match(/MoE cache size = +([\d.]+) MiB/)
    if(size)cacheMiB=Math.round(Number(size[1]))
  })
  child.on('error',e=>{fail=e})
  const closed=new Promise(resolve=>child.once('close',resolve))
  const close=async()=>{if(child.exitCode==null)child.kill();await closed}
  try{
    for(let i=0;i<600;i++) {
      if(fail || child.exitCode!=null)throw fail ?? Error('Reference exited: '+log.slice(-650))
      try{
        const res=await fetch(endpoint+'/health',{signal:AbortSignal.timeout(1000)})
        await res.body?.cancel()
        if(res.ok) {
          assert.ok(offload && offload[1]===offload[2],'Reference did not offload every layer. '+log.slice(-420))
          if(placement?.mode==='cache')assert.ok(cacheMiB===placement.cacheMiB,'Unexpected reference cache '+cacheMiB+' vs '+placement.cacheMiB)
          return {endpoint,close,layers:Number(offload[1])}
        }
      }catch(e) {if(e.code==='ERR_ASSERTION') throw e}
      await delay(100)
    }
    throw Error('Reference server startup timed out')
  }catch(e){await close();throw e}
}
async function ascend(dispatch='ascend') {
  if(replayPair)process.env.ASCEND_GRAPH_REPLAY=dispatch==='copy'?'copy':'direct'
  if(spanPair)process.env.ASCEND_GRAPH_LOOKAHEAD=dispatch==='span8'?'8':span
  if(adaptivePair)process.env.ASCEND_GRAPH_MTP=dispatch==='fixed'?'2':'adaptive'
  if(rowsPair)process.env.ASCEND_GRAPH_ROWS=dispatch==='standard-rows'?'off':rowsValue
  const core=new AscendCore(runtime,dir,()=>{})
  try {
    const engine=await core.start({...profile,device},'cuda',ctx)
    assert.equal(engine.executionPath,'ascend-graph-cuda')
    if(replayPair)assert.ok(engine.tuning.lookahead>0)
    if(spanPair)assert.equal(engine.tuning.lookahead,dispatch==='span8'?8:Number(span))
    if(experts){
      const plan=engine.tuning.experts
      if(mtp)assert.equal(engine.tuning.mtpDepth,dispatch==='fixed'?2:mtp,'Embedded head unavailable')
      if(adaptivePair)assert.equal(engine.tuning.adaptive,dispatch!=='fixed')
      assert.ok(plan && ['cache','resident'].includes(plan.mode),'Expected partial expert placement')
      if(placement)assert.deepEqual(plan,placement,'Free memory changed the placement')
      else placement=plan
    }
    if(rowsPair)assert.equal(engine.tuning.rowSpan,
      dispatch==='standard-rows'?-1:rowsValue==='auto'?0:Number(rowsValue))
    return {endpoint:engine.endpoint,layers:engine.tuning.layers,close:()=>core.close()}
  }catch(e){await core.close();throw e}
}
async function sample({endpoint,layers},mode,content,index) {
  const own=mode==='ascend'||internal
  const messages=[{role:'user',content}]
  const prompt=chatPrompt({messages}).text
  const body={temperature:0,seed:123,stream:true,...(own ?
    {messages,max_tokens:768} :
    {prompt,cache_prompt:false,n_predict:768,samplers:['temperature']})}
  const start=performance.now()
  const res=await fetch(endpoint+(own?'/v1/chat/completions':'/completion'),{
    method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(120000)})
  if(!res.ok)throw Error('Unexpected HTTP '+res.status+' '+(await res.text()).slice(0,240))
  let first, text='', stopped=false,t
  for await(const line of createInterface({input:Readable.fromWeb(res.body),crlfDelay:Infinity})){
    if(!line.startsWith('data:'))continue
    const data=line.slice(5).trim()
    if(data==='[DONE]')continue
    const d=JSON.parse(data)
    const part=own ? d.choices?.[0]?.delta?.content : d.content
    if(part){ first??=performance.now()-start; text+=part }
    if(own ? d.choices?.[0]?.finish_reason==='stop' : d.stop && !d.truncated && d.stop_type!=='limit')stopped=true
    t=d.timings??t
  }
  const wall=performance.now()-start
  assert.ok(stopped && first>0 && text.trim() && t?.predicted_n>0,'Empty or limited generation')
  assert.equal(t.cache_n??0,0)
  if(own){
    assert.equal(t.backend_sampled_n,t.predicted_n)
    if(replayPair&&index>=0)assert.equal(t.direct_replay_graph,mode==='ascend')
    if(rowsPair&&index>=0){
      if(mode==='standard-rows')assert.equal(t.expert_row_ops,0)
      else assert.ok(t.expert_row_ops>0,'Expected CPU expert row dispatch')
    }
    if(mtp && index>=0){
      assert.equal(t.mtp_failures,0)
      assert.ok(t.mtp_offered>0 && t.mtp_accepted<=t.mtp_offered)
      assert.equal(t.lookup_resets,0)
    }
    if(records && index>=0)assert.ok((revised || t.lookup_accepted>0) && !t.lookup_resets)
  }
  if(mode==='draft-mtp'&&index>=0)assert.ok(t.draft_n>0 && t.draft_n_accepted<=t.draft_n,'Stock MTP inactive')
  if(transfer && index>=0)assert.ok(tasks[index].validate(text),'Incorrect transformation')
  else if(records && index>=0)assert.deepEqual(JSON.parse(text),expected)
  const row={mode,index,layers,promptHash:hash(prompt),hash:hash(text),input:t.prompt_n,output:t.predicted_n,
    first_ms:first,wall_ms:wall,reported_tps:t.predicted_per_second,placement,
    direct:t.direct_replay_graph,peak:t.lookup_peak,expertRowOps:t.expert_row_ops,offered:t.lookup_offered??t.draft_n,accepted:t.lookup_accepted??t.draft_n_accepted,
    ...(mtp && own ? {mtp:mode==='fixed'?2:mtp,widths:t.mtp_widths,mtpOffered:t.mtp_offered,mtpAccepted:t.mtp_accepted,deviceRows:t.mtp_device_rows}:{}),
    depth:own?t.lookup_max:mode==='draft-mtp'?mtp:mode==='ngram'?Number(process.env.ASCEND_COMPARE_DEPTH||8):0}
  if(index>=0)console.log(JSON.stringify(row))
  return row
}
try{
  if(experts){
    // Establish exactly the same expert residency for both executables.
    const calibration=await ascend()
    await calibration.close()
    console.log('Measured placement',JSON.stringify(placement))
  }
  const offset=Number(process.env.ASCEND_COMPARE_ROTATION || 0)
  // MTP verification changes the target's batch geometry. Keep the
  // three-way hash gate by default. A separate, explicit pair compares
  // only equally configured MTP runs, never a plain-decode baseline.
  const pair=flags.includes('--mtp-pair')
  if(pair)assert.ok(mtp,'Use --mtp-pair together with --mtp')
  const modes=replayPair?['copy','ascend']:spanPair?['span8','ascend']:adaptivePair?['fixed','ascend']:rowsPair?['standard-rows','ascend']:pair?['draft-mtp','ascend']:
    [mtp?'draft-mtp':records?'ngram':'reference','ascend','reference-device']
  assert.ok(Number.isInteger(offset) && offset>=0 && offset<modes.length)
  const forward=[...modes.slice(offset),...modes.slice(0,offset)]
  const sequence=[...forward,...forward.slice().reverse()]
  for(const name of sequence){
    const server=internal||name==='ascend'?await ascend(name):await stock(name)
    try {
      await sample(server,name,'What is 31 + 48? Give the number only.',-1)
      for(const [index,content] of prompts.entries())results.push(await sample(server,name,content,index))
    }finally{await server.close()}
  }
  for(const [index] of prompts.entries()){
    const group=results.filter(row=>row.index===index)
    const baseline=group[0]
    for(const row of group){
      assert.equal(row.layers,baseline.layers)
      assert.equal(row.input,baseline.input)
      assert.equal(row.hash,baseline.hash,'Text differs, do not claim a speed win')
      assert.equal(row.promptHash,baseline.promptHash)
      // Some runtimes include EOS in the native token counter.
      assert.ok(Math.abs(row.output-baseline.output)<=1)
    }
  }
  const tokens=results.filter(r=>r.mode==='ascend').reduce((n,r)=>n+r.output,0)
  for(const mode of new Set(sequence)){
    const group=results.filter(r=>r.mode===mode)
    const seconds=group.reduce((n,r)=>n+r.wall_ms,0)/1000
    const first=group.map(r=>r.first_ms).sort((a,b)=>a-b)
    console.log('PASS matched responses',JSON.stringify({mode,tokens,seconds,
      median_first_ms:(first[first.length/2-1]+first[first.length/2])/2,visible_tokens_per_second:tokens/seconds}))
  }
}finally{await rm(dir,{recursive:true,force:true,maxRetries:3})}
