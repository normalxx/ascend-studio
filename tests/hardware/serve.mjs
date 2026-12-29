// Run with a real local GGUF. No signed-in account or external listener.
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const file=process.argv[2]??process.env.ASCEND_GGUF
if(!file)throw Error('Expected a GGUF')
const args=['--model',file,'--backend',process.env.ASCEND_BACKEND??'cpu','--context','4096']
if(process.env.ASCEND_DEVICE)args.push('--device',process.env.ASCEND_DEVICE)
const child=fork(join('scripts','serve.mjs'),args,{silent:true})
const exit=once(child,'exit')
const timeout=setTimeout(()=>child.kill(),150000)
child.stderr.pipe(process.stderr)
try{
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const line=await Promise.race([once(lines,'line').then(([value])=>value),exit.then(()=>{throw Error('Exited before ready')})])
  const {type,baseURL,model,route,device,layers}=JSON.parse(line)
  assert.equal(type,'ready')
  assert.match(baseURL,/^http:\/\/127\.0\.0\.1:\d+\/v1$/)
  assert.equal((await (await fetch(baseURL+'/models')).json()).data[0].id,model)
  const post=(path,body)=>fetch(baseURL+path,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({model,temperature:0,...body}),signal:AbortSignal.timeout(45000)})
  const input='What is 31+48? Give the number only.'
  const chat=await (await post('/chat/completions',{messages:[{role:'user',content:input}],max_tokens:96})).json()
  const response=await (await post('/responses',{input,max_output_tokens:96})).json()
  assert.match(chat.choices[0].message.content,/\b79\b/)
  assert.equal(response.status,'completed')
  assert.match(response.output[0].content[0].text,/\b79\b/)
  assert.equal((await fetch(baseURL+'/models',{headers:{origin:'https://example.invalid'}})).status,403)
  child.disconnect()
  assert.equal((await exit)[0],0)
  await assert.rejects(fetch(baseURL+'/models',{signal:AbortSignal.timeout(2000)}))
  console.log('PASS loopback list, Chat, Responses, origin rejection and shutdown',route,device,layers)
}finally{
  clearTimeout(timeout)
  if(child.connected)child.disconnect()
  if(child.exitCode===null)child.kill()
}
