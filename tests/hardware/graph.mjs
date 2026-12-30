// Hardware acceptance. This test fails on missing runtime, CPU-only placement,
// silent backend fallback, shared cache across sessions or a broken next turn.
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {createGateway} from '../../src/models/gateway.mjs'
import {countPrompt} from '../../src/core/context.mjs'

const path = process.argv[2] || process.env.ASCEND_GGUF
if (!path) throw Error('Pass the path of a chat GGUF as the first argument or ASCEND_GGUF')
const backend = process.env.ASCEND_BACKEND || (process.platform === 'darwin' ? 'metal' : 'vulkan')
const profile = await readModelProfile(resolve(path))
const state = await mkdtemp(join(tmpdir(),'ascend-graph-'))
const runtime = process.env.ASCEND_GRAPH_RUNTIME || resolve(import.meta.dirname,'../../runtime')
const events = []
const log = e=>events.push(e)
const core = new AscendCore(runtime,state,log)
const post = (gate, body, api='chat/completions', signal=AbortSignal.timeout(120000)) =>
  fetch(gate.url+'/'+api,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(body),signal})
let a,b
try {
  const list = (await core.devices()).find(d=>d.backend===backend)?.adapters ?? []
  const device = process.env.ASCEND_DEVICE ?? list[0]?.name
  assert.ok(device && list.some(d=>d.name===device),'No matching device')
  const engine = await core.start({...profile,device},backend,4096)
  assert.equal(engine.executionPath,'ascend-graph-'+backend)
  assert.equal(engine.device,device)
  assert.ok(backend==='cpu'?engine.tuning.layers===0:engine.tuning.layers>0)
  console.log('Device',engine.tuning)
  a = await createGateway(engine,'hardware-a',log)
  b = await createGateway(engine,'hardware-b',log)
  const body = {messages:[{role:'user',content:'What is 31+48? Give the number only.'}],
    max_tokens:64,temperature:0}
  const n = await countPrompt(engine.endpoint,body,AbortSignal.timeout(20000))
  assert.ok(n>0)
  const chat = async (gate, data=body)=>{
    const res = await post(gate,data)
    const answer = await res.json()
    assert.equal(res.status,200,answer.error?.message)
    assert.ok(answer.usage.completion_tokens>0)
    return answer
  }
  const expected = engine.tuning.prefix ? n-1 : 0
  for (const [gate,cache] of [[a,0],[a,expected],[b,0]]) {
    const result = await chat(gate)
    const reply = result.choices[0].message.content.trim()
    assert.match(reply,/\b79\b/)
    assert.equal(result.usage.prompt_tokens,n)
    assert.equal(result.usage.prompt_tokens_details.cached_tokens,cache)
    console.log(JSON.stringify({reply,usage:result.usage}))
  }
  assert.deepEqual(events.filter(e=>e.type==='kv:memory').map(e=>e.matched_tokens),[0,expected,0])
  const more = await post(a,{input:'Only reply OK',temperature:0,max_output_tokens:64,stream:true},'responses')
  const frames = await more.text()
  assert.match(frames,/response.output_text.delta/)
  assert.match(frames,/response.completed/)
  assert.match(frames,/OK/i)
  const changed = await chat(a,{...body,messages:[{role:'user',content:'What is 31+47? Give the number only.'}]})
  assert.match(changed.choices[0].message.content,/\b78\b/)
  const control = new AbortController()
  const stream = await post(a,{...body,max_tokens:1024,stream:true,
    messages:[{role:'user',content:'List the numbers 1 through 999 in order.'}]},'chat/completions',
    AbortSignal.any([control.signal,AbortSignal.timeout(45000)]))
  assert.equal(stream.status,200)
  const reader = stream.body.getReader()
  let head = ''
  while (!head.includes('"content"')) {
    const {value,done} = await reader.read()
    assert.ok(!done)
    head += Buffer.from(value).toString()
  }
  control.abort()
  await reader.cancel().catch(()=>{})
  const next = await chat(a)
  assert.match(next.choices[0].message.content,/\b79\b/)
  if (process.env.ASCEND_GRAPH_TOOLS==='1') {
    const test = await chat(a,{...body,max_tokens:160,
      messages:[{role:'user',content:'Use get_stock to look up the quantity of item BK42. Call the tool now. No other text.'}],
      tools:[{type:'function',function:{name:'get_stock',description:'Find warehouse inventory by item',
        parameters:{type:'object',properties:{item:{type:'string'}},required:['item'],additionalProperties:false}}}]})
    const first = test.choices[0]
    assert.equal(first.finish_reason,'tool_calls',first.message.content)
    assert.equal(first.message.tool_calls.length,1)
    const call = first.message.tool_calls[0].function
    assert.equal(call.name,'get_stock')
    assert.deepEqual(JSON.parse(call.arguments),{item:'BK42'})
    const follow = await chat(a,{...body,messages:[{role:'user',content:'How many BK42 items are there? Reply with the count.'},
      first.message,{role:'tool',tool_call_id:first.message.tool_calls[0].id,content:'{"item":"BK42","count":137}'}]})
    assert.match(follow.choices[0].message.content,/\b137\b/)
    console.log('PASS actual model tool call and tool result')
  }
  if(backend==='hip' && (engine.tuning.hipProfile || process.env.ASCEND_HIP_PROFILE==='gfx1151')){
    const properties=await (await fetch(engine.endpoint+'/props')).json()
    assert.equal(properties.hipProfile,'gfx1151')
    assert.equal(properties.hipProfile,engine.tuning.hipProfile)
    assert.equal(properties.layers,41)
    assert.equal(properties.allocatedContext,4096)
    assert.equal(properties.n_ctx_seq,4096)
    const sample=async temperature=>{
      const response=await fetch(engine.endpoint+'/v1/chat/completions',{method:'POST',
        headers:{'content-type':'application/json'},signal:AbortSignal.timeout(90000),
        body:JSON.stringify({...body,temperature,seed:3407,prompt_cache_key:'sampling-transition'})})
      const answer=await response.json()
      assert.equal(response.status,200,answer.error?.message)
      assert.ok(answer.timings.predicted_n>0)
      assert.equal(answer.timings.backend_sampled_n,
        temperature===0 && properties.gpuGreedy ? answer.timings.predicted_n : 0)
      return answer
    }
    const first=await sample(0), random=await sample(0.35), again=await sample(0)
    assert.equal(first.timings.cache_n,0)
    assert.equal(random.timings.cache_n,first.timings.prompt_n-1)
    assert.equal(again.timings.cache_n,first.timings.prompt_n-1)
    assert.equal(first.choices[0].message.content,again.choices[0].message.content)
    console.log('PASS HIP greedy, stochastic, greedy in the same cached session')
  }
  console.log('PASS',backend,device,'prefill, cache isolation, streams, cancellation and next turn')
} finally {
  await a?.close()
  await b?.close()
  await core.close()
  await rm(state,{recursive:true,force:true})
}
