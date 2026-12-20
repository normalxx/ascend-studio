// Full installed-product smoke test. Only the synthetic fixture receives input.
import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {tmpdir} from 'node:os'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const modelPath=process.env.ASCEND_TEST_NVFP4
assert(modelPath && process.argv[2],'Set ASCEND_TEST_NVFP4 and pass the installed Studio exe')
const state=await mkdtemp(join(tmpdir(),'ascend-installed-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}={...process.env,ASCEND_STUDIO_STATE:state}
const model={id:'gpu',path:resolve(modelPath),placement:'cuda',label:'Qwen4 NVFP4',
  limits:{context:8192,max:1024,explicitMax:true,autoContinue:false}}
let app,form,w
try {
  const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  const exe=join(state,'WindowFixture.exe')
  execFileSync(csc,['/nologo','/codepage:65001','/target:winexe','/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll','/out:'+exe,resolve('tests/hardware/desktop-fixture.cs')])
  await writeFile(join(state,'studio.json'),JSON.stringify({version:7,models:[model],selectedModel:model.id,
    preferred:'local',defaultLocalId:model.id}))
  app=await _electron.launch({executablePath:resolve(process.argv[2]),args:[],env,timeout:40000})
  w=await app.firstWindow()
  w.setDefaultTimeout(18000)
  const errors=[]
  w.on('pageerror',e=>errors.push(e.message))
  const $=selector=>w.locator(selector)
  await $('#create-session').click()
  await $('#quick-model').click()
  await $('#model-choices .model-choice').first().click()
  await w.waitForFunction(async()=>!!(await window.studio.invoke('state')).engine,null,{timeout:85000})
  form=spawn(exe,[],{windowsHide:false})
  await w.waitForTimeout(1500)
  await $('#desktop-assist').click()
  const dialog=$('.desktop-panel')
  const title='Ascend Test '+form.pid
  const option=dialog.locator('option').filter({hasText:title})
  await dialog.locator('select').selectOption(await option.getAttribute('value'))
  await dialog.locator('div').nth(1).locator('button').first().click()
  await dialog.locator('div').nth(1).locator('button').last().click()
  await dialog.locator('img').waitFor()
  await dialog.locator('textarea').fill('请按顺序点击计算器的 2、7、×、1、3、= 六个按钮，计算 27 × 13。')
  await dialog.locator('div').nth(2).locator('button').last().click()
  await dialog.locator('li').nth(5).waitFor({timeout:47000})
  assert.equal(await dialog.locator('li').count(),6)
  await dialog.locator('.primary').click()
  await dialog.locator('[role=status]').filter({hasText:'351'}).waitFor()
  assert.equal(await dialog.locator('li.done').count(),6)
  assert(await dialog.locator('.primary').isDisabled())
  await dialog.locator('button').first().click()
  await $('#quick-model').click()
  await $('#model-choices .detach').click()
  await w.waitForFunction(async()=>!(await window.studio.invoke('state')).engine)
  assert.deepEqual(errors,[])
  console.log('PASS installed UI, CUDA, scoped preview, plan, explicit approval, 351, one use, unload')
} catch (e) {
  if(w)console.log(await w.locator('.desktop-panel [role=status]').allTextContents())
  throw e
} finally {
  form?.kill()
  await app?.close()
  await rm(state,{recursive:true,force:true,maxRetries:6})
}
