import { createRequire } from 'node:module'
import { resolve, join } from 'node:path'
import { _electron } from '../../runtime/browser/node_modules/playwright/index.mjs'
import { writeFile, mkdir, stat, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
const macOS=process.platform==='darwin'
const state=await mkdtemp(join(tmpdir(),'ascend-panel-'))
const rev=process.env.ASCEND_TEST_CAPTURES||state
await mkdir(rev,{recursive:true})
const {ELECTRON_RUN_AS_NODE,...env}={...process.env,ASCEND_STUDIO_STATE:state}
// Use the development runtime relative to the actual desktop entry.
delete env.ASCEND_RUNTIME_ROOT
let calls=0,reviewModels
const prompts=[],blocked=[]
const hold=()=>new Promise(ok=>blocked.push(ok))
const longCode = '<!doctype html>\n  <!--' + 'x'.repeat(220) + '-->\n' +
  Array.from({length:100},(_,i)=>'<p>Line '+(i+1)+'</p>').join('\n') + '\n'
const local=createServer(async(req,res)=>{
 if(req.url!=='/v1/chat/completions'){res.writeHead(404).end();return}
 calls++
 let body=''
 for await(const chunk of req)body+=chunk
 const msg=JSON.parse(body).messages.at(-1)
 if (reviewModels) {
   const {model,messages}=JSON.parse(body)
   reviewModels.add(model)
   const content=messages[0].content.includes('Break down') ? JSON.stringify({tasks:[
     {id:'a',title:'Sources',goal:'Identify evidence',role:'analysis',dependsOn:[]},
     {id:'b',title:'Risks',goal:'Check findings',role:'review',dependsOn:[]},
   ]}) : 'Checked'
   res.writeHead(200,{'content-type':'application/json'})
   return res.end(JSON.stringify({id:'review',model,object:'chat.completion',created:1,
     choices:[{index:0,message:{role:'assistant',content},finish_reason:'stop'}]}))
 }
 const last=JSON.stringify(msg)
 prompts.push(last)
 if(last.includes('code-scroll-check')){
   res.writeHead(200,{'content-type':'text/event-stream'})
   const chunk=(content,finish_reason=null)=>res.write('data: '+JSON.stringify({
     id:'code',model:'demo',object:'chat.completion.chunk',
     choices:[{index:0,delta:{role:'assistant',content},finish_reason}],
   })+'\n\n')
   chunk('~~~html\n'+longCode)
   await hold()
   chunk('~~~\n\n~~~js\nconst short = 1\n~~~\n\nDone.')
   chunk('','stop')
   return res.end('data: [DONE]\n\n')
 }
 if(last.includes('hold'))await hold()
 if(res.destroyed)return
 const edit=msg.role==='user' && last.includes('stock report')
 const md='# Inventory\n\n| Product | Stock |\n| --- | ---: |\n| Tea | 12 |\n| Coffee | 18 |\n'
 const message=edit?{role:'assistant',tool_calls:[{
   id:'write-1',type:'function',function:{name:'write_file',
   arguments:JSON.stringify({path:'stock.md',content:md})}
 }]}:{role:'assistant',content:'The report is ready.'}
 if (edit && last.includes('New stock report')) message.tool_calls.push({
   id:'write-2',type:'function',function:{name:'write_file',
   arguments:JSON.stringify({path:'second.md',content:'must not run'})}
 })
 res.writeHead(200,{'content-type':'application/json'})
 res.end(JSON.stringify({id:'demo',model:'demo',created:1,
   choices:[{index:0,message,finish_reason:edit?'tool_calls':'stop'}]}))
}).listen(0,'127.0.0.1')
await once(local,'listening')
local.unref()
if (!macOS) {
  const path = join(state,'fixture-80B.gguf')
  const header = Buffer.alloc(24)
  header.write('GGUF')
  header.writeUInt32LE(3,4)
  await writeFile(path,header)
  await writeFile(join(state,'studio.json'),JSON.stringify({
    models:[{id:'previous',label:'fixture-80B',path}],
    defaultLocalId:'previous',selectedModel:'previous',
  }))
}
const electron=await _electron.launch({executablePath:resolve(process.argv[2] ?? createRequire(import.meta.url)('electron')),
  args:process.argv[2]?[]:[resolve('.')],env,timeout:45000})
const errors=[]
try{
const w=await electron.firstWindow(),$=s=>w.locator(s)
w.setDefaultTimeout(16000)
w.on('pageerror',err=>{errors.push(err.message);console.log('pageerror',err.message)})
const invoke=(k,v)=>w.evaluate(([k,v])=>window.studio.invoke(k,v),[k,v])
await electron.evaluate(({BrowserWindow})=> BrowserWindow.getAllWindows()[0].setSize(1330,850))
await w.waitForFunction(async()=> (await window.studio.invoke("state")).sessions.length===0)
await w.waitForTimeout(550)
const toggle=async()=>{await Promise.all([w.waitForEvent('load'),$('#language').click()]);await w.waitForTimeout(650)}
const body=async()=> (await w.locator('body').innerText()).replace(/\s+/g,' ')
for (const language of ['zh','en']) {
 await $('[data-view="models"]').click()
 await $('.client-fold summary').click()
 await $('#client-refresh').click()
 assert.equal(await $('.client-entry').count(),3)
 assert.ok(!(await invoke('state')).clientFiles)
 if (!macOS) {
   assert.equal(await $('.client-entry button').count(),6)
   await assert.rejects(invoke('chooseClient',{id:'unknown',reset:true}))
 }
 await $('.client-fold summary').click()
 await $('#catalog-toggle').click()
 await $('#catalog-rows button').first().waitFor()
 assert.match(await $('#catalog').innerText(),/UD-Q4_K_M/)
 assert.doesNotMatch(await $('#catalog').innerText(),/MTP/i)
 assert.equal(await $('#catalog-main').getAttribute('aria-pressed'),'true')
 assert.equal(await $('#catalog-source').inputValue(),'mirror')
 assert.equal(await $('#catalog-source option[value=mirror]').textContent(),language==='zh'?'中国镜像（hf-mirror.com）':'China mirror (hf-mirror.com)')
 // Import is available on both platforms. Never block CI on an OS dialog.
 const originalModels=(await invoke('state')).models
 await electron.evaluate(({dialog})=>{
   dialog.testOriginalPicker=dialog.showOpenDialog
   dialog.showOpenDialog=async()=>({canceled:true,filePaths:[]})
 })
 try {
   await invoke('importModel',{})
   assert.deepEqual((await invoke('state')).models,originalModels)
 } finally {
   await electron.evaluate(({dialog})=>{
     dialog.showOpenDialog=dialog.testOriginalPicker
     delete dialog.testOriginalPicker
   })
 }
 if (macOS) {
   assert.ok(await $('#catalog-kinds').isHidden())
   assert.match(await $('#catalog-hardware').innerText(),language==='zh'?/统一内存/:/Unified memory/)
   assert.ok(await $('#catalog-open').isVisible())
   assert.ok(await $('#add-model').isVisible())
   assert.ok(await $('.engine-config').isVisible())
   for (const name of ['importDraft','startModel','chooseAgent','mcpLogin'])
     await assert.rejects(invoke(name,{}))
   for (const suffix of ['nvfp4','mtp-q8_0'])
     await assert.rejects(invoke('downloadModel',{id:'qwen4-35b-a3b-'+suffix,source:'mirror'}))
 } else {
   assert.match(await $('#catalog').innerText(),/NVFP4 · DFlash2/)
 }
 assert.equal(await $('#catalog-rows > div').count(),macOS ? 3 : 4)
 assert.match(await $('#catalog-rows').innerText(),/Qwen3\.5-4B/)
 assert.match(await $('#catalog-rows').innerText(),/Qwen3\.5-9B/)
 await $('#catalog-all').check()
 assert.equal(await $('#catalog-rows > div').count(),macOS ? 4 : 5)
 assert.match(await $('#catalog').innerText(),/Q8_0/)
 if (macOS) assert.doesNotMatch(await $('#catalog').innerText(),/MTP|DFlash2|CUDA|NVFP4/)
 await assert.rejects(invoke('downloadModel',{id:'invalid',source:'mirror'}))
 assert.equal(await $('#catalog-title').textContent(),language==='zh'?'模型空间':'Model catalog')
 if (process.env.ASCEND_TEST_CAPTURES)
  await $('#catalog').screenshot({path:join(rev,'catalog-'+language+'.png')})
 if (!macOS) {
   await $('#catalog-vision').click()
   assert.equal(await $('#catalog-vision').getAttribute('aria-pressed'),'true')
   assert.equal(await $('#catalog-rows > div').count(),2)
   assert.equal(await $('#catalog-vision-note').isVisible(),true)
   assert.equal(await $('#catalog-all').isVisible(),false)
   assert.match(await $('#catalog-rows').innerText(),/mmproj F16/)
   assert.doesNotMatch(await $('#catalog-rows').innerText(),/MTP|Q4_K_M|DFlash2/)
   assert.equal(await $('#catalog-vision').textContent(),language==='zh'?'视觉权重':'Vision projectors')
   if (process.env.ASCEND_TEST_CAPTURES)
    await $('#catalog').screenshot({path:join(rev,'vision-'+language+'.png')})
   await $('#catalog-draft').click()
   assert.equal(await $('#catalog-vision-note').isVisible(),false)
   assert.equal(await $('#catalog-rows > div').count(),1)
   assert.match(await $('#catalog-rows').innerText(),/MTP/)
   assert.doesNotMatch(await $('#catalog-rows').innerText(),/UD-Q4_K_M|DFlash2/)
   assert.equal(await $('#catalog-all').isVisible(),false)
   await $('#catalog-source').selectOption('huggingface')
   assert.equal(await $('#catalog-source').inputValue(),'huggingface')
   assert.match(await $('#catalog-source option[value=huggingface]').textContent(),/Hugging Face/)
   await $('#catalog-source').selectOption('mirror')
   if (process.env.ASCEND_TEST_CAPTURES)
    await $('#catalog').screenshot({path:join(rev,'drafts-'+language+'.png')})
   await $('#catalog-main').click()
   assert.equal(await $('#catalog-rows > div').count(),5)
 }
 await $('[data-view="workspace"]').click()
 await toggle()
}
console.log('PASS bilingual catalog, variants and IPC allowlist')
await $('#create-session').click()
await w.waitForTimeout(380)
const session=(await invoke('state')).sessions[0],sid=session.id,root=session.workspace
await $('#quick-access').click()
await $('#workspace-access').selectOption('read')
await $('#no-external').check()
assert.equal(await $('#inference-location').inputValue(),'local')
const box=await $('#access-dialog').boundingBox()
assert.ok(box.width<=500 && box.height<=820)
if (process.env.ASCEND_TEST_CAPTURES) await w.screenshot({path:join(rev,'task-access.png')})
await $('#apply-access').click()
await $('#access-dialog').waitFor({state:'hidden'})
assert.equal((await invoke('state')).sessions[0].access,'read')
await assert.rejects(invoke('mcpInspect',{id:sid}),/权限/)
await assert.rejects(invoke('visit',{id:sid,href:'https://github.com/'}),/关闭/)
await $('#prompt').fill('看 PR #5')
assert.ok(await $('#send').isEnabled())
await $('#prompt').press('Enter')
await w.getByText(/本对话已关闭外部访问，未连接 GitHub/).first().waitFor()
assert.ok(!(await invoke('state')).engine)
assert.equal((await invoke('state')).sessions[0].messages.at(-1).state,'partial')
assert.equal(calls,0)
await $('#quick-access').click()
await $('#workspace-access').selectOption('default')
await $('#no-external').uncheck()
await $('#inference-location').selectOption('auto')
await $('#apply-access').click()
await $('#access-dialog').waitFor({state:'hidden'})
const fly='https://github.com/team/demo/tree/fly'
const link='['+fly+']('+fly+')\ngithub用google浏览器'
for (let i=0;i<3;i++) {
  await $('#prompt').fill(link)
  assert.ok(await $('#send').isEnabled())
  await $('#prompt').press('Enter')
  const dialog=$('#pending-approvals')
  await dialog.locator('.secondary').first().waitFor()
  assert.ok((await dialog.innerText()).includes('Google Chrome'))
  await dialog.locator('.secondary').first().click()
  await w.waitForFunction(async()=>!(await window.studio.invoke('state')).running)
  const after=(await invoke('state')).sessions[0]
  assert.equal(after.messages.at(-1).state,'partial')
  assert.equal(after.messages.at(-1).tools.length,0)
  assert.ok(!after.queue?.length)
}
console.log('PASS immediately resend a declined Markdown link, no stale queue or Chrome launch')
console.log('PASS access controls, offline restrictions, GitHub without a model')
if (!macOS) {
  assert.equal(session.localId,null)
  assert.ok(!(await invoke('state')).engine)
  assert.doesNotMatch(await $('#quick-model').innerText(),/80B/)
  await $('#prompt').fill('Do not auto-load')
  assert.ok(await $('#send').isDisabled())
  await assert.rejects(invoke('run',{id:sid,text:'Do not auto-load'}),/选择并加载模型/)
  await $('#prompt').fill('')
  await $('#quick-model').click()
  const row=$('.model-line').filter({hasText:'fixture-80B'})
  assert.match(await row.innerText(),/点击加载/)
  assert.equal(await row.locator('.detach').count(),0)
  await row.locator('button').last().click()
  await $('#window-size').fill('66661')
  await $('#limits-presets button[value="65536"]').click()
  assert.equal(await $('#output-limit').inputValue(),'65536')
  assert.ok(await $('#limits-presets button[value="98304"]').isHidden())
  await $('#limits-save').click()
  await $('#limits-dialog').waitFor({state:'hidden'})
  const saved=await invoke('state')
  assert.equal(saved.models[0].limits.max,65536)
  assert.ok(!saved.engine)
  console.log('PASS cold start, explicit load and 64K preset without loading')
}
await invoke('modifySession',{id:sid,roster:[],autoMemory:false,useMemory:false,policy:'chat',budget:6})
const apiId=await invoke('saveApi',{base:'http://127.0.0.1:'+local.address().port,protocol:'chat',auth:'none',model:'demo',label:'Local test',forChat:true})
await invoke('selectModel',{id:sid,provider:apiId})
await w.waitForTimeout(350)
const send=async msg=>{await $('#prompt').fill(msg);await $('#prompt').press('Enter');await w.waitForTimeout(280)}
const wait=async(fn,max=10000)=>{
 for(let i=0;i<max/120;i++){const s=await invoke('state');if(fn(s))return s;await w.waitForTimeout(120)}
 console.log((await body()).slice(-490))
 throw Error('timeout')
}
const shot=async n=>{await w.waitForTimeout(320);await w.screenshot({path:join(rev,n+'.png'),scale:'css',animations:'disabled'})}
const tab=key=>$('[data-tab='+key+']').click()
await writeFile(join(root,'notes.md'),'# Retail notes\none\ntwo\nInventory selection for search\n')
await writeFile(join(root,'.env'),'do not read')
await writeFile(join(root,'data.csv'),'Item,Note\r\n"Tea, black","He said ""yes"""\r\nCoffee,"line one\nline two"')
await mkdir(join(root,'docs'))
await writeFile(join(root,'docs','review.txt'),'Inventory threshold = 3\n')
await $('#more-session').click()
await $('#session-menu').waitFor()
await shot('session-options')
await $('#settings').click()
await $('#settings-dialog').waitFor()
await w.keyboard.press('Escape')
assert.equal(await $('#session-menu').isVisible(),false)
await $('#prompt').fill('查一下@doc')
await $('#file-hints [role=option]').first().waitFor()
await $('#prompt').press('Enter')
await $('#file-hints [role=option]').filter({hasText:'review.txt'}).waitFor()
await $('#prompt').press('Tab')
await w.waitForFunction(()=>document.getElementById('prompt').value.includes('threshold = 3'))
assert.equal(calls,0)
await $('#prompt').fill('mail@example')
assert.equal(await $('#file-hints').isVisible(),false)
await $('#prompt').fill('@')
await $('#file-hints').waitFor()
assert.doesNotMatch(await $('#file-hints').innerText(),/\.env/)
await shot('mention')
await $('#prompt').press('Escape')
await $('#prompt').fill('')
console.log('PASS session menu, @ path completion, no automatic send')
if (macOS) {
  await w.keyboard.press('Meta+j')
  await $('#work-dock').waitFor()
  await w.keyboard.press('Meta+j')
  await $('#work-dock').waitFor({state:'hidden'})
}
await w.keyboard.press('Control+j')
await $('#work-dock').waitFor()
await tab('files')
await $('.desk-link').first().waitFor()
assert.doesNotMatch(await $('#dock-content').innerText(),/\.env/)
await $('.desk-filter').fill('inventory')
await $('.desk-filter').press('Enter')
await $('.desk-link').first().waitFor()
assert.equal(await $('.desk-link').count(),2)
await $('.desk-link').first().click()
await $('.desk-source mark').waitFor()
await $('.desk-source').evaluate(node=>{
 const sel=window.getSelection()
 const r=document.createRange()
 r.selectNodeContents(node.querySelector('mark'))
 sel.removeAllRanges()
 sel.addRange(r)
})
await w.getByText('引用到对话',{exact:true}).click()
const input=await $('#prompt').inputValue()
console.log(input)
assert.match(input,/Inventory/)
assert.doesNotMatch(input,/Retail/)
assert.equal(calls,0)
await assert.rejects(invoke('inspectWorkspace',{id:sid,path:'.env',mode:'text'}))
await assert.rejects(invoke('inspectWorkspace',{id:sid,path:'../studio.json',mode:'text'}))
await tab('files')
await $('.desk-link').filter({hasText:'data.csv'}).click()
await $('.desk-doc table').waitFor()
assert.deepEqual(await $('.desk-doc td').allTextContents(),['Tea, black','He said "yes"','Coffee','line one\nline two'])
await w.getByText('原文',{exact:true}).click()
assert.match(await $('.desk-source').textContent(),/Tea, black/)
await $('#dock-content').getByText('工具',{exact:true}).click()
await $('[data-tool=text_stats]').click({timeout:30000})
assert.equal(await $('[data-arg=path]').inputValue(),'data.csv')
await w.keyboard.press('Escape')
console.log('PASS CSV preview, raw text, tool path')
await tab('tools')
await $('[data-tool]').first().waitFor({state:'attached',timeout:30000})
console.log('tool count',await $('[data-tool]').count())
await $('.desk-filter').fill('sqlite')
await shot('files')
console.log('sqlite',await $('#dock-content').innerText())
await $('.desk-filter').fill('text_stats')
await $('[data-tool=text_stats]').click()
await $('#inspect-dialog').waitFor()
await $('[data-arg=path]').fill('notes.md')
await $('#tool-mode').click()
assert.equal(JSON.parse(await $('#tool-args').inputValue()).path,'notes.md')
await $('#tool-mode').click()
await $('#tool-test button.primary').click()
await $('#tool-preview .tool-facts').waitFor()
await $('#tool-raw').click()
await $('#tool-output').waitFor()
console.log((await $('#tool-output').inputValue()).slice(0,142))
await $('#tool-attach').click()
assert.match(await $('#prompt').inputValue(),/words|lines|bytes/i)
console.log('PASS file search, select, restricted path, tool discovery, form, JSON round trip, tool output to draft')
await $('#prompt').fill('')
await $('#dock-close').click()
const reviewId=await invoke('saveApi',{base:'http://127.0.0.1:'+local.address().port,protocol:'chat',auth:'none',model:'second',label:'Local reviewer',forChat:true})
await invoke('modifySession',{id:sid,roster:[reviewId],policy:'chat',budget:10,tools:[]})
const reviewSession=(await invoke('state')).sessions.find(s=>s.id===sid)
assert.equal(reviewSession.useMemory,false)
assert.equal(reviewSession.autoMemory,false)
for(const question of ['请做独立复核','Please provide an independent review']) {
  reviewModels=new Set()
  const n=(await invoke('state')).sessions[0].messages.length
  await send(question)
  await wait(s=>!s.running && s.sessions[0].messages.length>=n+2)
  const reply=(await invoke('state')).sessions[0].messages.at(-1)
  assert.equal(reply.state,'completed',reply.error||reply.text)
  assert.deepEqual([...reviewModels].sort(),['demo','second'])
}
reviewModels=null
console.log('PASS short Chinese and English review requests use both configured models')
await invoke('modifySession',{id:sid,roster:[],budget:6,tools:[],policy:'build',title:'Stock report'})
await send('Create the stock report as a Markdown table.')
await $('#pending-approvals .primary').waitFor()
assert.match(await $('#pending-approvals').innerText(),/新建 stock.md/)
assert.equal(await $('.review-details .added').innerText(),'+6')
assert.match(await $('.review-scope').innerText(),/变更.*有效至/s)
await $('.review-details summary').click()
assert.equal(await $('.review-details pre').isVisible(),false)
await $('.review-details summary').click()
await $('.review-details pre').press('Escape')
assert.equal(await w.evaluate(()=>document.activeElement.id),'prompt')
await shot('tool-review-zh')
await $('#pending-approvals .primary').click()
await wait(s=>!s.running)
await $('.file-card').click()
await $('.desk-doc table').waitFor()
assert.equal(await $('.desk-doc tbody td').count(),4)
assert.equal(await $('.desk-doc tbody td').last().textContent(),'18')
await w.mouse.move(100,80)
await shot('review-zh')
const stateAfter=(await invoke('state')).sessions[0]
assert.equal(stateAfter.messages.at(-1).changes.length,1)
assert.equal(stateAfter.messages.at(-1).tools[0].status,'completed')
assert.equal(typeof stateAfter.messages.at(-1).tools[0].duration,'number')
await tab('activity')
await $('.desk-step summary').click()
assert.match(await $('.desk-step').innerText(),/stock.md/)
await toggle()
await $('#dock-toggle').click()
await $('.desk-filename').first().click()
await $('.desk-doc table').waitFor()
await w.mouse.move(100,80)
await shot('review-en')
await $('#dock-content').getByText('Changes',{exact:true}).click()
await $('.desk-version').waitFor()
await $('#dock-close').click()
await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1024,768))
await $('.review-change').click()
await w.waitForTimeout(310)
const bounds=await $('#work-dock').boundingBox()
assert.ok(bounds.width>300 && bounds.x+bounds.width<=1024)
await shot('compact')
await $('.desk-version').waitFor()
assert.match(await $('.desk-version').innerText(),/Coffee/)
await $('.desk-version .desk-action').click()
await $('#confirm-action').click()
await wait(s=>s.sessions[0].messages.at(-1).changes[0].undone)
await $('#work-dock').waitFor({state:'hidden'})
await assert.rejects(stat(join(root,'stock.md')))
console.log('PASS approval, Markdown preview, bilingual activity, diff and undo')
await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1330,850))
await toggle()
await invoke('modifySession',{id:sid,policy:'chat'})
const beforeQueue=(await invoke('state')).sessions[0].messages.length
calls=0
prompts.length=0
await send('hold-1')
await wait(()=>blocked.length===1)
await send('time-2')
await send('time-3')
await wait(s=>s.sessions[0].queue?.length===2)
await $('#followups .desk-action').first().click()
// The IPC state can be one frame ahead of the rendered queue. A collapsed
// single row has an Edit icon in the same position as Move up on the next.
await $('#followups').getByRole('button',{name:/^(?:上移|Move up)$/}).click()
await wait(s=>s.sessions[0].queue[0].text==='time-3')
await $('#followups .queue-title').first().filter({hasText:'time-3'}).click()
await $('#queue-input').fill('time-edited')
await $('#queue-form button.primary').click()
await $('#queue-edit').waitFor({state:'hidden'})
await wait(s=>s.sessions[0].queue[0].text==='time-edited')
await $('#dock-toggle').click()
await shot('queue')
blocked.shift()()
await wait(s=>!s.running)
assert.equal(calls,1)
await $('#followups .desk-action').nth(1).click()
await wait(s=>!s.running && s.sessions[0].messages.length===beforeQueue+6)
assert.match(prompts[1],/time-edited/)
assert.match(prompts[2],/time-2/)
console.log('PASS queue, edit, move, pause, resume')
await send('hold-stop')
await wait(()=>blocked.length===1)
await send('must-not-run')
await $('#stop').click()
await wait(s=>!s.running)
blocked.shift()()
await w.waitForTimeout(500)
assert.equal(calls,4)
assert.ok((await invoke('state')).sessions[0].queuePaused)
await toggle()
assert.match(await body(),/Queue paused/)
await $('#followups .desk-row').last().locator('.icon').last().click()
await w.waitForTimeout(300)
assert.equal((await invoke('state')).sessions[0].queue.length,0)
console.log('PASS stop preserved item without sending, reload and remove')

await invoke('modifySession',{id:sid,policy:'build'})
await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,660))
const beforeDenial=calls
await $('#dock-toggle').click()
await $('#work-dock').waitFor()
await send('New stock report please')
await $('#pending-approvals .primary').waitFor()
await send('blocked-after-rejection')
await wait(s=>s.sessions[0].queue?.length===1)
assert.equal(await $('.review-position').innerText(),'1 / 2')
assert.equal(await $('#work-dock').isVisible(),false)
assert.match(await $('.review-heading').innerText(),/Create stock.md/)
const deny=$('.review-card .secondary')
assert.equal(await deny.innerText(),'Deny and stop')
assert.equal(await $('.review-card').evaluate(el=>{
  const rect=el.querySelector('.primary').getBoundingClientRect()
  const container=el.parentElement
  return rect.bottom<=container.getBoundingClientRect().bottom+1 &&
    rect.right<=window.innerWidth && el.scrollWidth<=el.clientWidth+1
}),true)
assert.match(await $('.review-details pre').innerText(),/^\+# Inventory/)
assert.equal(await $('#live-strip').isVisible(),false)
await shot('tool-review-en')
if (!macOS) {
  await $('#theme').click()
  for (const zoom of [1.25,1.5,1]) {
    await electron.evaluate(({BrowserWindow},factor)=>
      BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),zoom)
    await w.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth &&
      document.documentElement.scrollHeight<=innerHeight)
    for (const button of [deny,$('.review-card .primary')]) {
      await button.click({trial:true})
      assert.ok(await button.evaluate(b=>{
        const r=b.getBoundingClientRect()
        return r.top>=0 && r.left>=0 && r.bottom<=innerHeight && r.right<=innerWidth
      }))
    }
  }
  await shot('tool-review-dark')
  await $('#theme').click()
}
await deny.click()
await wait(s=>!s.running)
await w.waitForTimeout(400)
const after=(await invoke('state')).sessions[0]
assert.equal(after.queue.length,1)
assert.equal(after.queuePaused,true)
assert.ok(!prompts.some(p=>p.includes('blocked-after-rejection')))
await assert.rejects(stat(join(root,'stock.md')))
assert.equal(calls,beforeDenial+1)
assert.equal(after.messages.at(-1).state,'partial')
assert.deepEqual(after.messages.at(-1).tools.map(t=>t.status),['declined'])
assert.match(await $('.review-stopped').last().innerText(),/Skipped 1 more operation/)
await assert.rejects(stat(join(root,'second.md')))
await send('Create the stock report again')
await $('#pending-approvals .primary').waitFor()
await $('#stop').click()
await wait(s=>!s.running)
const interrupted=(await invoke('state')).sessions[0].messages.at(-1)
assert.equal(interrupted.state,'interrupted')
assert.equal(interrupted.tools.at(-1).status,'interrupted')
await assert.rejects(stat(join(root,'stock.md')))
await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1330,850))
console.log('PASS reviewed file diff, stop and denial in a batch, no queued replay')
await invoke('queuePrompt',{id:sid,action:'remove',key:after.queue[0].id})
await invoke('modifySession',{id:sid,policy:'chat'})
await send('code-scroll-check')
const blocks=$('#transcript .assistant').last().locator('.code-block')
const code=blocks.first().locator('pre')
await code.waitFor()
assert.ok(await code.evaluate(p=>p.clientHeight<=Math.min(innerHeight*.45,420)+1 &&
  p.scrollHeight>p.clientHeight && p.scrollWidth>p.clientWidth))
await code.hover()
await w.mouse.wheel(0,240)
await w.waitForFunction(()=>document.querySelector('#transcript .assistant:last-of-type .code-block pre')?.scrollTop>0)
const offset=await code.evaluate(p=>p.scrollTop)
blocked.shift()()
await wait(s=>!s.running)
await blocks.nth(1).waitFor()
assert.equal(await code.evaluate(p=>p.scrollTop),offset)
assert.ok(await blocks.nth(1).locator('pre').evaluate(p=>p.scrollHeight===p.clientHeight))
assert.equal(await code.textContent(),longCode)
// Capture the copy action without overwriting the user's clipboard.
await electron.evaluate(({clipboard})=>{
  clipboard.writeText=text=>{globalThis.copiedCode=text}
})
await blocks.first().locator('.code-bar button').first().click()
assert.equal(await electron.evaluate(()=>globalThis.copiedCode),longCode)
await blocks.first().locator('.page-run').click()
await w.frameLocator('#preview-slot iframe').getByText('Line 100',{exact:true}).waitFor()
console.log('PASS scrollable streamed code, preserved position, short code, full copy and HTML preview')
assert.deepEqual(errors,[])
}finally{
  for(const ok of blocked.splice(0))ok()
  local.closeAllConnections()
  local.close()
  await electron.close()
}
