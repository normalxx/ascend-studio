import assert from 'node:assert/strict'
import {apiAddress,requestPath} from '../../src/models/api-address.mjs'
import {probeRequest,inspectProbe} from '../../src/models/api-diagnostics.mjs'
import {normalize} from '../../src/models/connections.mjs'
import {ollamaChat,toOllama} from '../../src/models/ollama.mjs'

const base = 'http://127.0.0.1:11434'
const row = normalize({base,model:'q:4b',protocol:'ollama'})
for (const end of ['/api','/api/chat/','/api/tags','/api/show','/v1','/v1/chat/completions']) {
  assert.equal(apiAddress({...row,base:base+end}).base,base)
  assert.equal(requestPath({...row,base:base+end}),'/api/chat')
}
assert.equal(requestPath({base,protocol:'chat'}),'/v1/chat/completions')
assert.equal(requestPath({base:base+'/proxy/api/chat',protocol:'ollama'}),'/proxy/api/chat')
for (const url of ['http://remote.invalid/api','https://a:b@example.com/api',base+'?a=1',base+'/#bad'])
  assert.throws(()=>normalize({...row,base:url}))
assert.equal(normalize({...row,model:'test:cloud'}).local,false)
assert.equal(normalize({...row,model:'test-cloud:latest'}).local,false)
assert.equal(normalize({...row,model:'cloud-test:2b'}).local,true)

const tool = {type:'function',function:{name:'read_file',parameters:{
  type:'object',properties:{path:{type:'string'},end:{type:'integer',minimum:1}},required:['path']}}}
const call = p => ({function:{name:'read_file',arguments:{path:p}}})
const previous = ['a','b'].map(id=>({id,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:id})}}))
const history = [
  {role:'user',content:[{type:'text',text:'read both'}]},
  {role:'assistant',content:null,tool_calls:previous,reasoning_content:'summary'},
  {role:'tool',tool_call_id:'b',content:'second'},
  {role:'tool',tool_call_id:'a',content:'first'},
]
const req = toOllama({messages:history,max_tokens:128,temperature:0,stream:true,tools:[tool],
  response_format:{type:'json_object'},kv_cache:{},store:true},row)
assert.equal(req.messages[0].content,'read both')
assert.equal(req.messages[1].thinking,'summary')
assert.deepEqual(req.messages[1].tool_calls,[call('a'),call('b')])
assert.deepEqual(req.messages.slice(2),['first','second'].map(content=>({role:'tool',content,tool_name:'read_file'})))
assert.deepEqual(req.options,{num_ctx:32768,num_predict:128,temperature:0})
assert.equal(req.format,'json')
assert.equal(req.think,false)
const thinking=(values,effort='off',extra={})=>toOllama({messages:history,...extra},{...row,effort},values).think
assert.equal(thinking([true,false]),false)
assert.equal(thinking(['high','medium','low']),'low')
assert.equal(thinking(['custom','minimal','high']),'minimal')
assert.equal(thinking(['low','high'],'provider'),undefined)
assert.equal(thinking([false,true],'provider'),undefined)
assert.equal(thinking([false,true],'off',{think:true}),true)
assert.equal(toOllama({messages:history},{...row,local:false}).think,undefined)
assert.equal(req.kv_cache,undefined)
assert.equal(req.store,undefined)
assert.throws(()=>toOllama({messages:history.slice(0,-1)},row))
assert.throws(()=>toOllama({messages:[...history,history[3]]},row))
assert.throws(()=>toOllama({messages:[{role:'user',content:[{type:'image_url'}]}]},row))

const frame = message => ({model:'q:4b',message:{role:'assistant',...message},done:false})
const done = {done:true,done_reason:'stop',prompt_eval_count:14,eval_count:7}
async function receive(frames, request=req, sink=[]) {
  const bytes = Buffer.from(frames.map(f=>typeof f==='string'?f:JSON.stringify(f)).join('\r\n'))
  let i=0
  const body = new ReadableStream({pull(controller) {
    if (i === bytes.length) controller.close()
    else controller.enqueue(bytes.subarray(i,i+=1))
  }})
  for await (const chunk of ollamaChat(new Response(body),request)) sink.push(chunk)
  return sink
}
const full = [frame({thinking:'test'}),frame({content:'🟢检查'}),frame({tool_calls:[call('a')]}),
  frame({tool_calls:[call('b')]}),done]
const chunks = await receive(full)
const last = chunks.at(-1)
assert.equal(chunks[1].choices[0].delta.content,'🟢检查')
assert.equal(last.choices[0].finish_reason,'tool_calls')
assert.deepEqual(last.usage,{prompt_tokens:14,completion_tokens:7,total_tokens:21})
assert.deepEqual(chunks.flatMap(f=>f.choices[0].delta.tool_calls?.map(c=>c.index)??[]),[0,1])
const plain = (await receive(full,{...req,stream:false}))[0].choices[0]
assert.equal(plain.message.content,'🟢检查')
assert.equal(plain.message.tool_calls.length,2)
assert.equal(plain.message.reasoning_content,'test')
const truncated = await receive([full[1],{...done,done_reason:'length'}])
assert.equal(truncated.at(-1).choices[0].finish_reason,'length')
for (const suffix of [
  [],['invalid'],[{error:'private'}],[{done:true}],[{...done,done_reason:'length'}],
  [frame({tool_calls:[{function:{name:'read_file',arguments:{path:'file',end:-1}}}]}),done],
  [frame({tool_calls:[{function:{name:'unknown',arguments:{}}}]}),done],
]) {
  const sent=[]
  await assert.rejects(receive([full[1],full[2],...suffix],req,sent))
  assert.equal(sent.some(f=>f.choices[0].delta.tool_calls),false)
}
for (const protocol of ['ollama','chat','responses','anthropic','gemini']) {
  const p={...row,protocol}
  const body=probeRequest(p,true)
  assert.match(JSON.stringify(body),/probe_connection/)
  const name='probe_connection', input={value:37},args=JSON.stringify(input)
  const v={
    choices:[{finish_reason:'tool_calls',message:{tool_calls:[{function:{name,arguments:args}}]}}],
    status:'completed',output:[{type:'function_call',name,arguments:args}],
    content:[{type:'tool_use',name,input}],stop_reason:'tool_use',
    candidates:[{finishReason:'STOP',content:{parts:[{functionCall:{name,args:input}}]}}],
    model:'test-4b'
  }
  assert.equal(inspectProbe(p,v,true),'test-4b')
  assert.throws(()=>inspectProbe(p,JSON.parse(JSON.stringify(v).replaceAll('37','38')),true))
  assert.throws(()=>inspectProbe(p,v,false))
  assert.throws(()=>inspectProbe(p,{choices:[{message:{}}]},false))
}
console.log('PASS native Ollama history, limits, UTF-8 deltas, call integrity and five tool probes')
