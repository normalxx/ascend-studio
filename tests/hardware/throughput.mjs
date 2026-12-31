// Reproduce the short streaming benchmark in docs/verification.md.
// Use a local Qwen chat GGUF. No session ID or disk checkpoint is supplied.
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const file = process.argv[2] || process.env.ASCEND_GGUF
if (!file) throw Error('Pass a local chat GGUF or set ASCEND_GGUF')
const profile = await readModelProfile(resolve(file))
const backend = process.env.ASCEND_BACKEND || (process.platform === 'darwin' ? 'metal' : 'vulkan')
const runtime = process.env.ASCEND_GRAPH_RUNTIME || resolve(import.meta.dirname,'../../runtime')
const context = 8192
const body = JSON.stringify({model:'ascend-local',temperature:0,max_tokens:384,stream:true,
  messages:[{role:'user',content:'Explain how a database uses a B-tree. Give one example in about 100 words.'}]})

async function sample(engine) {
  const start = performance.now()
  const res = await fetch(engine.endpoint+'/v1/chat/completions',{
    method:'POST',headers:{'content-type':'application/json'},body,signal:AbortSignal.timeout(480000)})
  assert.equal(res.status,200)
  let first, timings, finish, done = false, answer = ''
  const lines = createInterface({input:Readable.fromWeb(res.body),crlfDelay:Infinity})
  for await (const line of lines) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (data === '[DONE]') { done = true; continue }
    const event = JSON.parse(data)
    const delta = event.choices?.[0]?.delta?.content
    if (delta) {
      first ??= performance.now()-start
      answer += delta
    }
    timings = event.timings ?? timings
    finish = event.choices?.[0]?.finish_reason ?? finish
  }
  const total = performance.now()-start
  assert.ok(done && first>0 && first<=total,'Missing content or incomplete stream')
  assert.equal(finish,'stop','The reply must finish naturally')
  assert.match(answer,/B[+\p{Pd}\s]*tree/iu)
  assert.match(answer,/index|keys|lookup|nodes|records|disk|rows/i)
  assert.ok(timings?.prompt_n>0 && timings.predicted_n>40 && timings.predicted_per_second>0)
  assert.equal(timings.cache_n,0)
  assert.equal(timings.disk_n,0)
  return {first_ms:first,total_ms:total,finish,timings,answer}
}

const state = await mkdtemp(join(tmpdir(),'ascend-throughput-'))
const results = []
let device = process.env.ASCEND_DEVICE, layers
try {
  for (const attempts of [1,2]) {
    const core = new AscendCore(runtime,state,()=>{})
    try {
      const adapters = (await core.devices()).find(d=>d.backend===backend)?.adapters ?? []
      device ??= adapters[0]?.name
      assert.ok(device && adapters.some(d=>d.name===device),'No matching GPU')
      const start = performance.now()
      const engine = await core.start({...profile,device},backend,context)
      const load = performance.now()-start
      assert.equal(engine.executionPath,'ascend-graph-'+backend)
      assert.equal(engine.device,device)
      layers ??= engine.tuning.layers
      assert.ok((backend==='cpu'?layers===0:layers>0) && layers===engine.tuning.layers,'Device placement changed')
      for (let i=0;i<attempts;i++) {
        const row = {run:results.length+1,backend,device,gpu:engine.tuning.gpu,layers,experts:engine.tuning.experts,context:engine.context,
          load_ms:i===0 ? load : null,...await sample(engine)}
        results.push(row)
        console.log(JSON.stringify(row))
      }
    } finally { await core.close() }
  }
  const median = key=>results.map(key).sort((a,b)=>a-b)[1]
  console.log(JSON.stringify({backend,device,layers,median_decode_tps:median(o=>o.timings.predicted_per_second),
    median_first_ms:median(o=>o.first_ms),median_total_ms:median(o=>o.total_ms)}))
} finally {
  await rm(state,{recursive:true,force:true,maxRetries:3})
}
