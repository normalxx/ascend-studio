// Offline HIP replay against an independently recorded token manifest.
// Paths, inputs and token IDs stay out of the summary. A trace directory is opt-in.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {createInterface} from 'node:readline'
import {join,resolve} from 'node:path'
import {ownedProcess} from '../../src/core/process.mjs'
import {graphPath,graphOptions,probeGraph} from '../../src/platform/graph.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {verifyHipProfile,hipRoutes} from '../../src/models/hip-profile.mjs'
import {validateGraph} from '../../src/models/graph-worker.mjs'

const [model,dir,...selected]=process.argv.slice(2)
if(!model||!dir)throw Error('Pass a GGUF, a replay directory and optional case names')
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME||join(import.meta.dirname,'../../runtime'))
const context=Number(process.env.ASCEND_CONTEXT||135168)
const profile=await readModelProfile(resolve(model))
assert.ok(Number.isSafeInteger(context) && context>=2048 && context<=Math.min(profile.limit,262144))
const {adapters}=await probeGraph(runtime,'hip')
assert.equal(adapters.length,1,'Replay requires a single visible HIP device')
const [adapter]=adapters
const mode=process.env.ASCEND_HIP_PROFILE??'gfx1151'
assert.ok(['generic','gfx1151'].includes(mode),'Select one explicit HIP build')
const [variant]=hipRoutes(profile,adapter,context,{...process.env,ASCEND_HIP_PROFILE:mode})
const file=graphPath(runtime,'hip',variant)
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
const manifest=JSON.parse(await readFile(join(dir,'manifest.json'),'utf8'))
const names=new Set(manifest.map(item=>item.case))
assert.ok(names.size>0 && names.size===manifest.length)
const cases=selected.length?selected:[...names]
const output=process.env.ASCEND_HIP_TRACE_DIR
const samples=[]
for(const name of cases){
  assert.ok(/^[A-Za-z0-9_-]{1,60}$/.test(name) && names.has(name))
  const item=manifest.find(x=>x.case===name)
  const raw=await readFile(join(dir,name+'.txt')),ids=await readFile(join(dir,name+'.ids'))
  assert.equal(digest(raw),item.text_sha256)
  assert.equal(digest(ids),item.ids_sha256)
  const text=new TextDecoder('utf-8',{fatal:true}).decode(raw)
  const numbers=ids.toString('ascii').trim()
  assert.ok(/^\d+(,\d+)*$/.test(numbers))
  const expected=numbers.split(',').map(Number)
  assert.ok(expected.length===item.n && item.n+128<=context &&
    expected.every(id=>Number.isSafeInteger(id)&&id>=0&&id<profile.vocabulary))
  samples.push({name,expected,input:{text,plain:[[0,Buffer.byteLength(text)]]},digest:item.ids_sha256})
}

const rows=[]
for(const {name,expected,input,digest:inputHash} of samples){
  // Fresh worker per sample so no other prompt can warm its recurrent or attention state.
  const options=graphOptions(file,'hip',adapter)
  const started=performance.now()
  const job=ownedProcess(file,['--trace-tokens'],{...options,stdio:['pipe','pipe','pipe']})
  const {child}=job
  const timer=setTimeout(()=>child.kill(),600000)
  child.stderr.on('data',bytes=>{if(process.env.ASCEND_HIP_VERBOSE==='1')process.stderr.write(bytes)})
  child.stdin.on('error',()=>child.kill())
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  const send=data=>child.stdin.write(JSON.stringify(data)+'\n')
  const read=async()=>{
    const line=await lines.next()
    if(line.done)throw Error('Worker closed unexpectedly')
    const frame=JSON.parse(line.value)
    if(frame.type==='error')throw Error('Worker failed: '+frame.error)
    return frame
  }
  try {
    send({path:profile.path,context,backend:'hip',device:adapter.name,layers:-1,lookahead:0,pool:-1,threads:12})
    const ready=await read()
    const info=validateGraph(ready,'hip',adapter,context)
    const tuning=verifyHipProfile(ready,variant,context,options.env)
    assert.equal(info.layers,profile.blocks+1)
    const loadMs=performance.now()-started
    send({id:1,type:'count',...input})
    const count=await read()
    assert.ok(count.id===1 && count.type==='count' && count.tokens===expected.length &&
      Array.isArray(count.ids) && count.ids.length===expected.length && count.ids.every((x,i)=>x===expected[i]),
      name+' tokenization differs from the manifest')
    const begin=performance.now()
    send({id:2,type:'generate',...input,max:128,temperature:0,seed:3407,allow_lookup:false,scope:''})
    const tokens=[],arrival=[]
    let frame
    for(;;){
      frame=await read()
      assert.equal(frame.id,2)
      if(frame.type!=='token')break
      assert.ok(tokens.length<128 && Number.isSafeInteger(frame.token_id) &&
        frame.token_id>=0 && frame.token_id<profile.vocabulary)
      arrival.push(performance.now()-begin)
      tokens.push(frame.token_id)
    }
    const wallMs=performance.now()-begin
    const t=frame.timings
    assert.ok(frame.type==='done' && frame.reason==='length' && tokens.length===128)
    assert.equal(t.prompt_n,expected.length)
    assert.equal(t.predicted_n,tokens.length)
    for(const field of ['cache_n','disk_n','memory_n','mtp_offered','lookup_offered','lookup_max'])
      assert.equal(t[field],0,field)
    assert.ok([t.prompt_ms,t.predicted_ms].every(ms=>Number.isFinite(ms)&&ms>0))
    if(tuning)assert.equal(t.backend_sampled_n,tuning.gpuGreedy?tokens.length:0)
    // Measure delivery as well as native timings. Include cleanup between
    // the last token and the completion frame in the reported wall time.
    const deltas=arrival.slice(1).map((t,i)=>t-arrival[i]).sort((a,b)=>a-b)
    const delivery={firstMs:arrival[0],lastMs:arrival.at(-1),endMs:wallMs-arrival.at(-1),
      medianMs:deltas[Math.floor(deltas.length/2)],p95Ms:deltas[Math.floor(.95*deltas.length)],
      maxMs:deltas.at(-1)}
    const row={case:name,profile:mode,context,allocated:ready.allocated_ctx,threads:ready.threads,layers:info.layers,
      batch:tuning?.batch,ubatch:tuning?.ubatch,hipReduction:tuning?.hipReduction,
      loadMs,wallMs,delivery,inputHash,outputHash:digest(tokens.join(',')),prompt_n:t.prompt_n,
      predicted_n:t.predicted_n,cache_n:t.cache_n,backend_sampled_n:t.backend_sampled_n,
      prompt_ms:t.prompt_ms,predicted_ms:t.predicted_ms,prefill:t.prompt_n*1000/t.prompt_ms,
      decode:(tokens.length-1)*1000/t.predicted_ms}
    if(output)await writeFile(join(output,name+'.json'),JSON.stringify({...row,output_ids:tokens}),
      {flag:'wx',mode:0o600})
    child.stdin.end()
    const {code}=await job.finished
    assert.equal(code,0)
    rows.push(row)
    console.log(JSON.stringify(row))
  } finally {
    clearTimeout(timer)
    await job.close()
  }
}
for(const prompt_n of new Set(rows.map(row=>row.prompt_n))){
  const group=rows.filter(row=>row.prompt_n===prompt_n)
  const mean=field=>group.reduce((sum,row)=>sum+row[field],0)/group.length
  console.log(JSON.stringify({samples:group.length,prompt_n,prefill:mean('prefill'),
    weighted_prefill:prompt_n*1000/mean('prompt_ms'),decode:mean('decode'),wallMs:mean('wallMs')}))
}
