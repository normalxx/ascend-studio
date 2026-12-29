import assert from 'node:assert/strict'
import {responseFrames,jsonResponseFrames} from '../../src/models/response-stream.mjs'
import {ProtocolError} from '../../src/models/strict-json.mjs'

const def={type:'function',name:'read_file',parameters:{type:'object',properties:{
  path:{type:'string',minLength:1},end:{type:'integer',minimum:1},
},required:['path'],additionalProperties:false}}
const body={stream:true,tools:[def]}
const item=(i,path)=>({type:'function_call',name:def.name,id:'fc_'+i,call_id:'call_'+i,
  arguments:JSON.stringify({path}),status:'completed'})
const a=item(1,'甲.txt'),b=item(2,'b')
const added=(it,index)=>({type:'response.output_item.added',output_index:index,
  item:{...it,status:'in_progress',arguments:''}})
const part=(it,index,delta)=>({type:'response.function_call_arguments.delta',
  output_index:index,item_id:it.id,delta})
const finished=(it,index)=>({type:'response.function_call_arguments.done',
  output_index:index,item_id:it.id,arguments:it.arguments})
const done=(item,index)=>({type:'response.output_item.done',output_index:index,item})
const end=(output,status='completed')=>({type:'response.'+status,response:{id:'resp',
  object:'response',status,output,...(status==='incomplete'?{incomplete_details:{reason:'max_output_tokens'}}:{})}})
const calls=[added(a,0),added(b,1),part(a,0,'{"pa'),part(b,1,b.arguments),
  finished(b,1),done(b,1),part(a,0,a.arguments.slice(4)),finished(a,0),done(a,0)]
const encode=(v,sep='\n')=>typeof v==='string'?v:
  'event: '+v.type+sep+'data: '+JSON.stringify(v)+sep+sep
function stream(frames,sep,width=7){
  const bytes=Buffer.from(frames.map(v=>encode(v,sep)).join(''))
  return new Response(new ReadableStream({start(c){
    for(let i=0;i<bytes.length;i+=width)c.enqueue(bytes.subarray(i,i+width))
    c.close()
  }}))
}
async function drain(frames,options=body,sep='\n',width){
  return Array.fromAsync(responseFrames(stream(frames,sep,width),options,()=>{}))
}
for(const sep of ['\r','\n','\r\n'])for(const width of [1,2,177,65536]){
  const out=await drain([...calls,end([a,b])],body,sep,width)
  assert.deepEqual(out.filter(f=>f.type==='response.output_item.done').map(f=>f.item),[a,b])
  assert.deepEqual(out.map(f=>f.sequence_number),out.map((_,i)=>i))
  assert.equal(out.at(-1).type,'response.completed')
}
const asJson=await drain([...calls,end([a,b])],{...body,stream:false})
assert.deepEqual(asJson,[end([a,b]).response])
const validated=Array.from(jsonResponseFrames(end([a,b]).response,body))
assert.equal(validated[0].type,'response.created')
assert.deepEqual(validated.at(-1).response.output,[a,b])
const text={type:'message',id:'msg',role:'assistant',content:[{type:'output_text',text:'OK'}]}
const partial=end([text],'incomplete')
const textFrames=await drain([partial])
assert.equal(textFrames.find(f=>f.type==='response.output_text.delta').delta,'OK')
assert.equal(textFrames.at(-1).type,'response.incomplete')
console.log('PASS interleaved Responses batches, reverse completion, byte boundaries, JSON and text truncation')

async function reject(frames,options=body){
  const seen=[]
  await assert.rejects(async()=>{
    for await(const f of responseFrames(stream(frames),options,()=>{}))seen.push(f)
  },ProtocolError)
  assert.equal(seen.some(f=>f.item?.type==='function_call'||f.type.includes('function_call')||
    f.response?.output?.some(it=>it.type==='function_call')),false)
}
for(const frames of [
  calls,[...calls,'data: [DONE]\n\n'],[...calls,end([a,b],'incomplete')],
  [...calls,end([a])],[...calls,end([b,a])],[...calls,end([a,{...b,call_id:a.call_id}])],
  [...calls.slice(0,-1),end([a,b])],[...calls,done(b,1),end([a,b])],
  [...calls,end([a,{...b,arguments:a.arguments}])],
  [added(a,0),part(a,0,'{"path":'),done(a,0),end([a])],
  [added(a,0),part(b,0,b.arguments),done(a,0),end([a])],
  [added(a,0),added(a,0),done(a,0),end([a])],
  [added(a,1),done(a,1),end([a])],
  [added(a,0),done(a,0),end([a,b])],
  [{...added(a,0),sequence_number:1},{...done(a,0),sequence_number:1},end([a])],
  [added(a,0),finished(a,0),part(a,0,' '),done(a,0),end([a])],
  [{type:'response.created',response:{id:'another'}},...calls,end([a,b])],
  [{type:'response.created',response:{id:'resp',output:[a]}},end([a,b])],
  [{type:'response.failed',response:{status:'failed',output:[a]}}],
  ['event: response.completed\ndata: '+JSON.stringify(added(a,0))+'\n\n'],
  ['data: {"type":"response.completed","type":"response.incomplete"}\n\n'],
  ['data: {"type":invalid}\n\n'],[': keep-alive\n\n'],
  [{...end([a]),type:'response.incomplete'}],
])await reject(frames)
for(const bad of [
  {arguments:'{"path":"bad"'},{arguments:'{}'},
  {arguments:'{"path":"1","p\\u0061th":"2"}'},
  {arguments:'{"path":"a","end":-1}'},{arguments:'{"path":"1","x":true}'},
  {arguments:{}},{status:'incomplete'},{type:'custom_tool_call'},
  {call_id:a.call_id},{id:a.id},{id:''},{namespace:'unexpected'},{name:'write_file'},
]){
  const value=end([a,{...b,...bad}])
  await reject([value])
  assert.throws(()=>Array.from(jsonResponseFrames(value.response,body)),ProtocolError)
}
for(const opts of [{parallel_tool_calls:false},{tools:[]},{tools:[def,def]},
  {tool_choice:'none'},{tool_choice:{type:'function',name:'other'}}])
  await reject([...calls,end([a,b])],{...body,...opts})
console.log('PASS partial, duplicate, undeclared and inconsistent calls rejected before SDK handoff')

const startText={type:'response.output_item.added',output_index:0,item:{...text,content:[],status:'in_progress'}}
const line=delta=>({type:'response.output_text.delta',output_index:0,content_index:0,item_id:'msg',delta})
for(const frames of [
  [startText,done(text,0),partial],
  [startText,line('O'),done(text,0),partial],
  [startText,line('O'),partial],
  [startText,line('O'),{...line(''),type:'response.output_text.done',text:'OK'},done(text,0),partial],
  [startText,line('OK'),done(text,0),partial],
]){
  const stream=await drain(frames)
  assert.equal(stream.filter(f=>f.type==='response.output_text.delta').map(f=>f.delta).join(''),'OK')
  assert.equal(stream.at(-1).type,'response.incomplete')
}
await reject([startText,line('X'),done(text,0),partial])
await reject([startText,line('O'),{...line('K'),item_id:'other'},partial])
await reject([startText,done(text,0),end([{...text,content:[]},a])])
await reject([startText,line('OK'),done(text,0),line('OK'),partial])
console.log('PASS Responses missing suffix repair, aggregate-only text, substitution and duplicate deltas')
