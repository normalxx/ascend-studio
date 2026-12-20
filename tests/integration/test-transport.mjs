import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {apiRelay, normalize, fitLocalProfile} from '../../src/models/connections.mjs'
import {clients, clientProgram, cloudText, setClientFile,checkClients,clientIssue} from '../../src/agents/clients/cloud-worker.mjs'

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
  } else if (mode === 'cache') {
    res.writeHead(200,{'content-type':'text/event-stream'})
    const usage={prompt_tokens:120,prompt_tokens_details:{cached_tokens:40},prompt_cache_hit_tokens:40}
    for (const delta of [{content:'hello'},{}])
      res.write('data: '+JSON.stringify({choices:[{delta}],usage})+'\n\n')
    res.end('data: [DONE]\n\n')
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
  assert.equal(events.find(e=>e.type==='agent:cache').status,'unknown')
  events.length=0
  mode='cache'
  assert.match(await send(),/hello/)
  assert.deepEqual(events.filter(e=>e.type==='agent:cache'),[
    {type:'agent:cache',protocol:'chat',status:'hit',matched_tokens:40,prompt_tokens:120}])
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
if (process.argv.includes('--version')) {console.log('Example 1.2.3');process.exit()}
if (process.argv.includes('--help')) {
  console.log('--ephemeral --ignore-user-config --skip-git-repo-check --sandbox --json --disable --profile --permission-mode --approval-policy --input-format --output-format --tools --strict-mcp-config --no-session-persistence --max-turns')
  process.exit()
}
if (process.argv.includes('login')) {console.error('not logged in');process.exit(1)}
let input=''
for await (const c of process.stdin) input+=c
assert.ok(input.includes('transport-check'))
if (input.includes('hang')) {setInterval(()=>{},5000);await new Promise(()=>{})}
if (input.includes('quota')) {console.error('quota exceeded. private-sentinel');process.exit(1)}
if (input.includes('stalled')) {console.log('start');setInterval(()=>{},5000);await new Promise(()=>{})}
if (input.includes('heartbeat')) {
  for(let i=0;i<5;i++) {console.log('tick');await new Promise(r=>setTimeout(r,120))}
}
const flags=process.argv.slice(2)
if(flags.includes('exec')){
 if(input.includes('forbidden-operation')){
   process.stdout.write('{"type":"item.star')
   console.log('ted","item":{"type":"mcp_tool_call"}}')
   setInterval(()=>{},5000)
   await new Promise(()=>{})
 }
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
  const checked=await checkClients(runtime,directory)
  assert.ok(checked.every(c=>c.health?.status==='compatible' && c.health.version==='1.2.3'))
  assert.equal(checked.find(c=>c.id==='account-cloud').health.account,'login')
  assert.equal(clientIssue('unknown option --not-real'),'incompatible')
  assert.equal(clientIssue('401'),'login')
  await assert.rejects(cloudText({runtime,id:'account-cloud',directory,signal:AbortSignal.timeout(5000),
    system:'text',input:'transport-check forbidden-operation',report:()=>{}}),/额外操作/)
  assert.equal(clientIssue('429'),'quota')
  const dispatch=(task,args={})=>cloudText({runtime,id:'account-buddy',directory,signal:AbortSignal.timeout(8000),
    system:'test',input:'transport-check '+task,report:()=>{},...args})
  await assert.rejects(dispatch('quota'),e=>/额度/.test(e.message) && !e.message.includes('sentinel'))
  await assert.rejects(dispatch('hang',{firstMs:240}),/首个响应超时/)
  await assert.rejects(dispatch('stalled',{idleMs:220}),/输出已中断/)
  await assert.rejects(dispatch('hang',{signal:AbortSignal.timeout(200)}),{name:'TimeoutError'})
  assert.match(await dispatch('heartbeat',{idleMs:450}),/buddy-ok/)
  assert.deepEqual(await readdir(join(directory,'cloud-tmp')),[])
  console.log('PASS CLI status, limits, first reply, idle, heartbeat, stop and temp cleanup')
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
