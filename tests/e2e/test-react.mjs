import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {createServer} from 'node:http'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const state=await mkdtemp(join(tmpdir(),'studio-react-test-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}={...process.env,ASCEND_STUDIO_STATE:state}
const source=[
  "import { useState } from 'react'",
  'export default function App() {',
  '  const [fee, setFee] = useState(99)',
  '  return <main><h1>应收 {fee} 元</h1>',
  '    <button onClick={()=>setFee(89)}>减免</button>',
  '    <button onClick={()=>setFee(99)}>重置</button>',
  '  </main>',
  '}',
].join('\n')
const broken=source.replace('setFee(89)','setFee(99)')
const replies=[source.replace('setFee(89)',"setFee('unknown')"),broken,source]
const goals=[]
const local=createServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return}
  let body=''
  for await(const chunk of req)body+=chunk
  goals.push(JSON.parse(body).messages.at(-1).content)
  const content=replies.shift()
  if(!content){res.writeHead(500).end();return}
  res.writeHead(200,{'content-type':'text/event-stream'})
  const chunk=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({
    id:'fixture',model:'test-react',object:'chat.completion.chunk',
    choices:[{index:0,delta,finish_reason}],
  })+'\n\n')
  chunk({role:'assistant',content})
  chunk({},'stop')
  res.end('data: [DONE]\n\n')
}).listen(0,'127.0.0.1')
await once(local,'listening')
local.unref()

let desktop,w
try{
  desktop=await _electron.launch({executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),
    args:process.argv[2]?[]:[resolve('.')],env,timeout:45000})
  w=await desktop.firstWindow()
  w.setDefaultTimeout(20000)
  const errors=[]
  w.on('pageerror',e=>errors.push(e.message))
  const $=s=>w.locator(s)
  const invoke=(op,arg)=>w.evaluate(([k,v])=>window.studio.invoke(k,v),[op,arg])
  await w.waitForFunction(async()=>(await window.studio.invoke('state')).sessions.length===0)
  await $('#create-session').click()
  await w.waitForFunction(async()=>(await window.studio.invoke('state')).sessions.length===1)
  const {workspace,id}=(await invoke('state')).sessions[0]
  assert.deepEqual(await readdir(workspace),[])
  await invoke('modifySession',{id,roster:[],autoMemory:false,useMemory:false,policy:'auto',budget:8})
  const provider=await invoke('saveApi',{base:'http://127.0.0.1:'+local.address().port,
    protocol:'chat',auth:'none',model:'test-react',label:'Local test',forChat:true})
  await invoke('selectModel',{id,provider})
  const checks='点击“减免”后显示“应收 89 元”，点击“重置”后显示“应收 99 元”。预览并验证。'
  async function send(text){
    await $('#prompt').fill(text)
    await $('#prompt').press('Enter')
    await $('#pending-approvals .primary').waitFor({timeout:40000})
    assert.match(await $('#pending-approvals').innerText(),/App\.tsx/)
  }
  async function approve(){
    await $('#pending-approvals .primary').click()
    let result
    for(let tries=0;tries<240;++tries){
      result=(await invoke('state')).sessions[0].messages.at(-1)
      if(result?.role==='assistant'&&result.state!=='running')break
      await new Promise(r=>setTimeout(r,80))
    }
    assert.equal(result.state,'completed')
    assert.equal(result.flow.kind,'react')
    return result
  }
  await send('新建一个 React TypeScript 项目，显示应收金额。'+checks)
  assert.equal(goals.length,3)
  assert.match(JSON.stringify(goals[1]),/TS2345/)
  assert.match(JSON.stringify(goals[2]),/应收 89 元/)
  assert.deepEqual(await readdir(workspace),[])
  const first=await approve()
  assert.equal(first.changes.length,6)
  assert.deepEqual(first.flow.pages[0].rounds.map(r=>r.ok),[false,false,true])
  const file=join(workspace,'src/App.tsx')
  assert.equal(await readFile(file,'utf8'),source+'\n')
  await $('.delivery-card .page-card:not(.file-card)').first().click()
  const preview=w.frameLocator('#preview-slot iframe')
  await preview.getByText('应收 99 元',{exact:true}).waitFor()
  await preview.getByRole('button',{name:'减免'}).click()
  await preview.getByText('应收 89 元',{exact:true}).waitFor()
  await preview.getByRole('button',{name:'重置'}).click()
  await preview.getByText('应收 99 元',{exact:true}).waitFor()
  await w.keyboard.press('Escape')
  console.log('PASS TypeScript diagnostic, no-op click, repair, complete approval and interactive preview')
  await writeFile(file,broken+'\n')
  replies.push(source)
  await send('修复 src/App.tsx。'+checks)
  assert.equal(await readFile(file,'utf8'),broken+'\n')
  const fixed=await approve()
  assert.equal(goals.length,4)
  assert.equal(fixed.changes.length,1)
  assert.equal(fixed.changes[0].path,'src/App.tsx')
  assert.deepEqual(fixed.flow.pages[0].rounds.map(r=>r.ok),[false,true])
  assert.equal(await readFile(file,'utf8'),source+'\n')
  assert.equal(errors.length,0,errors.join('\n'))
  console.log('PASS existing project failure, single-file reviewed patch and new preview')
} catch(e) {
  if(w)console.error((await w.locator('body').innerText({timeout:1500}).catch(()=>'' )).slice(-950))
  throw e
} finally {
  local.closeAllConnections()
  local.close()
  await desktop?.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
