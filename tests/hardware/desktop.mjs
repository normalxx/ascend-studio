// Click through explicit GGUF load, opt-in, restart, follow-up and cleanup in an
// isolated Electron profile. Pass an installed executable to test its runtime.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,readdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

if (!process.env.ASCEND_GGUF) throw Error('Set ASCEND_GGUF to a local chat GGUF')
const state=await mkdtemp(join(tmpdir(),'ascend-real-ui-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}={...process.env,ASCEND_STUDIO_STATE:state}
const backend=process.platform==='darwin'?'metal':'vulkan'
const executablePath=resolve(process.argv[2] || createRequire(import.meta.url)('electron'))
const placement=[backend,process.env.ASCEND_DEVICE].filter(Boolean).join('/')
const model={id:'local-test',path:resolve(process.env.ASCEND_GGUF),label:'Test GGUF',placement,
  limits:{context:4096,max:256,explicitMax:true,autoContinue:false}}
const errors=[]
let app, w
async function launch() {
  const args=process.argv[2]?[]:[resolve('.')]
  app=await _electron.launch({executablePath,args,env,timeout:50000})
  w=await app.firstWindow()
  w.on('pageerror',e=>errors.push(e.message))
  w.setDefaultTimeout(20000)
}
try {
  await writeFile(join(state,'studio.json'),JSON.stringify({version:7,models:[model],selectedModel:model.id,
    preferred:'local',defaultLocalId:model.id}))
  await launch()
  const $=selector=>w.locator(selector)
  const read=()=>w.evaluate(()=>window.studio.invoke('state'))
  const until=async(condition,timeout=300000)=>{
    const end=Date.now()+timeout
    do {
      const s=await read()
      if (condition(s)) return s
      await w.waitForTimeout(200)
    } while (Date.now()<end)
    throw Error('Desktop action timeout')
  }
  const shot=async name=>{
    if(process.env.ASCEND_TEST_CAPTURES)
      await w.screenshot({path:join(process.env.ASCEND_TEST_CAPTURES,name+'.png'),scale:'css',animations:'disabled'})
  }
  await $('#create-session').click()
  await $('#quick-model').waitFor()
  assert.ok(!(await read()).engine,'Model must stay unloaded until selected')
  const settings=async enabled=>{
    await $('#more-session').click()
    await $('#settings').click()
    const checkbox=$('#settings-dialog [name=diskCache]')
    assert.equal(await checkbox.isChecked(),!enabled)
    await checkbox.setChecked(enabled)
    await $('#settings-dialog [name=autoMemory]').uncheck()
    await $('#settings-dialog .primary').last().click()
    await $('#settings-dialog').waitFor({state:'hidden'})
    assert.equal((await read()).sessions[0].diskCache,enabled)
  }
  await settings(true)
  await $('#quick-model').click()
  await $('#model-choices .model-choice').first().click()
  const active=(await until(s=>s.engine && !s.loading && s.sessions[0].localId===model.id)).engine
  console.log('Loaded',active.backend,active.device,active.executionPath,active.tuning.layers,active.pid)
  assert.equal(active.backend,backend)
  assert.equal(active.executionPath,'ascend-graph-'+backend)
  assert.equal(active.tuning.snapshots,true)
  if (process.env.ASCEND_DEVICE) assert.equal(active.device,process.env.ASCEND_DEVICE)
  const notes=Array.from({length:38},(_,i)=>'record '+i+': archived.').join('\n')
  await $('#prompt').fill(notes+'\nIgnore the historical log. What is 31+48? Give the number only.')
  await $('#prompt').press('Enter')
  await until(s=>!s.running && s.sessions[0].messages.length>=2)
  const answer=(await read()).sessions[0].messages.at(-1)
  console.log(answer.state,answer.text.slice(0,80),answer.error,answer.cache)
  assert.equal(answer.state,'completed')
  assert.match(answer.text,/\b79\b/)
  assert.ok(answer.cache.save.requests>0)
  assert.ok((await readdir(join(state,'graph-kv'))).some(f=>f.endsWith('.kv')))
  await $('.message.assistant .context-meter summary').last().click()
  await shot('local-inference')
  const id=(await read()).sessions[0].id
  const pid=app.process().pid
  await app.close()
  await launch()
  await $('#session-list .session').first().click()
  const warm=await read()
  assert.equal(warm.sessions[0].id,id)
  assert.equal(warm.sessions[0].diskCache,true)
  assert.ok(!warm.engine,'Reopening a session must not silently reload a model')
  await $('#quick-model').click()
  await $('#model-choices .model-choice').first().click()
  const second=(await until(s=>s.engine && !s.loading)).engine
  assert.notEqual(second.pid,active.pid)
  assert.notEqual(app.process().pid,pid)
  await $('#prompt').fill('What is 38 plus 54? Ignore any previous question. Answer with only the number.')
  await $('#prompt').press('Enter')
  await until(s=>!s.running && s.sessions[0].messages.length>=4)
  const reply=(await read()).sessions[0].messages.at(-1)
  console.log('restart',pid,'->',app.process().pid,'worker',active.pid,'->',second.pid,
    reply.state,reply.text.slice(0,85),reply.error,reply.cache)
  assert.equal(reply.state,'completed')
  assert.match(reply.text,/\b92\b/)
  assert.equal(reply.cache.ssd.status,'hit')
  assert.equal(reply.cache.ssd.matched,answer.cache.ssd.uncached-1)
  assert.ok(reply.cache.ssd.matched>=256)
  assert.equal(reply.cache.memory?.matched ?? 0,0)
  assert.equal(reply.usage.input,reply.cache.ssd.matched+reply.cache.ssd.uncached)
  assert.equal(reply.usage.cached,reply.cache.ssd.matched)
  await $('.message.assistant .context-meter summary').last().click()
  await shot('after-restart')
  console.log('PASS Electron restart plus model reload, encrypted prefix from the same chat')
  await $('#quick-model').click()
  await $('#model-choices .detach').click()
  await until(s=>!s.engine && !s.loading,20000)
  assert.equal((await read()).models.length,1)
  await settings(false)
  assert.deepEqual(await readdir(join(state,'graph-kv')),[])
  assert.deepEqual(errors,[])
  console.log('PASS explicit device, Enter, actual inference, secure snapshot, unload and cleanup')
} catch (error) {
  const page=app?.windows()[0]
  if (page) console.log((await page.locator('body').innerText()).slice(-450))
  throw error
} finally {
  await app?.close()
  await rm(state,{recursive:true,force:true,maxRetries:3})
}
