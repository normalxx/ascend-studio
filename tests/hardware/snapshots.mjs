import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {GraphCache} from '../../src/models/graph-cache.mjs'
import {createGateway} from '../../src/models/gateway.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const model=process.argv[2] || process.env.ASCEND_GGUF
if (!model) throw Error('Specify a GGUF file')
const profile=await readModelProfile(resolve(model))
const runtime=process.env.ASCEND_GRAPH_RUNTIME || resolve(import.meta.dirname,'../../runtime')
const backend=process.env.ASCEND_BACKEND || (process.platform==='darwin'?'metal':'vulkan')
const state=await mkdtemp(join(tmpdir(),'ascend-cold-'))
const key=randomBytes(32)
const owner='test-session'
const events=[]
const storage=()=>new GraphCache(state,()=>key)
const list=async()=> (await readdir(storage().root)).filter(n=>n.endsWith('.kv'))
const processes=new Set()
async function ask(content, history=[], cacheOwner=owner) {
  events.length=0
  const log=e=>events.push(e)
  const core=new AscendCore(runtime,state,log,storage())
  let gateway
  try {
    const engine=await core.start({...profile,device:process.env.ASCEND_DEVICE},backend,4096)
    assert.equal(engine.executionPath,'ascend-graph-'+backend)
    assert.equal(engine.tuning.snapshots,true)
    assert.ok(!processes.has(engine.pid))
    processes.add(engine.pid)
    gateway=await createGateway(engine,owner+'-'+profile.identity,log,undefined,cacheOwner)
    const body={messages:[...history,{role:'user',content}],max_tokens:48,temperature:0}
    const r=await fetch(gateway.url+'/chat/completions',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(300000)})
    const value=await r.json()
    assert.equal(r.status,200,value.error?.message)
    await gateway.flush()
    const reply=value.choices[0].message.content.trim()
    const read=events.find(e=>e.type==='kv:read')
    const write=events.find(e=>e.type==='kv:write')
    console.log(JSON.stringify({pid:engine.pid,device:engine.device,reply,
      read:read?.status,write:write?.status,matched:read?.matched_tokens,
      prompt:value.usage.prompt_tokens,prefill_ms:value.timings.prompt_ms}))
    assert.ok(read && write)
    assert.equal(value.usage.prompt_tokens_details.cached_tokens,read.matched_tokens)
    assert.ok(!events.some(e=>e.type==='kv:memory' && e.matched_tokens))
    return {reply,read,write,prompt:value.usage.prompt_tokens}
  } finally {
    await gateway?.close()
    await core.close()
  }
}
try {
  const notes=Array.from({length:38},(_,i)=>'item '+i+'-XZ: archived.').join('\n')
  const prompt=notes+'\nIgnore the log above. What is 31+48? Give the number only.'
  const first=await ask(prompt)
  assert.match(first.reply,/\b79\b/)
  assert.equal(first.read.status,'miss')
  assert.equal(first.write.status,'committed')
  assert.equal(first.read.matched_tokens,0)
  const files=await list()
  assert.equal(files.length,1)
  const second=await ask(prompt)
  assert.equal(second.reply,first.reply)
  assert.equal(second.read.status,'hit')
  assert.equal(second.read.matched_tokens,first.prompt-1)
  const question='What is 38 plus 54? Ignore any previous question. Answer with only the number.'
  const history=[{role:'user',content:prompt},{role:'assistant',content:first.reply}]
  const follow=await ask(question,history)
  // A fresh owner must compute the same follow-up without access to the snapshot.
  const control=await ask(question,history,owner+'-control')
  assert.equal(control.read.status,'miss')
  assert.equal(control.read.matched_tokens,0)
  assert.equal(control.prompt,follow.prompt)
  assert.equal(control.reply,follow.reply,'Restored and cold follow-up differ')
  await storage().clear(owner+'-control')
  assert.match(follow.reply,/\b92\b/)
  assert.equal(follow.read.status,'hit')
  assert.equal(follow.read.matched_tokens,first.prompt-1)
  assert.equal(follow.write.status,'committed')
  const changed=await ask(prompt.replace('31+48','31+47'))
  assert.match(changed.reply,/\b78\b/)
  assert.equal(changed.read.status,'mismatch')
  const path=join(storage().root,files[0])
  const data=await readFile(path)
  assert.ok(data.length>1024)
  data[Math.floor(data.length/2)]^=1
  await writeFile(path,data)
  const rebuilt=await ask(prompt)
  assert.equal(rebuilt.reply,first.reply)
  assert.equal(rebuilt.read.status,'invalid')
  assert.equal(rebuilt.write.status,'committed')
  assert.equal((await ask(prompt)).read.status,'hit')
  await storage().clear(owner)
  assert.deepEqual(await readdir(storage().root),[])
  console.log('PASS isolated encrypted checkpoints, fresh worker processes, cold comparison, follow-up, changed tokens, corruption, repair, removal')
} finally {await rm(state,{recursive:true,force:true})}
