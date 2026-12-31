import assert from 'node:assert/strict'
import { once } from 'node:events'
import { startLocalApi } from '../../src/models/qwen4-http.mjs'
import { createGateway } from '../../src/models/gateway.mjs'
import { parseToolCalls, chatPrompt } from '../../src/models/qwen4-chat.mjs'

const tools = [{type:'function', name:'list_files',parameters:{
  type:'object',properties:{path:{type:'string'}},additionalProperties:false,
 }}, {type:'function',name:'read_file',parameters:{
  type:'object',required:['path'],additionalProperties:false,
  properties:{path:{type:'string'}, start:{type:'integer',minimum:1}, end:{type:'integer',minimum:1}},
}}]
const call = path=>'<tool_call><function=list_files><parameter=path>'+path+'</parameter></function></tool_call>'
const good = call('docs')
const read = (start,end) => '<tool_call>'+JSON.stringify({
  name:'read_file',arguments:{path:'docs/sample.txt',start,end},
})+'</tool_call>'
const action=path=>'<invoke name="list_files">\n<parameter name="path">'+path+'</parameter>\n</invoke>'
const invocations='<function_calls>\n'+action('docs')+'\n'+action('src')+'\n</function_calls>'
const examples = [
  'Example:\n'+invocations, '    '+invocations, '> '+invocations,
  '~~~xml\n'+invocations+'\n~~~', invocations+good, good+invocations,
  invocations.replace('</parameter>',''),invocations.replace('src</parameter>','src</parameter><parameter name="path">dup</parameter>'),
  invocations.replace(action('src'),'<invoke name="read_file"></invoke>'),
  invocations.replace('list_files','missing'),invocations.slice(0,-4),
  '> 工具调用示例（不要执行）\n'+good,'示例：\n\n  \t'+good,
  '> quote\r\ncontinuation\r\n'+good,'- nested\n  '+good,
  '  \t'+good,good+'\n \t'+call('src'),
  read(0,4),read(-1,3),read(1,-1),read(1,0),read(3,2),good+read(1,0),
]
const incomplete = good+call('src').slice(0,-7)
const prefix = '说明：'
const example = '提示 `<tool_call>` 用于标记工具调用'
const worker = {
  context:8192,
  async generate({prompt,max}, {signal,onText}) {
    const test = prompt.text.split('<|im_start|>user\n').at(-1).split('<|im_end|>')[0]
    if (test==='crash'||test==='cancel') {
      onText('first chunk')
      await Promise.race([resume.promise,once(signal,'abort')])
      if (signal.aborted) cancelled.resolve(true)
      throw Error('simulated GPU stream failure')
    }
    const text = test==='limit' ? invocations : test==='truncated' ? incomplete : test==='ok' ? 'next turn' :
      test==='multi' ? prefix+good+'\n'+call('src') : test==='example' ? example : test
    for (let i=0;i<text.length;i+=max) onText(text.slice(i,i+max))
    return {text,finish_reason:['truncated','limit'].includes(test)?'length':'stop',
      timings:{prompt_n:20,predicted_n:4}}
  }
}
let resume, cancelled
const local = await startLocalApi(worker)
const gateway = await createGateway({...local,kvCapability:false},'review')
try {
  for (const route of ['chat/completions','responses']) {
    const chat = route.startsWith('chat')
    const send = (test,stream=true,max=1)=>fetch(gateway.url+'/'+route,{
      method:'POST',signal:AbortSignal.timeout(6000),headers:{'content-type':'application/json'},
      body:JSON.stringify({tools,stream,max_tokens:max,...(chat ?
        {messages:[{role:'user',content:test}]}:{input:test})}),
    })
    const frames = async response=>(await response.text()).split('\n').filter(l=>l.startsWith('data: {'))
      .map(l=>JSON.parse(l.slice(6)))
    const deltas = events=>events.map(e=>chat ? e.choices[0].delta.content :
      e.type==='response.output_text.delta' ? e.delta : '').join('')
    for (const test of ['crash','cancel']) {
      resume = Promise.withResolvers()
      cancelled = Promise.withResolvers()
      const reader = (await send(test)).body.getReader()
      const first = await reader.read()
      assert(!first.done)
      if (test==='crash') {
        resume.resolve()
        await assert.rejects(async()=>{while (!(await reader.read()).done) {}},/terminated|socket|closed|fetch failed/i)
      } else {
        await reader.cancel()
        await Promise.race([cancelled.promise,new Promise((_,reject)=>{
          setTimeout(()=>reject(Error('Cancellation did not reach worker')),3000).unref()
        })])
        resume.resolve()
      }
      assert.equal(deltas(await frames(await send('ok'))),'next turn')
    }
    for (const sample of [...examples,'example','正文 <tool_call> 后面还有文本','前缀 <tool_c','```xml\n'+good+'\n```']) {
      const raw = await (await send(sample,false)).json()
      const expected = chat ? raw.choices[0].message.content : raw.output[0].content[0].text
      assert.equal(expected,sample==='example'?example:sample)
      assert.doesNotMatch(JSON.stringify(raw),/"tool_calls"|"function_call"/)
      for (const width of [1,4,11,64,256]) {
        const events = await frames(await send(sample,true,width))
        assert.equal(deltas(events),expected)
        assert.doesNotMatch(JSON.stringify(events),/"tool_calls"|"function_call"|function_call_arguments/)
      }
    }
    for (const stream of [true,false]) for(const form of ['classic','invoke']){
      const res = await send(form==='classic'?'truncated':'limit',stream)
      const events = stream ? await frames(res) : [await res.json()]
      const last = stream && !chat ? events.at(-1).response : events.at(-1)
      if (chat) assert.equal(last.choices[0].finish_reason,'length')
      else {
        assert.equal(last.status,'incomplete')
        assert.equal(last.incomplete_details.reason,'max_output_tokens')
      }
      assert.doesNotMatch(JSON.stringify(events),/"tool_calls"|"function_call"|function_call_arguments/)
      const multi = await send(form==='classic'?'multi':invocations,stream)
      const batch = stream ? await frames(multi) : [await multi.json()]
      const outputs = chat ? batch.flatMap(e=>(e.choices[0].delta??e.choices[0].message).tool_calls??[]) :
        (stream ? batch.at(-1).response : batch[0]).output.filter(i=>i.type==='function_call')
      assert.deepEqual(outputs.map(i=>JSON.parse((i.function??i).arguments).path),['docs','src'])
      if (stream) assert.equal(deltas(batch),form==='classic'?prefix:'')
    }
  }
} finally {await gateway.close(); local.close()}

const bad = [
  good.replace('</parameter>',''),good.replace('</function>',''),incomplete,good+' stray text',
  good.replace('</function>','<parameter=path>extra</parameter></function>'),
  good.replace('<parameter=path>','stray<parameter=path>'),good.replace('path','other'),
  good.replace('list_files','unknown'), '`'+good+'`','~~~xml\n'+good+'\n~~~',
  '```xml\n'+good+'\n```','    '+good,'> '+good,good+'<tool_call>',
  '<tool_call>{"name":"list_files","arguments":{"path":"a","path":"b"}}</tool_call>',
]
for (const text of bad) assert.deepEqual(parseToolCalls(text,tools),[],text)
assert.equal(parseToolCalls(read(1,1),tools).length,1)
assert.equal(parseToolCalls(read(1,4)+read(4,4),tools).length,2)
const bounded = [{name:'set',parameters:{type:'object',properties:{
  n:{type:'number',minimum:0,maximum:10},x:{type:'number',exclusiveMinimum:0,exclusiveMaximum:10},
}}}]
const set = (n,x)=>parseToolCalls('<tool_call>'+JSON.stringify({name:'set',arguments:{n,x}})+'</tool_call>',bounded)
assert.equal(set(0,1).length,1)
assert.equal(set(10,9).length,1)
for (const pair of [[-1,5],[11,5],[8,0],[8,10]]) assert.equal(set(...pair).length,0)
const required = [{...tools[0],parameters:{...tools[0].parameters,required:['path']}}]
assert.deepEqual(parseToolCalls('<tool_call><function=list_files></function></tool_call>',required),[])
assert.equal(parseToolCalls(good+call('src'),required).length,2)
for (const input of [
  [{type:'function_call',call_id:'a',name:'list_files',arguments:'{"path":"docs"}'},
   {type:'function_call',call_id:'b',name:'list_files',arguments:'{"path":"src"}'},
   {type:'function_call_output',call_id:'b',output:'SECOND'},
   {type:'function_call_output',call_id:'a',output:'FIRST'}],
  [{role:'assistant',tool_calls:['a','b'].map(id=>({id,function:{name:'list_files',arguments:'{}'}}))},
   {role:'tool',tool_call_id:'b',content:'SECOND'},{role:'tool',tool_call_id:'a',content:'FIRST'}],
]) {
  const {text} = chatPrompt({input,tools})
  assert(text.includes('FIRST') && text.indexOf('FIRST')<text.indexOf('SECOND'))
}
console.log('PASS disconnect, abort, recovery, text chunks, truncation, tool batches and result IDs')
