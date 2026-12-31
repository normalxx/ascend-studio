// Compare identical GGUFs under interleaved host and backend greedy selection.
// Reject any differing response. Do not compare rates across different prompts.
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

// Isolate sampler placement from verified continuation.
process.env.ASCEND_GRAPH_LOOKAHEAD='0'
const backend=process.env.ASCEND_BACKEND||'cuda'
const profile=await readModelProfile(resolve(process.argv[2]||process.env.ASCEND_GGUF))
const state=await mkdtemp(join(tmpdir(),'ascend-greedy-'))
const inputs=[
  'Explain how a database uses a B-tree. Give one example in about 100 words.',
  '用中文解释如何用单元测试验证订单的退款逻辑。列出四种情况，每种写一句话。',
  'Write a JavaScript function that returns the first duplicate number in an array, and two assertions. Only show code.'
]
const rows=[]
const expected=new Map()
const digest=text=>createHash('sha256').update(text).digest('hex')
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME||'runtime')
let placement
try{
  for(const mode of ['host','backend','backend','host']){
    const core=new AscendCore(runtime,state,()=>{})
    try{
      const devices=(await core.devices()).find(d=>d.backend===backend)?.adapters
      const device=process.env.ASCEND_DEVICE||devices?.[0]?.name
      assert.ok(device)
      process.env.ASCEND_GRAPH_SAMPLING=mode
      const engine=await core.start({...profile,device},backend,8192)
      assert.equal(engine.executionPath,'ascend-graph-'+backend)
      placement??=engine.tuning.layers
      assert.equal(engine.tuning.layers,placement)
      const run=async(content,temperature=0)=>{
        const response=await fetch(engine.endpoint+'/v1/chat/completions',{
          method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(150000),
          body:JSON.stringify({messages:[{role:'user',content}],temperature,max_tokens:768,seed:123})
        })
        const data=await response.json()
        assert.equal(response.status,200,data.error?.message)
        const {message,finish_reason}=data.choices[0]
        assert.equal(finish_reason,'stop')
        assert.ok(message.content.trim())
        const {cache_n,prompt_n,predicted_n,predicted_per_second,backend_sampled_n}=data.timings
        assert.equal(cache_n,0)
        if(mode==='host'||temperature>0) assert.equal(backend_sampled_n,0)
        return {mode,backend,device,layers:placement,hash:digest(message.content),prompt_n,predicted_n,
          backend_sampled_n,decode:predicted_per_second}
      }
      const warm='What is 31+48? Give the number only.'
      const first=await run(warm)
      await run(warm,0.35)
      assert.equal((await run(warm)).hash,first.hash)
      for(const [index,input] of inputs.entries()){
        const item=await run(input)
        const fingerprint=[item.hash,item.predicted_n,item.prompt_n]
        if(!expected.has(index))expected.set(index,fingerprint)
        console.log(JSON.stringify({index,...item}))
        assert.deepEqual(fingerprint,expected.get(index),'Greedy output changed for case '+index)
        rows.push(item)
      }
    }finally{await core.close()}
  }
  const summary={}
  for(const mode of ['host','backend']){
    const selected=rows.filter(row=>row.mode===mode)
    const total=selected.reduce((n,r)=>n+r.predicted_n,0)
    const seconds=selected.reduce((n,r)=>n+r.predicted_n/r.decode,0)
    summary[mode]={tokens:total,seconds,tps:total/seconds,sampled:selected.reduce((n,r)=>n+r.backend_sampled_n,0)}
  }
  assert.ok(summary.backend.sampled>0,'No tokens reached the backend sampler')
  console.log('PASS paired greedy generation',JSON.stringify(summary))
}finally{await rm(state,{recursive:true,force:true,maxRetries:3})}
