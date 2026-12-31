// Explicit opt-in. Pass a Qwen3 chat GGUF or Qwen3.5 dense GGUF and set
// ASCEND_DEVICE to the exact OpenVINO target reported by serve.mjs --list.
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const device=process.env.ASCEND_DEVICE
assert.match(device??'',/^OV(?:NPU|GPU|CPU)(?:\.[0-9]+)?$/)
const profile=await readModelProfile(resolve(process.argv[2]||process.env.ASCEND_GGUF))
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME||'runtime')
const state=await mkdtemp(join(tmpdir(),'ascend-openvino-'))
const core=new AscendCore(runtime,state,()=>{})
try{
  await assert.rejects(core.start(profile,'openvino',2048),/explicit OpenVINO device/)
  const started=performance.now()
  const model=await core.start({...profile,device},'openvino',2048)
  assert.equal(model.tuning.device,device)
  assert.equal(model.tuning.backend,'openvino')
  assert.equal(model.tuning.lookahead,0)
  assert.ok(model.tuning.layers>0)
  console.log('ready',device,Math.round(performance.now()-started))
  const ask=(content,options={},signal=AbortSignal.timeout(300000))=>
    fetch(model.endpoint+'/v1/chat/completions',{method:'POST',signal,
      headers:{'content-type':'application/json'},body:JSON.stringify({
        messages:[{role:'user',content}],temperature:0,max_tokens:192,...options
      })})
  const check=async(content,key)=>{
    const start=performance.now()
    const reply=await ask(content)
    const {choices,timings:t,error}=await reply.json()
    assert.ok(reply.ok,error?.message)
    assert.equal(choices[0].finish_reason,'stop')
    const answer=choices[0].message.content
    assert.equal(answer.match(/\d+/g)?.at(-1),String(key))
    if(profile.architecture==='qwen35')assert.equal(answer.trim(),String(key))
    const target=device.slice(2)
    assert.ok(t.openvino_device===target||t.openvino_device.startsWith(target+'.'))
    assert.ok(t.openvino_calls>=t.predicted_n&&t.predicted_n>0)
    assert.equal(t.cache_n,0)
    assert.equal(t.lookup_max,0)
    console.log(JSON.stringify({device:t.openvino_device,calls:t.openvino_calls,
      input:t.prompt_n,output:t.predicted_n,ms:Math.round(performance.now()-start),
      prompt_ms:Math.round(t.prompt_ms),predicted_ms:Math.round(t.predicted_ms),answer:key}))
  }
  await check('What is 31+48? Reply only with the number.',79)
  const stop=new AbortController()
  const stream=await ask('Count from 1 to 120 and write each number in English.',{stream:true},
    AbortSignal.any([stop.signal,AbortSignal.timeout(300000)]))
  assert.ok(stream.ok)
  const reader=stream.body.getReader()
  let content=''
  while(!/"content":"[^"]/.test(content)){
    const {done,value}=await reader.read()
    assert.ok(!done)
    content+=Buffer.from(value).toString()
  }
  assert.doesNotMatch(content,/\[DONE\]/)
  stop.abort()
  await reader.cancel().catch(()=>{})
  await check('用中文回答：三乘以七等于多少？只输出阿拉伯数字。',21)
  await check('What is 549 - 141? Just give the resulting number.',408)
  console.log('PASS OpenVINO completed on',device,'with stream interruption and reuse')
}finally{
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:3})
}
