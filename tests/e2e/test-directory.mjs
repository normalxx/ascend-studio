import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-directory-ui-'))
const turns=[]
const steps=[['list_files',{path:'reports',start:501,limit:1}]]
const local=createServer(async(req,res)=>{
  if(req.url!=='/v1/chat/completions')return res.writeHead(404).end()
  let body=''
  for await(const chunk of req)body+=chunk
  const {messages}=JSON.parse(body)
  turns.push(messages)
  const next=turns.length===1
  const message=next?{role:'assistant',tool_calls:steps.map(([name,args],i)=>({
    id:'step_'+i,type:'function',function:{name,arguments:JSON.stringify(args)},
  }))}:{role:'assistant',content:'报表目录里第 501 项是 z-交付清单.csv。'}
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
  const path=join(workspace,'reports')
  await mkdir(path)
  for(let i=0;i<500;i+=25)await Promise.all(Array.from({length:25},(_,j)=>
    writeFile(join(path,String(i+j).padStart(3,'0')+'-sales.csv'),'')))
  await writeFile(join(path,'z-交付清单.csv'),'item,units\nsample,27')
  await writeFile(join(path,'.env.local'),'hidden')
  const prompt=$('#prompt'),items=$('.desk-list .desk-link'),pager=$('.folder-pager')
  const range=async value=>pager.getByText(value,{exact:true}).waitFor()
  const closeDock=async()=>{
    if(await $('#work-dock').isVisible())await $('#dock-toggle').click()
  }
  await prompt.fill('@reports/销售')
  await prompt.fill('@reports/交付')
  await $('#file-hints [role=option]').filter({hasText:'z-交付清单.csv'}).waitFor()
  await prompt.press('Tab')
  const file=$('#draft-files .file-open')
  await file.waitFor()
  assert.equal(await file.getAttribute('title'),'reports/z-交付清单.csv')
  await file.click()
  assert.match(await $('.file-preview pre').innerText(),/sample,27/)
  await w.keyboard.press('Escape')
  await file.hover()
  await $('#draft-files .file-remove').click()
  assert.equal((await invoke('state')).sessions[0].messages.length,0)
  assert.equal(turns.length,0)
  await prompt.fill('保留草稿')
  await $('#dock-toggle').click()
  await $('[data-tab=files]').click()
  await items.filter({hasText:'reports'}).first().click()
  await range('1–60 / 501')
  assert.ok(await pager.locator('button').first().isDisabled())
  await pager.locator('button').last().click()
  await range('61–120 / 501')
  await items.first().click()
  await $('.desk-back').click()
  await range('61–120 / 501')
  await writeFile(join(path,'000-addition.csv'),'added')
  await pager.locator('button').last().click()
  await range('1–60 / 502')
  assert.equal(await $('.desk-list [aria-current]').count(),0)
  assert.match(await $('.desk-list').innerText(),/目录有变化/)
  await rm(join(path,'000-addition.csv'))
  await $('.desk-filter').fill('sales')
  await $('.desk-filter').fill('交付')
  await range('1–1 / 1')
  assert.equal(await items.count(),1)
  await items.first().click()
  await $('.desk-doc table').getByText('sample',{exact:true}).waitFor()
  await $('.desk-back').click()
  await range('1–1 / 1')
  assert.equal(await $('.desk-filter').inputValue(),'交付')
  assert.equal(await prompt.inputValue(),'保留草稿')
  await closeDock()
  await invoke('modifySession',{id,roster:[],tools:[],autoMemory:false,useMemory:false,policy:'plan',budget:6})
  const provider=await invoke('saveApi',{base:'http://127.0.0.1:'+local.address().port,
    protocol:'chat',auth:'none',model:'local-test',label:'Local test',forChat:true})
  await invoke('selectModel',{id,provider})
  await $('#prompt').waitFor()
  await prompt.fill('请查看 reports 目录的第 501 项。')
  await prompt.press('Enter')
  let m
  for(let i=0;i<180;i++) {
    const s=await invoke('state')
    m=s.sessions[0].messages.at(-1)
    if(!s.running && m?.role==='assistant' && m.state!=='running')break
    await w.waitForTimeout(100)
  }
  assert.ok(m.tools[0],JSON.stringify({state:m.state,text:m.text,error:m.error,turns:turns.length,policy:m.policy}).slice(0,270))
  assert.equal(m.tools[0].listing.start,501)
  assert.equal(turns.length,2)
  assert.match(JSON.stringify(turns[1]),/z-交付清单/)
  assert.doesNotMatch(JSON.stringify(turns[1]),/\.env\.local/)
  for(const lang of ['zh','en']){
    if(lang==='en')await Promise.all([w.waitForEvent('load'),$('#language').click()])
    await closeDock()
    await $('#dock-toggle').click()
    await $('[data-tab=activity]').click()
    const detail=$('.desk-step').first()
    if(!await detail.evaluate(el=>el.open))await detail.locator('summary').click()
    const see=detail.locator('button').filter({hasText:/501–501/})
    await see.waitFor()
    assert.equal(await detail.getByText(/^(引用结果|Add result)$/).count(),0)
    await see.click()
    await range('481–501 / 501')
    assert.equal(await items.count(),21)
    assert.equal(await items.last().innerText(),'z-交付清单.csv')
    assert.equal(await pager.locator('button').last().isDisabled(),true)
    assert.doesNotMatch(await $('#dock-content').innerText(),/\.env\.local|只显示前|first 500/)
    assert.ok(await items.last().evaluate(node=>{
      const r=node.getBoundingClientRect()
      return node===document.activeElement&&node.getAttribute('aria-current')==='true'&&
        r.top>=document.querySelector('.folder-pager').getBoundingClientRect().bottom&&
        r.bottom<=document.querySelector('.desk-list').getBoundingClientRect().bottom+1
    }))
    await w.mouse.move(100,85)
    await capture('folder-page-'+lang)
  }
  assert.deepEqual(errors,[])
  assert.equal(turns.length,2)
  console.log('PASS bilingual folder pages, activity deep link, refresh on changes, filter and @ beyond first 500')
}finally{
  await app.close()
  local.close()
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
