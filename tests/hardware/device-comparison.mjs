// Run the installed graph workers from the real desktop using isolated data.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'
const state=await mkdtemp(join(tmpdir(),'ascend-comparison-'))
const {ELECTRON_RUN_AS_NODE,...env}={...process.env,ASCEND_STUDIO_STATE:state}
delete env.ASCEND_RUNTIME_ROOT
const model={id:'test',label:'Test GGUF',path:resolve(process.argv[2])}
const args=process.argv[3]?[]:[resolve('.')]
await writeFile(join(state,'studio.json'),JSON.stringify({models:[model],selectedModel:model.id,defaultLocalId:model.id}))
let electron
try {
  electron=await _electron.launch({executablePath:resolve(process.argv[3]??createRequire(import.meta.url)('electron')),args,env,timeout:45000})
  const page=await electron.firstWindow()
  const $=selector=>page.locator(selector)
  const invoke=(name,args)=>page.evaluate(([n,v])=>window.studio.invoke(n,v),[name,args])
  const errors=[]
  page.on('pageerror',e=>{errors.push(e.message);console.log('pageerror',e.message)})
  page.setDefaultTimeout(22000)
  if(process.env.ASCEND_TEST_LOCALE==='en'){
    await Promise.all([page.waitForEvent('load'),$('#language').click()])
    await page.waitForFunction(()=>document.querySelector('#measure-device')?.textContent==='Compare devices')
  }
  await $('#create-session').click()
  await $('#quick-model').click()
  await $('.model-line').filter({hasText:'Test GGUF'}).locator('button').last().click()
  await $('#window-size').fill('8192')
  await $('#measure-device').click()
  await $('#measure-result').getByText(/1 \/ /).waitFor()
  assert.ok(await $('#limits-save').isDisabled())
  await assert.rejects(invoke('startModel',{id:model.id}),/操作/)
  await $('#measure-device').click()
  const stopped=()=>page.waitForFunction(()=>!document.querySelector('#limits-save').disabled,undefined,{timeout:620000})
  await stopped()
  assert.equal((await invoke('state')).models[0].calibration,undefined)
  assert.ok(!(await invoke('state')).engine)
  console.log('PASS stop during device test, no auto-load or persisted choice')
  await $('#measure-device').click()
  await page.waitForFunction(()=>document.querySelector('#limits-save').disabled)
  await stopped()
  await $('#measure-result summary').click()
  assert.ok(await $('.device-score').count()>=2)
  assert.equal(await $('.device-score.preferred').count(),1)
  console.log('Device comparison',await $('#measure-result').innerText())
  assert.ok((await $('#measure-result').innerText()).includes('tok/s'))
  const bounds=await $('#limits-dialog').boundingBox(),save=await $('#limits-save').boundingBox()
  assert.ok(save.y>bounds.y && save.y+save.height<=bounds.y+bounds.height)
  if(process.env.ASCEND_TEST_CAPTURES)
    await $('#limits-dialog').screenshot({path:join(process.env.ASCEND_TEST_CAPTURES,'compare.png')})
  await $('#limits-save').click()
  await $('#limits-dialog').waitFor({state:'hidden'})
  const saved=(await invoke('state')).models[0]
  assert.equal(saved.placement,'auto')
  assert.equal(saved.calibration?.context,8192)
  await assert.rejects(invoke('saveLimits',{id:saved.id,local:true,context:8192,
    max:null,placement:'auto',calibration:'forged'}),/已失效/)
  assert.equal((await invoke('state')).models[0].calibration?.key,saved.calibration.key)
  assert.ok(!(await invoke('state')).engine)
  const started=await invoke('startModel',{id:saved.id})
  assert.equal(started.engine.backend,saved.calibration.backend)
  assert.equal(started.engine.device,saved.calibration.device)
  await assert.rejects(invoke('compareDevices',{id:saved.id,context:8192}),/卸载/)
  await invoke('stopModel',{})
  assert.ok(!(await invoke('state')).engine)
  assert.deepEqual(errors,[])
  console.log('PASS compare, save, measured automatic choice, active model guard and unload',started.engine.backend,started.engine.device)
}finally{
  await electron?.close()
  await rm(state,{recursive:true,force:true,maxRetries:6})
}
