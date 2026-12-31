import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-evidence-'))
const path='purchase orders.txt',turns=[]
const source=['January','item 42   ·   returned 3','item 57   ·   returned 9','February',
  ...Array.from({length:12000},(_,i)=>'Order '+(i+500)+'    pending shipment')].join('\r\n')
const local=createServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions')return res.writeHead(404).end()
  let body=''
  for await(const chunk of req)body+=chunk
  const {messages}=JSON.parse(body)
  turns.push(messages.at(-1))
  const next=turns.length===1?{path,start:2,end:3}:turns.length===2?{path,start:4}:turns.length===3?{path,cursor:1}:null
  const message=next?{role:'assistant',tool_calls:[{id:'r'+turns.length,type:'function',
    function:{name:'read_file',arguments:JSON.stringify(next)}}]}:
    {role:'assistant',content:'January returns totaled 12. The shipment list continues.'}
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
  await writeFile(join(workspace,path),source)
  await invoke('modifySession',{id,roster:[],tools:[],autoMemory:false,useMemory:false,policy:'plan',budget:6})
  const provider=await invoke('saveApi',{base:'http://127.0.0.1:'+local.address().port,
    protocol:'chat',auth:'none',model:'local-test',label:'Local test',forChat:true})
  await invoke('selectModel',{id,provider})
  await $('#prompt').waitFor()
  await $('#prompt').fill('请读取 purchase orders.txt，核对一月的退货量和二月首批发货情况。')
  await $('#send').click()
  let m
  for(let i=0;i<120;i++){
    const s=await invoke('state')
    m=s.sessions[0]?.messages.at(-1)
    if(m?.role==='assistant'&&!s.running&&m.state!=='running')break
    await w.waitForTimeout(100)
  }
  assert.equal(m.state,'completed',m.error)
  assert.equal(turns.length,4)
  assert.equal(m.tools[0].read.start,2)
  assert.match(JSON.stringify(turns[2]),/cursor=1/)
  assert.equal(m.tools[1].read.partial,true)
  assert.equal(m.tools[2].read.continued,true)
  assert.doesNotMatch(m.tools[1].message,/cursor=/)
  const chips=$('#transcript .read-list .read-source')
  assert.equal(await chips.count(),2)
  const combined=await chips.last().getAttribute('aria-label')
  assert.ok(combined.includes('4–'+m.tools[2].read.last))
  assert.equal(combined.includes('还有后续内容'),m.tools[2].read.partial)
  await chips.first().click()
  const mark=$('#dock-content .read-mark')
  const excerpt='item 42   ·   returned 3\nitem 57   ·   returned 9'
  await mark.waitFor()
  assert.equal((await mark.textContent()).replaceAll('\r\n','\n'),excerpt)
  await capture('read-zh')
  await $('#prompt').fill('Keep this draft')
  await $('#dock-content').getByText('引用片段',{exact:true}).click()
  assert.equal(await $('#prompt').inputValue(),'Keep this draft')
  const files=$('#draft-files .file-ref')
  assert.equal(await files.count(),1)
  assert.equal(await files.locator('.file-name').textContent(),path)
  assert.equal(await files.locator('.file-range').textContent(),'L2–3')
  await capture('excerpt-zh')
  await files.locator('.file-open').click()
  assert.equal((await $('.file-preview pre').textContent()).replaceAll('\r\n','\n'),excerpt)
  await w.keyboard.press('Escape')
  await $('#dock-content').getByText('引用片段',{exact:true}).click()
  assert.equal(await files.count(),2)
  await files.last().hover()
  await files.last().locator('.file-remove').click()
  assert.equal(await files.count(),1)
  assert.equal(turns.length,4)
  await $('#prompt').fill('')
  await $('#dock-close').click()
  await Promise.all([w.waitForEvent('load'),$('#language').click()])
  await $('#dock-toggle').click()
  await $('[data-tab=activity]').click()
  const step=$('#dock-content .desk-step').first()
  await step.locator('summary').click()
  await step.locator('.read-source').click()
  await mark.waitFor()
  assert.match(await $('#dock-content').innerText(),/Lines 2–3/)
  await capture('read-en')
  assert.equal(await files.count(),1)
  await capture('excerpt-en')
  await writeFile(join(workspace,path),'Replacement file with different positions')
  await $('#dock-content .desk-back').click()
  if(!await step.locator('.read-source').isVisible())await step.locator('summary').click()
  await step.locator('.read-source').click()
  await $('#dock-content .read-note').waitFor()
  assert.match(await $('#dock-content').innerText(),/file changed/i)
  assert.doesNotMatch(await $('#dock-content').innerText(),/Replacement file/)
  assert.equal(await mark.count(),0)
  await capture('read-changed')
  await $('#dock-content').getByText('Current file',{exact:true}).click()
  await $('.desk-source').waitFor()
  assert.match(await $('.desk-source').innerText(),/Replacement file/)
  assert.equal(turns.length,4)
  await $('#prompt').fill('Summarize only the attached excerpt.')
  await $('#send').click()
  await w.waitForFunction(async()=> {
    const s=await window.studio.invoke('state')
    return !s.running&&s.sessions[0]?.messages.length>=4
  })
  assert.equal(turns.length,5)
  const sent=JSON.stringify(turns.at(-1))
  assert.match(sent,/item 42/)
  assert.match(sent,/item 57/)
  assert.doesNotMatch(sent,/February|Replacement file/)
  assert.equal(await files.count(),0)
  assert.equal(await $('#transcript .user .file-ref').count(),1)
  assert.doesNotMatch(await $('#transcript .user').last().innerText(),/item 42/)
  assert.deepEqual(errors,[])
  console.log('PASS real file reads over loopback, chat and activity links, draft excerpts, stale evidence and both UI languages')
}finally{
  local.close()
  await app.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
