// Run with the Node binary from an isolated Windows x64 installation.
// Only the two provided local GGUF files are used. The fixture has no external dependencies.
import assert from 'node:assert/strict'
import {mkdtemp,realpath,rm,writeFile,mkdir,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve,basename} from 'node:path'
import {pathToFileURL} from 'node:url'
const [install,first,second,lang='zh']=process.argv.slice(2)
assert.ok(install && first && second && first!==second && ['zh','en'].includes(lang))
import {paths,specs,source,tests,question,english,unseen} from '../fixtures/order-modules.mjs'
const folder=await realpath(install)
const runtime=join(folder,'resources/runtime')
assert.equal(await realpath(process.execPath),await realpath(join(runtime,'node/node.exe')))
const load=file=>import(pathToFileURL(join(folder,'resources',file)))
const {_electron}=await load('runtime/browser/node_modules/playwright/index.mjs')
const {readModelProfile}=await load('app/src/models/gguf.mjs')
const {evaluateCases}=await load('app/src/core/checked-edit.mjs')
const models=await Promise.all([first,second].map(async(file,i)=>{
  const {path}=await readModelProfile(resolve(file))
  return {id:i?'second':'first',label:basename(path,'.gguf'),path,limits:{context:8192}}
}))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
const shots=env.ASCEND_TEST_CAPTURES
const state=await mkdtemp(join(tmpdir(),'ascend-team-'))
const errors=[]
let electron,page,phase='boot'
try{
  await writeFile(join(state,'studio.json'),JSON.stringify({
    models,selectedModel:'first',defaultLocalId:'first',browserEnabled:false
  }))
  electron=await _electron.launch({executablePath:join(folder,'Ascend Studio.exe'),
    env:{...env,ASCEND_STUDIO_STATE:state},args:[],timeout:60000})
  page=await electron.firstWindow()
  page.setDefaultTimeout(24000)
  page.on('pageerror',e=>errors.push(e.message))
  await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1260,902))
  const $=s=>page.locator(s)
  const call=(a,b={})=>page.evaluate(([x,y])=>window.studio.invoke(x,y),[a,b])
  const waitForState=async(test,timeout)=>{
    const end=Date.now()+timeout
    do {
      const s=await call('state')
      if(test(s))return s
      await page.waitForTimeout(350)
    } while (Date.now()<end)
    throw Error('Timed out during '+phase)
  }
  const shot=async name=>{
    if(!shots)return
    await mkdir(shots,{recursive:true})
    await page.mouse.move(80,80)
    await page.waitForTimeout(300)
    // Capture the full native window, including controls at non-default zoom.
    const png=await electron.evaluate(async({BrowserWindow})=>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'))
    await writeFile(join(shots,'team-'+lang+'-'+name+'.png'),Buffer.from(png,'base64'))
  }
  await $('#create-session').waitFor()
  if((await page.evaluate(()=>document.documentElement.lang)).toLowerCase().startsWith('en')!==(lang==='en')){
    await Promise.all([page.waitForEvent('load'),$('#language').click()])
    await $('#create-session').waitFor()
  }
  phase='local workers'
  for(const m of models)await call('startModel',{id:m.id,helper:m.id==='second',backend:'cpu',context:8192})
  const active=await call('state')
  for(const runner of [active.engine,active.helper]){
    assert.equal(runner.backend,'cpu')
    assert.equal(runner.context,8192)
  }
  phase='session'
  await $('#create-session').click()
  await $('#prompt').waitFor()
  const {id,workspace}= (await call('state')).sessions[0]
  assert.equal(await realpath(workspace),await realpath(join(state,'projects','scratch')))
  assert.equal(resolve(workspace),resolve(state,'projects','scratch'))
  for(const sub of ['src','test'])await mkdir(join(workspace,sub))
  const contents=names=>Promise.all(names.map(name=>readFile(join(workspace,name),'utf8')))
  for(const [names,strings] of [[paths,source],[specs,tests]]){
    for(const [i,name] of names.entries())await writeFile(join(workspace,name),strings[i],{flag:'wx'})
  }
  await call('selectModel',{id,provider:'local',localId:'first'})
  await call('modifySession',{id,policy:'auto',roster:['helper'],width:2,autoMemory:false,useMemory:false,tools:[],parallelEdits:true,budget:6})
  await call('taskAccess',{id,access:'ask',location:'local',offline:true})
  const s=(await call('state')).sessions[0]
  assert.ok(s.offline && s.access==='ask' && s.location==='local' && !s.tools.length)
  assert.deepEqual(s.roster,['helper'])
  console.log('Configured local pair, context 8192, offline, ask, six requests')
  phase='parallel'
  await $('#prompt').fill(lang==='en'?'Work in parallel. '+english:'请并行'+question)
  const t=Date.now()
  await $('#prompt').press('Enter')
  const pending=await waitForState(x=>x.approvals.length || (
    !x.running && x.sessions[0].messages.length>=2 && x.sessions[0].messages.at(-1)?.state!=='running'),460000)
  phase='permission'
  assert.equal(pending.approvals.length,1)
  assert.equal(pending.running,id)
  const req=pending.approvals[0]
  assert.equal(req.sessionId,id)
  for(const p of paths)assert.ok(req.detail.includes(p))
  for(const p of specs)assert.ok(!req.detail.includes(p))
  assert.deepEqual(await contents(paths),source)
  assert.deepEqual(await contents(specs),tests)
  await $('#pending-approvals .primary').waitFor()
  assert.equal(await $('#pending-approvals .primary').count(),1)
  const picker=$('.review-picker select')
  await picker.waitFor()
  assert.equal(await picker.locator('option').count(),2)
  const group=$('.review-group')
  const visibleActions=async()=>{
    const ok=await group.evaluate(card=>{
      const bound=card.parentElement.getBoundingClientRect()
      return Array.from(card.querySelectorAll('button,select,pre')).every(ctrl=>{
        const r=ctrl.getBoundingClientRect()
        return r.bottom<=bound.bottom+1 && r.top>=bound.top-1 && r.height>22 &&
          r.bottom<=innerHeight+1 && r.right<=innerWidth+1 &&
          ctrl.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2))
      })
    })
    assert.ok(ok,'Approval actions not fully visible')
  }
  await visibleActions()
  assert.match(await $('.review-file-diff pre').textContent(),/subtotal|credit/)
  await shot('approval')
  await picker.selectOption('1')
  assert.ok((await picker.inputValue())==='1')
  await visibleActions()
  const nextPatch=await $('.review-file-diff pre').textContent()
  assert.ok(nextPatch.includes('credit') || nextPatch.includes('subtotal'))
  await shot('approval-second')
  await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,660))
  await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5))
  await page.waitForTimeout(400)
  await visibleActions()
  await shot('compact')
  await electron.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.webContents.setZoomFactor(1)
    win.setSize(1260,902)
  })
  await page.waitForTimeout(350)
  await visibleActions()
  assert.deepEqual(await contents(paths),source)
  assert.equal((await call('state')).approvals[0].id,req.id)
  await $('#pending-approvals .primary').click()
  phase='recheck'
  const done=await waitForState(x=>!x.running||x.approvals.some(p=>p.id!==req.id),45000)
  assert.equal(done.running,null)
  assert.equal(done.approvals.length,0)
  const m=done.sessions[0].messages.at(-1)
  assert.equal(m.state,'completed')
  assert.equal(m.changes.length,2)
  assert.equal(m.flow.peak,2)
  assert.deepEqual(m.tools.filter(x=>x.name==='run_tests'&&x.stage==='saved').map(x=>x.checks?.passed),[10])
  const [a,b]=m.flow.tasks.slice(0,2).map(task=>task.attempts[0])
  assert.notEqual(a.model,b.model)
  const overlap=Math.min(a.end,b.end)-Math.max(a.start,b.start)
  assert.ok(overlap>0)
  const steps=$('#transcript .step-link').last()
  const badge=await steps.textContent()
  console.log('Saved',JSON.stringify({ms:Date.now()-t,overlap,requests:m.requests,badge,tools:m.tools.map(x=>[x.name,x.stage,x.status,x.checks?.passed])}))
  assert.match(badge,/10\s*\/\s*10/)
  assert.deepEqual(await contents(specs),tests)
  const changes=await contents(paths)
  const held=await evaluateCases(runtime,new Map(paths.map((p,i)=>[p,changes[i]])),unseen,AbortSignal.timeout(10000))
  assert.equal(held.passed,60)
  await steps.scrollIntoViewIfNeeded()
  await shot('verified')
  await steps.click()
  await shot('activity')
  phase='undo'
  await $('.review-change').first().click()
  await $('.desk-version .desk-action').last().click()
  await $('.restore-apply').waitFor()
  assert.equal(await $('.restore-file').count(),2)
  await shot('undo')
  await $('.restore-apply').click()
  await $('#confirm-action').click()
  await $('.restore-list').waitFor({state:'hidden'})
  assert.deepEqual(await contents(paths),source)
  assert.deepEqual(await contents(specs),tests)
  phase='unload'
  await call('stopModel',{helper:true})
  await call('stopModel')
  const clean=await call('state')
  assert.ok(!clean.helper && !clean.engine && !clean.running)
  assert.deepEqual(errors,[])
  console.log('PASS installed desktop',lang,'approval 1, held 60/60, two restored, no errors, both unloaded')
} catch(e) {
  console.error(phase,errors)
  if(page){
    console.error('Visible:',(await page.locator('body').innerText({timeout:3000}).catch(()=>'' )).slice(-700))
    if(shots)await page.screenshot({path:join(shots,'team-'+lang+'-diagnostic.png')}).catch(()=>{})
  }
  throw e
} finally {
  await electron?.close()
  await rm(state,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
