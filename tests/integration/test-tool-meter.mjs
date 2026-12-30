import {openStudio} from '../../src/agents/studio-agent.mjs'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {countPrompt} from '../../src/core/context.mjs'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {chatPrompt} from '../../src/models/qwen4-chat.mjs'

const meter={}
let count=0,fail=false
const info={architecture:'qwen35'}
const api=await startLocalApi({info,context:8192,
  async count(body,signal){
    signal.throwIfAborted()
    count++
    if(fail&&!body.tools.length)throw Error('optional count unavailable')
    return Buffer.byteLength(chatPrompt(body).text)
  }})
const payload={messages:[{role:'system',content:'local only'},{role:'user',content:'原文不进诊断'}],
  tools:[{type:'function',function:{name:'lookup',description:'检索',parameters:{type:'object'}}}]}
const signal=new AbortController().signal
const measure=async()=>{
  const n=await countPrompt(api.endpoint,payload,signal,meter)
  assert.equal(n,Buffer.byteLength(chatPrompt(payload).text))
  if(payload.tools.length&&!fail)
    assert.equal(meter.measured,n-Buffer.byteLength(chatPrompt({...payload,tools:[]}).text))
  assert.doesNotMatch(JSON.stringify(meter),/原文|local only|lookup|检索/)
}
try{
  await measure()
  assert.equal(meter.source,'tokenizer')
  payload.messages[1].content='How much?'
  await measure()
  assert.equal(meter.source,'prefix')
  assert.equal(count,3)
  payload.tools[0].function.parameters.properties={limit:{type:'integer',minimum:1}}
  await measure()
  assert.equal(count,5)
  payload.messages[0].content='changed'
  await measure()
  assert.equal(count,7)
  info.architecture='other'
  payload.messages[0].content='different template'
  await measure()
  await measure()
  assert.equal(meter.source,'tokenizer')
  assert.equal(count,11)
  fail=true
  await measure()
  assert.equal(meter.measured,undefined)
  fail=false
  payload.tools=[]
  await measure()
  assert.equal(meter.measured,undefined)
  const cancel=new AbortController()
  cancel.abort()
  await assert.rejects(countPrompt(api.endpoint,payload,cancel.signal,meter),/abort/i)
}finally{await api.close()}
console.log('PASS tool cost, model-specific prefix reuse, changed policy and schema, optional count failure, abort')

// Simulate a tokenizer whose schema costs are much higher than the character
// estimate. The first two plans are too large. No request leaves the loopback.
const candidates=Array.from({length:72},(_,i)=>({name:'browser_find_item_'+i,description:'find item',
  inputSchema:{type:'object',properties:{},additionalProperties:false}}))
const row={name:'browser',enabled:true}
const browserSession=async()=>({client:{
  getServerCapabilities:()=>({tools:{}}),listTools:async()=>({tools:candidates}),close:async()=>{},
}})
const requests=[],events=[]
let generated=0,debits=0
const service=await startLocalApi({info:{architecture:'qwen35'},context:8192,
  async count({tools}){
    if(!tools?.length)return 600
    const n=tools.filter(t=>t.function.name.startsWith('browser_find_item_')).length
    requests.push(n)
    if(n>3)throw Error('Context length exceeded')
    return 960+n*140
  },
  async generate({prompt},{onText}){
    generated++
    assert.ok(prompt.text.includes('specific evidence'))
    onText('ok')
    return {text:'ok',finish_reason:'stop',timings:{prompt_n:960,predicted_n:1}}
  }})
const agent=await openStudio({runtime:resolve('runtime'),workspace:resolve('.'),endpoint:service.endpoint+'/v1',
  tokenizer:service.endpoint,mode:'research',context:8192,max:1024,servers:[row],browserSession,
  notify:e=>events.push(e),ask:()=>assert.fail(),charge:()=>debits++})
try{
  const result=await agent.run('find item with specific evidence')
  assert.equal(result.status,'completed')
  assert.ok(requests.length>=2&&requests[0]>3&&requests.at(-1)<=3)
  assert.equal(generated,1)
  assert.equal(debits,1)
  const stats=events.find(e=>e.type==='agent:catalog')
  assert.equal(stats.total,72)
  assert.equal(stats.selected,requests.at(-1))
  assert.equal(stats.measured,360+stats.selected*140)
  assert.equal(events.find(e=>e.type==='agent:context').window,8192)
}finally{await agent.close();await service.close()}
console.log('PASS overflowing schemas reduced before charging or dispatch')
