// Verify the compiled worker with a real tokenizer. Fill all but one slot
// without supplying a pre-tokenized prompt or cutting the request text.
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import assert from 'node:assert/strict'

const file=process.argv[2]??process.env.ASCEND_GGUF
if(!file)throw Error('Expected a GGUF')
const context=2048
const args=['--model',file,'--backend',process.env.ASCEND_BACKEND??'cpu','--context',String(context)]
if(process.env.ASCEND_DEVICE)args.push('--device',process.env.ASCEND_DEVICE)
if(process.env.ASCEND_TEST_RUNTIME)args.push('--runtime',process.env.ASCEND_TEST_RUNTIME)
const child=fork(join('scripts','serve.mjs'),args,{silent:true})
const exit=once(child,'exit')
const timer=setTimeout(()=>child.kill(),340000)
child.stderr.pipe(process.stderr)
try{
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const ready=JSON.parse(await Promise.race([once(lines,'line').then(([value])=>value),
    exit.then(()=>{throw Error('Exited before ready')})]))
  const {baseURL,route,device,model}=ready
  assert.match(route,/^ascend-graph-/)
  assert.equal(ready.context,context)
  const call=(path,body)=>fetch(new URL(path,baseURL),{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({model,temperature:0,...body}),
    signal:AbortSignal.timeout(120000)})
  const json=async(path,body)=>{
    const response=await call(path,body)
    const data=await response.json()
    assert.equal(response.status,200,JSON.stringify(data.error))
    return data
  }
  const path='/v1/responses',chat='/v1/chat/completions'
  const prompt_cache_key='test-window-local-only'
  const prompt=n=>'Ignore the following padding.'+' x'.repeat(n)+'\nCount from 1 to 20. Give only the numbers.'
  const count=async n=>(await json('/apply-template',{input:prompt(n)})).ascend_token_count
  let n=context-1-await count(0)
  for(let i=0;i<3;++i){
    const delta=context-1-await count(n)
    if(!delta)break
    n+=delta
  }
  assert.equal(await count(n),context-1)
  const input=prompt(n)
  const a=await json(path,{input,prompt_cache_key})
  assert.equal(a.status,'incomplete')
  assert.equal(a.usage.input_tokens,context-1)
  assert.equal(a.usage.output_tokens,1)
  assert.equal(a.usage.input_tokens_details.cached_tokens,0)
  assert.equal(a.incomplete_details.reason,'max_output_tokens')
  const b=await json(chat,{messages:[{role:'user',content:input}],prompt_cache_key,max_tokens:131072})
  assert.equal(b.choices[0].finish_reason,'length')
  assert.equal(b.usage.prompt_tokens,context-1)
  assert.equal(b.usage.completion_tokens,1)
  assert.equal(b.usage.prompt_tokens_details.cached_tokens,context-2)
  for(const extra of [1,6]){
    const response=await call(path,{input:prompt(n+extra)})
    assert.equal(response.status,400)
    assert.match((await response.json()).error.message,/context length/i)
  }
  const ordinary='What is 31+48? Give only the number.'
  const c=await json(path,{input:ordinary,prompt_cache_key:'other',max_output_tokens:4096})
  assert.equal(c.status,'completed')
  assert.equal(c.usage.input_tokens_details.cached_tokens,0)
  assert.match(c.output[0].content[0].text,/\b79\b/)
  const d=await json(path,{input:ordinary})
  assert.equal(d.usage.input_tokens_details.cached_tokens,0)
  assert.equal(d.output[0].content[0].text,c.output[0].content[0].text)
  // Switch A -> B -> A -> B. B must start cold even for identical text.
  // A and B then recover only their own prompt state, never prior output.
  const text='Ignore the padding.'+' x'.repeat(521)+'\nWhat is 31+48? Answer with one number.'
  const query=(key,value=text)=>json(path,{input:value,prompt_cache_key:key,max_output_tokens:72})
  const first=await query('a')
  const other=await query('b')
  assert.equal(first.status,'completed')
  assert.match(first.output[0].content[0].text,/\b79\b/)
  assert.equal(other.timings.cache_n,0)
  const disabled=process.env.ASCEND_GRAPH_PREFIX_MIB==='0'
  for(const key of ['a','b']){
    const repeat=await query(key)
    assert.equal(repeat.output[0].content[0].text,first.output[0].content[0].text)
    assert.equal(repeat.timings.memory_n,disabled?0:first.usage.input_tokens-1)
    assert.equal(repeat.timings.cache_n,repeat.timings.memory_n)
    assert.equal(repeat.timings.disk_n,0)
    assert.ok(!repeat.kv_cache)
    console.log('key',key,'matched',repeat.timings.memory_n,'of',repeat.usage.input_tokens,
      'prompt_ms',Math.round(first.timings.prompt_ms),'->',Math.round(repeat.timings.prompt_ms))
  }
  const changed=await query('a',text.replace('31+48','11+31'))
  assert.equal(changed.timings.memory_n,0)
  assert.match(changed.output[0].content[0].text,/\b42\b/)
  await query(undefined,ordinary)
  assert.equal((await query('b')).timings.cache_n,0)
  child.disconnect()
  assert.equal((await exit)[0],0)
  console.log('PASS',route,device,'2047+1, cached 2046, full/oversized inputs rejected, retry and isolation')
}finally{
  clearTimeout(timer)
  if(child.connected)child.disconnect()
  if(child.exitCode===null)child.kill()
}
