import assert from 'node:assert/strict'
import {chatFrames,validatedChat} from '../../src/models/chat-stream.mjs'

const tool = {type:'function',function:{name:'read_file',parameters:{type:'object',
  properties:{path:{type:'string'},end:{type:'integer',minimum:1}},required:['path']}}}
const body = {tools:[tool]}
const fragment=(index,args,id,name='')=>({index,id,type:'function',function:{name,arguments:args}})
const delta=(delta,finish_reason=null)=>JSON.stringify({id:'turn',choices:[{index:0,delta,finish_reason}]})
const calls=(...tool_calls)=>delta({tool_calls})
const first=calls(fragment(0,'{"path":"a"}','first','read_file'))
const complete=delta({},'tool_calls')
const text=delta({content:'📋 读取两份文档'})
const done='[DONE]'
const ok=[text,calls(fragment(1,'{"pa','second','read_')),first,calls(fragment(1,'th":"b"}',undefined,'file')),
  complete,JSON.stringify({choices:[],usage:{prompt_tokens:18}}),done]

async function receive(values,frames=[],step=1) {
  const bytes=Buffer.from(': ping\r\n\r\n'+values.map(v=>'data: '+v+'\r\n\r\n').join(''))
  let i=0
  const res=new Response(new ReadableStream({pull(out){
    if(i>=bytes.length)out.close()
    else out.enqueue(bytes.subarray(i,i+=step))
  }}))
  for await (const frame of chatFrames(res,body,()=>{}))frames.push(frame)
  return frames
}
const tools=frames=>frames.flatMap(f=>f.choices[0]?.delta?.tool_calls??[])
for(const size of [1,7,256,8192]) {
  const frames=await receive(ok,[],size)
  assert.equal(frames[0].choices[0].delta.content,'📋 读取两份文档')
  assert.deepEqual(tools(frames).map(c=>[c.index,c.id,c.function.name,JSON.parse(c.function.arguments).path]),
    [[0,'first','read_file','a'],[1,'second','read_file','b']])
  assert.equal(frames.at(-2).choices[0].finish_reason,'tool_calls')
  assert.equal(frames.at(-1).usage.prompt_tokens,18)
}
const second=(args,id='second',idx=1)=>calls(fragment(idx,args,id,'read_file'))
for(const suffix of [
  [],[done],[delta({},'stop'),done],[delta({},'length'),done],
  [second('{"path":"b"'),complete,done],
  [second('{"path":"b","p\\u0061th":"wrong"}'),complete,done],
  [second('{"path":"b","end":-1}'),complete,done],
  [second('{"path":"b"}','first'),complete,done],
  [second('{"path":"b"}','other',2),complete,done],
  [second('{"path":"b"}','other',0),complete,done],
  ['{"error":{"message":"fail"}}',done],
  ['not-json',complete,done],[complete,second('{}'),done],
]) {
  const emitted=[]
  await assert.rejects(receive([text,first,...suffix],emitted))
  assert.equal(tools(emitted).length,0,'Partial calls must stay private')
}
assert.equal((await receive([text,delta({},'length'),done])).at(-1).choices[0].finish_reason,'length')
await assert.rejects(receive([text]))
const value=(args,finish_reason='tool_calls')=>({choices:[{message:{role:'assistant',tool_calls:[
  fragment(0,args,'a','read_file')]},finish_reason}]})
assert.throws(()=>validatedChat(value('{"path":"a"'),body))
assert.throws(()=>validatedChat(value('{"path":"a","path":"b"}'),body))
assert.throws(()=>validatedChat(value('{"path":"a"}','length'),body))
assert.throws(()=>validatedChat(value('{"path":"a"}'),{...body,tool_choice:'none'}))
assert.equal(validatedChat(value('{"path":"a"}'),body).choices[0].message.tool_calls.length,1)
console.log('PASS fragmented and interleaved Chat calls, duplicate keys, truncation, no premature tool delta')
