import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {apiRelay,normalize,listModels,check} from '../../src/models/connections.mjs'
import {member} from '../../src/agents/unified.mjs'
import {openStudio} from '../../src/agents/studio-agent.mjs'
import {rollback} from '../../src/core/project.mjs'

const dir = await mkdtemp(join(tmpdir(),'ascend-native-'))
const workspace = join(dir,'shop')
const file = join(workspace,'order.mjs')
await mkdir(workspace)
await writeFile(file,'export const total = rows => rows.length\n')
const requests = [], errors = []
const tool = (name,args) => ({function:{name,arguments:args}})
const toolEdit = tool('replace_text',{path:'order.mjs',from:'rows.length',to:'rows.reduce((n, r) => n + r.qty, 0)'})
let action='edit', contact=0
const server = createServer(async(req,res)=>{
  try {
    let raw=''
    for await(const c of req) raw += c
    const body = raw && JSON.parse(raw)
    requests.push(req.url)
    const json = v => res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(v))
    assert.equal(req.headers.authorization,'Bearer loopback-secret')
    assert.ok(!raw.includes('loopback-secret'))
    if(req.url==='/api/tags') return json({models:[{name:'local:4b'},{name:'local:4b'},{name:'bad id'}]})
    if(req.url==='/api/show'){
      assert.deepEqual(body,{model:'local:4b'})
      return json(action==='remote'?{remote_host:'cloud.invalid'}:{details:{family:'qwen'},capabilities:['tools']})
    }
    assert.equal(req.url,'/api/chat')
    contact++
    assert.equal(body.model,'local:4b')
    assert.equal(body.think,false)
    assert.equal(body.options.num_ctx,8192)
    assert.ok(body.options.num_predict>0 && body.options.num_predict<=512)
    assert.equal(body.max_tokens,undefined)
    assert.equal(body.store,undefined)
    assert.equal(body.kv_cache,undefined)
    const terminal = {model:'local:4b-snapshot',done:true,done_reason:'stop',prompt_eval_count:271,eval_count:21}
    if (!body.stream) {
      const message={role:'assistant',content:'OK'}
      if (body.tools) {
        assert.equal(body.tools[0].function.name,'probe_connection')
        message.content=''
        message.tool_calls=[tool('probe_connection',{value:action==='wrong'?21:37})]
      }
      return json({...terminal,message})
    }
    if(action==='hang') return
    res.writeHead(200,{'content-type':'application/x-ndjson'})
    const record = v => res.write(JSON.stringify(v)+'\n')
    const chunk = fields => record({model:'local:4b-snapshot',message:{role:'assistant',content:'',...fields},done:false})
    const result = body.messages.find(m=>m.role==='tool')
    if(action==='text') chunk({content:'ready'})
    else if (!result) {
      assert.ok(body.tools.find(t=>t.function.name==='replace_text'))
      chunk({tool_calls:[toolEdit]})
      if (action==='truncated') return res.end()
      if (action==='length') terminal.done_reason='length'
    } else {
      const assistant = body.messages.find(m=>m.tool_calls?.length)
      assert.deepEqual(assistant.tool_calls,[toolEdit])
      assert.equal(result.tool_name,'replace_text')
      assert.ok(result.content)
      chunk({content:'已修正'})
      chunk({content:'合计。'})
    }
    record(terminal)
    res.end()
  } catch(e) {
    errors.push(e)
    res.destroy()
  }
}).listen(0,'127.0.0.1')
await once(server,'listening')
const key = 'loopback-secret'
const row = normalize({protocol:'ollama',model:'local:4b',base:'http://127.0.0.1:'+server.address().port+'/api',
  max:512,context:8192})
const lane = member({id:'native',profile:row,key})
assert.equal(lane.protocol,'chat')
assert.equal(lane.local,true)
let relay
try {
  assert.deepEqual(await listModels(row,key),['local:4b'])
  assert.equal((await check(row,key)).served,'local:4b-snapshot')
  assert.equal((await check(row,key,true)).tools,true)
  action='wrong'
  await assert.rejects(check(row,key,true),/结构化/)
  const snapshot = contact
  action='remote'
  await assert.rejects(check(row,key),/云端/)
  assert.equal(contact,snapshot)
  let allowed=true
  const audit=[]
  relay=await lane.connect('final',e=>audit.push(e),undefined,{beforeSend(){
    if (!allowed) throw Error('blocked')
  },firstMs:3000,idleMs:1000})
  const request = signal=>fetch(relay.url+'/chat/completions',{method:'POST',signal,
    body:JSON.stringify({stream:true,messages:[{role:'user',content:'hello'}],max_tokens:1500})})
  action='text'
  const count = requests.length
  allowed=false
  assert.equal((await request()).status,400)
  assert.equal(requests.length,count)
  allowed=true
  const endpoint = relay.url
  let approved=0
  for (action of ['truncated','length','edit']) {
    let output='', change
    const client = await openStudio({runtime:resolve('runtime'),endpoint,modelId:row.model,protocol:lane.protocol,
      mode:'build',workspace,directory:dir,servers:[],context:row.context,max:row.max,
      ask:async p=>{approved++;return p.detail.includes('rows.length')},
      notify:e=>{
        if (e.type==='agent:delta') output+=e.delta
        if (e.type==='agent:change') change=e.change
      }})
    try {
      const task=client.run('Change total in order.mjs to sum the quantities of the order lines.')
      if (action!=='edit') {
        await assert.rejects(task)
        assert.equal(approved,0)
        assert.match(await readFile(file,'utf8'),/rows\.length/)
      } else {
        await task
        assert.equal(output,'已修正合计。')
        assert.equal(approved,1)
        assert.match(await readFile(file,'utf8'),/rows\.reduce/)
        await rollback(dir,workspace,change.id)
        assert.match(await readFile(file,'utf8'),/rows\.length/)
      }
    } finally {await client.close()}
  }
  action='hang'
  const aborted=request(AbortSignal.timeout(300))
  await assert.rejects(aborted)
  action='text'
  const recovered=await request(AbortSignal.timeout(5000))
  assert.match(await recovered.text(),/ready/)
  assert.ok(audit.some(e=>e.servedModel==='local:4b-snapshot'))
  assert.ok(!JSON.stringify(audit).includes(key))
  assert.deepEqual(errors,[])
  console.log('PASS native chat, tool probe, guarded local model, truncated batch, real edit and undo, cancel and retry')
} finally {
  if(errors.length) console.error(errors[0])
  await relay?.close()
  server.closeAllConnections()
  server.close()
  await rm(dir,{recursive:true,force:true,maxRetries:3})
}
