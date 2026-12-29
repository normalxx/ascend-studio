import assert from 'node:assert/strict'
import {messageJson,messageFrames,generateJson,generateFrames} from '../../src/models/native-frames.mjs'
import {jsonChatFrames} from '../../src/models/chat-stream.mjs'
import {ProtocolError} from '../../src/models/strict-json.mjs'

const schema={type:'object',required:['path'],properties:{path:{type:'string',minLength:1}},
  additionalProperties:false}
const name='read_file'
const anthropic={stream:true,tools:[{name,input_schema:schema}]}
const gemini={tools:[{functionDeclarations:[{name,parametersJsonSchema:schema}]}]}
const chat={stream:true,tools:[{type:'function',function:{name,parameters:schema}}]}
const calls=['apple','pear'].map((id,i)=>({id,name,input:{path:id+'文本'+i},type:'tool_use'}))
const m={type:'message',content:calls,stop_reason:'tool_use'}
const g={candidates:[{content:{parts:calls.map(({id,name,input:args})=>({functionCall:{id,name,args}}))},finishReason:'STOP'}]}
const chatCalls=calls.map(({id,name,input})=>({type:'function',id,function:{name,arguments:JSON.stringify(input)}}))
const chatChoice=(tool_calls=chatCalls)=>({choices:[{finish_reason:'tool_calls',message:{role:'assistant',tool_calls}}]})
function stream(values){
  const bytes=Buffer.from(': comment\r\n\r\n'+values.map(v=>'data: '+JSON.stringify(v)+'\r\n\r\n').join(''))
  let i=0
  return new Response(new ReadableStream({pull(c){
    if(i<bytes.length)c.enqueue(bytes.subarray(i,++i))
    else c.close()
  }}))
}
const original=[...messageJson(m,anthropic)]
let first=0
assert.deepEqual(await Array.fromAsync(messageFrames(stream(original),anthropic,()=>first++)),original)
assert.ok(first>0)
assert.deepEqual([...messageJson(m,{...anthropic,stream:false})],[m])
assert.deepEqual([...generateJson(g,gemini)],[g])
assert.deepEqual(await Array.fromAsync(generateFrames(stream([g]),gemini,()=>{})),[g])
assert.deepEqual([...jsonChatFrames(chatChoice(),chat)].flatMap(f=>f.choices[0].delta.tool_calls??[])
  .map(({index,...rest})=>rest),chatCalls)
const reply={choices:[{message:{role:'assistant',content:'ok',tool_calls:null},finish_reason:'stop'}]}
assert.equal([...jsonChatFrames(reply,chat)][0].choices[0].delta.content,'ok')
console.log('PASS mixed UTF-8 byte boundaries, JSON calls, SDK-compatible fallback and usage')

for(const tool_choice of [{type:'none'},{type:'tool',name:'write_file'},{type:'auto',disable_parallel_tool_use:true}])
  assert.throws(()=>[...messageJson(m,{...anthropic,tool_choice})],ProtocolError)
for(const cfg of [{mode:'NONE'},{mode:'ANY',allowedFunctionNames:['write_file']}])
  assert.throws(()=>[...generateJson(g,{...gemini,toolConfig:{functionCallingConfig:cfg}})],ProtocolError)
for(const options of [{tool_choice:'none'},{parallel_tool_calls:false},{tool_choice:{type:'function',function:{name:'x'}}}])
  assert.throws(()=>[...jsonChatFrames(chatChoice(),{...chat,...options})],ProtocolError)
assert.throws(()=>[...jsonChatFrames(chatChoice(chatCalls.map(t=>({...t,index:0}))),chat)],ProtocolError)
for(const arg of [null,undefined,[],false,{},'{}',{path:''},{path:'x',extra:1}]){
  const content=[calls[0],{...calls[1],input:arg}]
  assert.throws(()=>[...messageJson({...m,content},anthropic)],ProtocolError)
  const invalid=structuredClone(g)
  invalid.candidates[0].content.parts[1].functionCall.args=arg
  assert.throws(()=>[...generateJson(invalid,gemini)],ProtocolError)
}
const [start,open,json,close]=original
for(const frames of [
  original.slice(0,-1),[start,open,open],[start,open,close],
  [start,open,{...json,index:4},close],[start,open,{type:'message_stop'}],
  [start,open,{type:'error',error:{message:'secret'}}],
  [start,open,json,close,{type:'message_delta',delta:{stop_reason:'max_tokens'}},{type:'message_stop'}],
]){
  const seen=[]
  await assert.rejects(async()=>{
    for await(const value of messageFrames(stream(frames),anthropic,()=>{}))seen.push(value)
  },ProtocolError)
  assert.deepEqual(seen,[start])
}
for(const frames of [[g,g],[g,{error:{message:'private'}}],
  [{candidates:g.candidates.concat(g.candidates)}],[{promptFeedback:{blockReason:'SAFETY'}}]]){
  const seen=[]
  await assert.rejects(async()=>{
    for await(const value of generateFrames(stream(frames),gemini,()=>{}))seen.push(value)
  },ProtocolError)
  assert.equal(seen.length,0)
}
console.log('PASS undeclared and forbidden tool sets, single-only batches, shape and stream failures')
