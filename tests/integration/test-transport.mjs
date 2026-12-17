import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {apiRelay, normalize, fitLocalProfile} from '../../src/models/connections.mjs'
import {clients, clientProgram, cloudText, setClientFile} from '../../src/agents/clients/cloud-worker.mjs'

let mode = 'json'
const upstream = createServer(async (req,res) => {
  if (req.url==='/props') {
    assert.ok(!req.headers.authorization)
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({n_ctx_seq:4096}))
    return
  }
  assert.equal(req.url, '/v1/chat/completions')
  let body = ''
  for await (const part of req) body += part
  assert.equal(JSON.parse(body).model,'test-model')
  if (mode === 'json') {
    res.writeHead(200, {'content-type':'application/json'})
    res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'hello'},finish_reason:'length'}]}))
  } else if (mode === 'html') {
    res.writeHead(200, {'content-type':'text/html'})
    res.end('<html></html>')
  } else {
    res.writeHead(200, {'content-type':'text/event-stream'})
    if (mode === 'stall') res.write('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n')
    const timer = setInterval(()=>res.write(': keepalive\n\n'), 30)
    res.once('close',()=>clearInterval(timer))
  }
}).listen(0,'127.0.0.1')
await once(upstream,'listening')
const row=normalize({base:'http://127.0.0.1:'+upstream.address().port,model:'test-model',protocol:'chat'})
const fitted=await fitLocalProfile(row)
assert.equal(fitted.context,4096)
assert.equal(fitted.max,2048)
assert.equal(row.context,32768)
const events=[]
const relay=await apiRelay(row,'',e=>events.push(e),undefined,{firstMs:600,idleMs:400})
const send=async () => {
  const r=await fetch(relay.url+'/chat/completions',{method:'POST',body:'{"stream":true}',signal:AbortSignal.timeout(4000)})
  return r.text()
}
try {
  const text=await send()
  assert.match(text,/"content":"hello"/)
  assert.match(text,/"finish_reason":"length"/)
  assert.match(text,/\[DONE\]/)
  mode='html'
  assert.match(await send(),/\/v1/)
  for (const [which,why] of [['silent','首个回复超时'],['stall','输出中断']]) {
    mode=which
    events.length=0
    await send().catch(()=>{})
    assert.ok(events.some(e=>e.type==='agent:requestError' && e.message.includes(why)))
  }
} finally {
  await relay.close()
  upstream.closeAllConnections()
  upstream.close()
}
const directory=await mkdtemp(join(tmpdir(),'studio-transport-'))
const runtime=resolve('runtime')
try {
  if (process.platform === 'darwin') {
    const shim = join(directory, 'codex')
    await writeFile(shim, '#!/bin/sh\nexit 1\n', {mode:0o755})
    for (const override of [shim, './codex', join(directory, 'missing')]) {
      process.env.ASCEND_CODEX_PATH = override
      assert.equal(clientProgram(runtime, 'account-cloud'), null)
    }
    process.env.ASCEND_CODEX_PATH = process.execPath
    assert.deepEqual(clientProgram(runtime, 'account-cloud'), [process.execPath])
  }
  const file=join(directory,'client.mjs')
  await writeFile(file, `import assert from 'node:assert/strict'
let input=''
for await (const c of process.stdin) input+=c
assert.ok(input.includes('transport-check'))
const flags=process.argv.slice(2)
if(flags.includes('exec')){
 assert.ok(flags.includes('--ephemeral') && flags.includes('read-only'))
 console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'codex-ok'}}))
 console.log(JSON.stringify({type:'turn.completed'}))
} else if(flags.includes('--profile')){
 assert.ok(flags.includes('headless') && flags.includes('never'))
 console.log('dsh-ok')
} else {
 assert.ok(flags.includes('--strict-mcp-config') && flags[flags.indexOf('--tools')+1]==='')
 console.log('buddy-ok')
}`)
  for (const key of ['CODEX','DSH','CODEBUDDY']) process.env['ASCEND_'+key+'_PATH']=file
  for(const [id,expected] of [['account-cloud','codex-ok'],['account-dsh','dsh-ok'],['account-buddy','buddy-ok']]) {
    assert.ok(clients(runtime).find(c=>c.id===id)?.installed)
    const text=await cloudText({runtime,id,directory,signal:AbortSignal.timeout(5000),
      system:'test',input:'transport-check',report:()=>{}})
    assert.equal(text,expected)
  }
  if (process.platform === 'win32') {
    const launcher=join(directory,'bin','codebuddy')
    const bundle=join(directory,'dist','codebuddy-lite-wb.mjs')
    await mkdir(join(directory,'bin'))
    await mkdir(join(directory,'dist'))
    await writeFile(launcher,"import('../dist/codebuddy-lite-wb.mjs')")
    await writeFile(bundle,"process.stdin.resume();console.log(process.env.CODEBUDDY_FORCE_LITE_WB_BUNDLE)")
    assert.throws(()=>setClientFile('account-buddy',file))
    setClientFile('account-buddy',launcher)
    const row=()=>clients(runtime).find(c=>c.id==='account-buddy')
    assert.ok(row().installed && row().custom)
    const result=await cloudText({runtime,id:'account-buddy',directory,
      signal:AbortSignal.timeout(5000),system:'test',input:'check',report:()=>{}})
    assert.equal(result,'1')
    await rm(launcher)
    assert.ok(!clients(runtime,true).find(c=>c.id==='account-buddy').installed)
    setClientFile('account-buddy',null)
    assert.ok(row().installed && !row().custom)
    console.log('PASS manual CLI selection, WorkBuddy light bundle and refreshed detection')
  }
} finally {
  await rm(directory,{recursive:true,force:true})
}
console.log('PASS chat JSON, HTML, heartbeat, stalled stream and three offline CLI transports')

// Inspect provider-specific options entirely offline.
const originalFetch = globalThis.fetch
try {
  for (const effort of ['off','low','high','max']) {
    let sent
    const endpoint=normalize({base:'https://api.deepseek.com/v1',model:'test',protocol:'chat'})
    const link=await apiRelay({...endpoint,effort},'')
    try {
      globalThis.fetch=async (url,init)=>{
        assert.equal(String(url),'https://api.deepseek.com/v1/chat/completions')
        sent=JSON.parse(init.body)
        return Response.json({choices:[{message:{role:'assistant',content:'done'}}]})
      }
      const res=await originalFetch(link.url+'/chat/completions',{method:'POST',body:'{"stream":true,"max_tokens":512}'})
      await res.text()
      assert.equal(sent.thinking.type,effort==='off'?'disabled':'enabled')
      assert.equal(sent.reasoning_effort,effort==='off'?undefined:effort)
      assert.equal(sent.max_tokens,512)
    } finally {
      globalThis.fetch=originalFetch
      await link.close()
    }
  }
} finally { globalThis.fetch=originalFetch }
console.log('PASS DeepSeek request settings (offline)')
