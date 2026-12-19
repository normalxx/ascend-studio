// Run on a machine with Google Chrome installed. No personal browser profile.
import assert from 'node:assert/strict'
import {resolve,join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {browserEntry} from '../../src/agents/clients/adapters.mjs'
import {BrowserSessions} from '../../src/tools/browser-sessions.mjs'
const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME || 'runtime')
const folder=await mkdtemp(join(tmpdir(),'ascend-browser-'))
const server=createServer((req,res)=>{
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
  res.end('<title>Test workspace</title><button onclick="this.textContent=\'Cart-OK\'">Cart-start</button>')
}).listen(0,'127.0.0.1')
await once(server,'listening')
const address='http://127.0.0.1:'+server.address().port
const sessions=new BrowserSessions(runtime)
const row=browserEntry(runtime,folder,'chrome')
async function call(id,name,args={}) {
  const lease=await sessions.use(id,row,folder)
  try {
    const data=await lease.client.callTool({name,arguments:args},lease.options)
    const text=data.content?.map(t=>t.text).join('\n')
    assert.ok(!data.isError,text)
    return text
  } finally {await lease.release()}
}
try {
  await call('one','browser_navigate',{url:address})
  const snap=await call('one','browser_snapshot')
  assert.match(snap,/Cart-start/)
  const ref=snap.match(/Cart-start.+?ref=([a-z]\d+)/)?.[1]
  assert.ok(ref,snap)
  await call('one','browser_click',{element:'Cart-start',target:ref})
  assert.match(await call('one','browser_snapshot'),/Cart-OK/)
  assert.doesNotMatch(await call('two','browser_snapshot'),/Cart-/)
  assert.match(await call('one','browser_snapshot'),/Cart-OK/)
  await sessions.reset('one')
  assert.doesNotMatch(await call('one','browser_snapshot'),/Cart-/)
  console.log('PASS isolated Google Chrome, navigate, later snapshot, click, second chat, reset')
} finally {
  await sessions.close()
  server.closeAllConnections()
  server.close()
  await rm(folder,{recursive:true,force:true,maxRetries:4})
}
