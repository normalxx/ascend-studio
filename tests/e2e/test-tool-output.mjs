import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-tool-step-'))
const turns=[]
const steps=[
  ['list_files',{path:'reports'}],
  ['list_files',{path:'archive'}],
  ['read_file',{path:'reports/missing.csv'}],
]
const local=createServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions')return res.writeHead(404).end()
  let body=''
  for await(const chunk of req)body+=chunk
  const {messages}=JSON.parse(body)
  turns.push(messages)
  const next=turns.length===1
  const message=next?{role:'assistant',tool_calls:steps.map(([name,args],i)=>({
    id:'step_'+i,type:'function',function:{name,arguments:JSON.stringify(args)},
  }))}:{role:'assistant',content:'报表目录里有 north.csv。归档目录只列出了前 500 项，未找到缺失的报表。'}
  res.writeHead(200,{'content-type':'application/json'})
  res.end(JSON.stringify({id:'r',object:'chat.completion',model:'local-test',created:1,
    choices:[{index:0,message,finish_reason:next?'tool_calls':'stop'}]}))
}).listen(0,'127.0.0.1')
await once(local,'listening')
local.unref()
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
const app=await _electron.launch({executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),
  args:process.argv[2]?[]:[resolve('.')],env:{...env,ASCEND_STUDIO_STATE:root},timeout:45000})
try {
  const w=await app.firstWindow(),$=s=>w.locator(s)
  const errors=[]
  const capture=async name=>{
    const saved=process.env.ASCEND_TEST_CAPTURES
    if(!saved)return
    await mkdir(saved,{recursive:true})
    await w.screenshot({path:join(saved,name+'.png'),animations:'disabled'})
  }
  w.setDefaultTimeout(18000)
  w.on('pageerror',e=>errors.push(e.message))
  const invoke=(name,payload)=>w.evaluate(([name,payload])=>window.studio.invoke(name,payload),[name,payload])
  await app.evaluate(({BrowserWindow})=> BrowserWindow.getAllWindows()[0].setSize(1340,830))
  await w.waitForFunction(async()=>!(await window.studio.invoke('state')).sessions.length)
  await $('#create-session').click()
  await $('#prompt').waitFor()
  const {id,workspace}=(await invoke('state')).sessions[0]
  for(const folder of ['reports','archive'])await mkdir(join(workspace,folder))
  await writeFile(join(workspace,'reports/north.csv'),'product,revenue\nTea,740')
  for(let i=0;i<=500;i+=25)
    await Promise.all(Array.from({length:Math.min(25,501-i)},(_,j)=>
      writeFile(join(workspace,'archive',String(i+j).padStart(3,'0')+'.csv'),'')))
  await invoke('modifySession',{id,roster:[],tools:[],autoMemory:false,useMemory:false,policy:'plan',budget:6})
  const provider=await invoke('saveApi',{base:'http://127.0.0.1:'+local.address().port,
    protocol:'chat',auth:'none',model:'local-test',label:'Local test',forChat:true})
  await invoke('selectModel',{id,provider})
  await $('#prompt').waitFor()
  await $('#prompt').fill('请列出 reports 和 archive 两个目录，并读取 reports/missing.csv。')
  await $('#send').click()
  let m
  for(let i=0;i<120;i++){
    const s=await invoke('state')
    m=s.sessions[0]?.messages.at(-1)
    if(m?.role==='assistant'&&!s.running&&m.state!=='running')break
    await w.waitForTimeout(100)
  }
  assert.equal(m.state,'partial',m.error)
  assert.equal(turns.length,2)
  assert.deepEqual(m.tools.map(t=>t.status),['completed','completed','failed'])
  assert.equal(m.tools[1].excerpt,'directory')
  assert.match(JSON.stringify(turns[1]),/next_start/)
  assert.equal(m.tools[1].listing.total,501)
  assert.equal(m.tools[1].listing.count,500)
  const jump=$('.step-link'),rows=$('#dock-content .desk-step')
  await jump.waitFor()
  assert.match(await jump.innerText(),/3 步.*1 项失败.*1 项节选/)
  await jump.click()
  assert.ok(await rows.nth(2).evaluate(n=>n.open&&document.activeElement===n.querySelector('summary')))
  assert.equal(await rows.nth(2).getByText('引用结果',{exact:true}).count(),0)
  await rows.nth(1).locator('summary').click()
  assert.match(await rows.nth(1).innerText(),/500 项/)
  assert.equal(await rows.nth(1).getByText('引用结果',{exact:true}).count(),0)
  await capture('steps-zh')
  await rows.nth(0).locator('summary').click()
  await $('#prompt').fill('下一步')
  await rows.nth(0).getByText('引用结果',{exact:true}).click()
  const typed=await $('#prompt').inputValue()
  assert.match(typed,/^下一步\n\nlist_files[\s\S]*north.csv/)
  assert.doesNotMatch(typed,/missing|000\.csv/)
  assert.equal(turns.length,2)
  await $('#dock-close').click()
  await Promise.all([w.waitForEvent('load'),$('#language').click()])
  await jump.waitFor()
  assert.match(await jump.innerText(),/3 tool steps.*1 failed.*1 excerpted/)
  await jump.click()
  assert.equal(await rows.nth(2).getByText('Add result',{exact:true}).count(),0)
  await capture('steps-en')
  await rows.nth(2).getByText('Browse folder',{exact:true}).click()
  await $('#dock-content').getByText('north.csv',{exact:true}).waitFor()
  assert.equal(await $('#prompt').inputValue(),typed)
  assert.equal(turns.length,2)
  await capture('steps-recover')
  assert.deepEqual(errors,[])
  console.log('PASS directory limit, failed read, direct navigation, bilingual draft-only quotes')
}finally{
  local.close()
  await app.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
