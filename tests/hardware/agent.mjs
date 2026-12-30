// Opt-in end-to-end acceptance with real local models and an isolated Chrome tab.
import {join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {openUnified} from '../../src/agents/unified.mjs'
import {bootModels,runtime} from './models.mjs'
import {browserEntry} from '../../src/agents/clients/adapters.mjs'
import {BrowserSessions} from '../../src/tools/browser-sessions.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-accept-'))
const sessions=new BrowserSessions(runtime)
const cores=[]
if (!process.argv[2]) throw Error('Pass main and optional second chat GGUF paths')
const models=process.argv.slice(2,4)
const sessionId='acceptance'
const server=createServer((req,res)=>{
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'})
  res.end('<html lang="zh"><title>订单查询</title><h1>待发货</h1><button onclick="this.remove();document.querySelector(\'output\').textContent=\'商品 3 件，每件 84 元，优惠 17 元，运费 8 元。\'">核对金额</button><output></output></html>')
}).listen(0,'127.0.0.1')
await once(server,'listening')
let pool
async function turn(q,policy,options={}) {
  let text='',flow,requests=0
  const calls=[],catalog=[],hits=[]
  const client=openUnified({pool,runtime,directory:root,workspace:root,question:q,
    policy,localOnly:true,budget:10,width:2,servers:[],...options,
    notify:e=>{
      if (e.type==='agent:delta') text+=e.delta
      if (e.type==='agent:flow') flow=e.flow
      if (e.type==='agent:request') requests=e.count
      if (e.type==='agent:tool' && e.status!=='running') {
        // A local arithmetic correction is a check, never a model dispatch.
        if(e.status==='completed' && e.args!=null)calls.push(e.name)
        console.log(e.name,e.status,e.args?.slice(0,124),e.message?.slice(0,320))
      }
      if(e.type==='agent:catalog'){
        catalog.push(e)
        console.log('MCP',JSON.stringify(e))
      }
      if(e.type==='kv:memory'){
        hits.push(e)
        console.log('KV',e.matched_tokens,e.prompt_tokens)
      }
    },
    ask:r=>r.title==='MCP · browser / browser_snapshot' ||
      (r.title==='MCP · browser / browser_click' && /^e\d+$/.test(JSON.parse(r.detail).target))})
  try {
    const output=await client.run(q)
    console.log(output.status,requests,JSON.stringify(flow.tasks.map(t=>[t.title,t.model,t.status])),
      'peak',flow.peak,text.slice(-650))
    assert.equal(output.status,'completed')
    return {text,flow,calls,catalog,hits}
  } finally {await client.close()}
}
try {
  pool=await bootModels(root,sessionId,cores,models)
  if (pool.length===2) {
    const {text,flow}=await turn('并行核对两个订单，分别计算净收入，最终列出两单的净收入和合计。金额均为元，仅按给定信息计算。订单甲卖出 6 件，每件 55 元，退了 1 件，另扣运费 15 元。订单乙卖出 4 件，每件 70 元，共优惠 30 元，无退货。','chat')
    assert.ok(flow.peak>=2)
    assert.equal(new Set(flow.tasks.map(t=>t.model)).size,2)
    for (const value of ['260','250','510']) assert.ok(text.includes(value))
    assert.doesNotMatch(text,/(?:用户|你|您)(?:所)?提供的(?:参考|草稿|材料)|\bT\d+\b/u)
    console.log('PASS local-only parallel order calculation')
  }
  const row=browserEntry(runtime,root,'chrome')
  const connect=(entry,cwd)=>sessions.use(sessionId,entry,cwd)
  const panel=await connect(row,root)
  const opened=await panel.client.callTool({name:'browser_navigate',arguments:{url:'http://127.0.0.1:'+server.address().port}},panel.options)
  assert.ok(!opened.isError)
  await panel.release()
  const {text,calls,catalog,hits}=await turn('读取当前已打开的浏览器页面快照，点击“核对金额”按钮，再读取页面快照。根据页面显示的商品数量、单价、优惠和运费算出应付金额。最后只写算式和结果。','research',
    {servers:[row],browserSession:connect})
  assert.ok(catalog.length>=2)
  for(const e of catalog){
    assert.ok(e.selected>0&&e.selected<e.total&&e.tokens>0&&e.measured>0)
    assert.ok(['prefix','tokenizer'].includes(e.source))
  }
  assert.equal(catalog[0].source,'tokenizer')
  assert.ok(catalog.slice(1).some(e=>e.source==='prefix'))
  assert.ok(hits.some(e=>e.matched_tokens>0 && e.matched_tokens<e.prompt_tokens))
  const clicked=calls.indexOf('browser_click')
  assert.ok(calls.indexOf('browser_snapshot')>=0 && calls.indexOf('browser_snapshot')<clicked)
  assert.ok(calls.lastIndexOf('browser_snapshot')>clicked)
  assert.equal(calls.filter(name=>name==='browser_click').length,1)
  assert.ok(calls.includes('calculate'))
  assert.ok(text.includes('243'))
  console.log('PASS real local agent, browser panel to conversation, order total')
} finally {
  await sessions.close()
  for(const core of cores) await core.close()
  server.closeAllConnections()
  server.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
