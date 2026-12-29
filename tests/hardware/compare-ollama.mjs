// Use a dedicated, offline Ollama instance. No model pull, remote
// authentication, workspace data, prompt logs or permission to fetch weights.
import assert from 'node:assert/strict'
import {createReadStream} from 'node:fs'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'
import {setTimeout as delay} from 'node:timers/promises'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {chatPrompt} from '../../src/models/qwen4-chat.mjs'
import {prompts,revisions,holdout,expected} from './lookup-fixture.mjs'

const base=new URL(process.env.ASCEND_OLLAMA_BENCH)
const name=process.env.ASCEND_OLLAMA_MODEL
assert.ok(base.protocol==='http:'&&base.hostname==='127.0.0.1'&&base.port&&base.origin+'/'===base.href)
assert.ok(/^[a-zA-Z0-9_.-]+:[a-zA-Z0-9_.-]+$/.test(name)&&!/(?:^|[-:])cloud\b/i.test(name))
const file=resolve(process.argv[2])
const profile=await readModelProfile(file)
assert.ok(profile.architecture==='qwen35'&&!profile.draft&&!profile.experts&&profile.shards===1)
const context=8192,device=process.env.ASCEND_DEVICE??'CUDA0',cap=768
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME||'runtime')
const hash=text=>createHash('sha256').update(text).digest('hex')
const digest=createHash('sha256')
for await(const chunk of createReadStream(file))digest.update(chunk)
const weights=digest.digest('hex')
const request=async(url,body)=>{
  const r=await fetch(url,{signal:AbortSignal.timeout(180000),redirect:'error',
    ...(body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
  if(!r.ok)throw Error('Loopback request failed ('+r.status+')')
  return r
}
const api=async(route,body)=>(await request(base.origin+'/api/'+route,body)).json()
const models=async()=>(await api('ps')).models
const identity=async()=>{
  const info=await api('show',{model:name})
  const match=/^FROM\s+.*sha256-([a-f0-9]{64})\s*$/m.exec(info.modelfile??'')
  assert.ok(match&&match[1]===weights&&!info.remote_host&&!info.remote_model,'Import this exact local GGUF first.')
}
assert.equal((await models()).length,0,'Use a dedicated empty server.')
await identity()
console.log('Weights',weights,'Ollama',(await api('version')).version,'context',context,'cap',cap)
const rows=[]
const tasks=[
  ...[prompts[1],prompts[3],'Write a JavaScript function that returns the first duplicate number in an array, and two assertions. Only show code.'].map(prompt=>({prompt,group:'ordinary'})),
  ...revisions.map(t=>({...t,group:'revisions'})),
  ...holdout.map(t=>({...t,group:'holdout'})),
  {group:'records',prompt:prompts[2],validate:text=>JSON.stringify(JSON.parse(text))===JSON.stringify(expected)},
]
async function sample(mode,url,index) {
  const own=mode==='ascend'
  const {prompt:content,group,validate}=index<0?{prompt:prompts[0]}:tasks[index]
  const messages=[{role:'user',content}]
  const prompt=chatPrompt({messages}).text
  const body=own?{messages,temperature:0,seed:123,max_tokens:cap,stream:true}:
    {model:name,prompt,raw:true,stream:true,keep_alive:'2m',
      options:{temperature:0,seed:123,num_predict:cap,num_ctx:context,num_batch:512,num_thread:9}}
  const start=performance.now()
  const res=await request(url,body)
  let text='',first,end,t,limited=false
  for await(const line of createInterface({input:Readable.fromWeb(res.body),crlfDelay:Infinity})){
    if(!line.trim())continue
    if(own&&!line.startsWith('data:'))continue
    const item=own?line.slice(5).trim():line
    if(item==='[DONE]')continue
    const event=JSON.parse(item)
    assert.ok(!event.error&&!event.thinking)
    const part=own?event.choices?.[0]?.delta?.content:event.response
    if(part){first??=performance.now()-start;text+=part}
    if(own&&event.timings)t=event.timings
    if(!own&&event.done)t=event
    const reason=own?event.choices?.[0]?.finish_reason:event.done_reason
    if(reason){end=reason;limited=reason!=='stop'}
  }
  const ms=performance.now()-start
  assert.ok(first&&text.trim()&&t&&end)
  if(index<0)return
  if(own)assert.equal(t.cache_n??0,0)
  let valid=!limited
  try{if(validate)valid&&=!!validate(text)}catch{valid=false}
  const input=own?t.prompt_n:t.prompt_eval_count
  const output=own?t.predicted_n:t.eval_count
  assert.ok(Number.isSafeInteger(input)&&input>0&&Number.isSafeInteger(output)&&output>0)
  const row={mode,group,index,input,output,ms,first,hash:hash(text),prompt:hash(prompt),valid,
    reported:own?t.predicted_per_second:output*1e9/t.eval_duration}
  console.log(JSON.stringify(row))
  rows.push(row)
}

async function run(mode) {
  const dir=await mkdtemp(join(tmpdir(),'studio-compare-'))
  const core=new AscendCore(runtime,dir,()=>{})
  const own=mode==='ascend'
  let attempted=false
  try{
    assert.equal((await models()).length,0,'Keep this instance dedicated to the benchmark.')
    await identity()
    let url=base.origin+'/api/generate'
    if(own){
      const engine=await core.start({...profile,device},'cuda',context)
      assert.equal(engine.executionPath,'ascend-graph-cuda')
      assert.equal(engine.context,context)
      assert.equal(engine.device,device)
      console.log(mode,engine.tuning.gpu,engine.tuning.layers)
      url=engine.endpoint+'/v1/chat/completions'
    }
    attempted=!own
    await sample(mode,url,-1)
    if(!own){
      const live=await models()
      assert.equal(live.length,1)
      assert.equal(live[0].name,name)
      assert.equal(live[0].context_length,context)
      assert.ok(live[0].size_vram>0)
      console.log(mode,'VRAM',live[0].size_vram,'total',live[0].size)
    }
    for(let i=0;i<tasks.length;i++)await sample(mode,url,i)
  }finally{
    await core.close()
    await rm(dir,{recursive:true,force:true,maxRetries:5})
    if(attempted){
      await api('generate',{model:name,keep_alive:0,stream:false})
      for(let i=0;i<80&&(await models()).length;i++)await delay(100)
      assert.equal((await models()).length,0,'Ollama model did not unload')
    }
  }
}

const pair=['ascend','ollama']
if(process.argv.includes('--reverse'))pair.reverse()
for(const mode of [...pair,...pair.toReversed()])await run(mode)
for(const group of new Set(tasks.map(t=>t.group))){
  const data=rows.filter(r=>r.group===group)
  const matches=r=>{
    const a=data.find(v=>v.index===r.index&&v.mode==='ascend')
    return r.valid&&r.hash===a.hash&&r.prompt===a.prompt&&Math.abs(r.output-a.output)<=1&&r.input===a.input
  }
  const ok=data.every(matches)
  if(!ok){
    // Account for every task, even when the whole group cannot be ranked.
    for(const index of new Set(data.map(r=>r.index))){
      const batch=data.filter(r=>r.index===index)
      if(!batch.every(matches)){
        console.log('UNRANKED task',index,'Output, token counts or validation differed.')
        continue
      }
      const tokens=batch.filter(r=>r.mode==='ascend').reduce((n,r)=>n+r.output,0)
      for(const mode of pair){
        const ms=batch.filter(r=>r.mode===mode).reduce((n,r)=>n+r.ms,0)
        console.log('Matched task only',JSON.stringify({index,mode,tokens,ms,tps:1000*tokens/ms}))
      }
    }
    console.log('UNRANKED',group,'Check outputs, prompt evaluation counts and limits.')
    process.exitCode=2
    continue
  }
  const tokens=data.filter(r=>r.mode==='ascend').reduce((n,r)=>n+r.output,0)
  for(const mode of pair){
    const subset=data.filter(r=>r.mode===mode)
    const ms=subset.reduce((n,r)=>n+r.ms,0)
    console.log('PASS matched responses',JSON.stringify({group,mode,tokens,ms,tps:1000*tokens/ms}))
  }
}
