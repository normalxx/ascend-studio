// Exercises model settings in an isolated real Electron window. Only the file
// picker result is provided by the harness. All loading and inference is real.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const [file,projector,other,exe]=process.argv.slice(2)
const state=await mkdtemp(join(tmpdir(),'ascend-v-panel-'))
const {ELECTRON_RUN_AS_NODE,...env}={...process.env,ASCEND_STUDIO_STATE:state}
delete env.ASCEND_RUNTIME_ROOT
const en=env.ASCEND_TEST_LOCALE==='en'
const model={id:'chat',label:'Local GGUF',path:resolve(file)}
await writeFile(join(state,'studio.json'),JSON.stringify({models:[model],selectedModel:model.id,defaultLocalId:model.id}))
let electron
try{
  electron=await _electron.launch({executablePath:resolve(exe||createRequire(import.meta.url)('electron')),args:exe?[]:[resolve('.')],env,timeout:60000})
  const page=await electron.firstWindow()
  const $=selector=>page.locator(selector)
  const invoke=(name,args)=>page.evaluate(([n,v])=>window.studio.invoke(n,v),[name,args])
  const errors=[]
  page.on('pageerror',e=>{errors.push(e.message);console.log('pageerror',e.message)})
  page.setDefaultTimeout(60000)
  await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1260,805))
  if(en){
    await Promise.all([page.waitForEvent('load'),$('#language').click()])
    await page.waitForFunction(()=>document.querySelector('#measure-device')?.textContent==='Compare devices')
  }
  await $('#create-session').click()
  const open=async()=>{
    await $('#quick-model').click()
    await $('.model-line').filter({hasText:'Local GGUF'}).locator('button').last().click()
    await $('#vision-field').waitFor()
    assert.doesNotMatch(await $('#continuation-help').innerText(),/费用|charge/i)
    assert.equal(await $('#import-vision').innerText(),en?'Import projector':'导入视觉权重')
  }
  const choose=path=>electron.evaluate(({dialog},file)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})
  },resolve(path))
  const save=async()=>{
    await $('#limits-save').click()
    await $('#limits-dialog').waitFor({state:'hidden',timeout:180000})
    return invoke('state')
  }
  await open()
  assert.equal(await $('#projector-choice').inputValue(),'')
  assert.ok(!(await invoke('state')).engine)
  await choose(other)
  await assert.rejects(invoke('importVision',{id:model.id}),/匹配/)
  assert.equal((await invoke('modelProfile',{id:model.id})).projectors.length,0)
  await choose(projector)
  await $('#import-vision').click()
  await page.waitForFunction(()=>document.querySelector('#projector-choice').value!=='')
  const visionId=await $('#projector-choice').inputValue()
  await $('#backend-choice').selectOption(env.ASCEND_PLACEMENT||'cuda/CUDA0')
  await $('#window-size').fill('8192')
  if(env.ASCEND_TEST_CAPTURES)await $('#limits-dialog').screenshot({
    path:join(env.ASCEND_TEST_CAPTURES,'projector-'+(en?'en':'zh')+'.png')})
  const saved=await save()
  assert.equal(saved.models[0].visionId,visionId)
  assert.equal(saved.visionFiles,undefined)
  assert.ok(!saved.engine)
  const active=(await invoke('startModel',{id:model.id})).engine
  assert.equal(active.tuning.vision,true)
  assert.ok(!JSON.stringify(active).includes('mmproj'))
  const props=async endpoint=>(await (await fetch(endpoint+'/props')).json()).capabilities
  assert.ok((await props(active.endpoint)).image_input)
  console.log('PASS vision enabled from chat',active.backend,active.tuning.projectorDevice)
  await open()
  assert.equal(await $('#projector-choice').inputValue(),visionId)
  await $('#projector-choice').selectOption('')
  assert.equal(await $('#limits-save').innerText(),en?'Save and reload':'保存并重载')
  const plain=(await save()).engine
  assert.ok(plain.pid!==active.pid)
  assert.ok(!(await props(plain.endpoint)).image_input)
  assert.ok(!plain.tuning.vision)
  await open()
  await $('#projector-choice').selectOption(visionId)
  const again=await save()
  assert.ok(again.engine.pid!==plain.pid&&again.engine.tuning.vision)
  assert.equal(again.models[0].visionId,visionId)
  await invoke('stopModel',{})
  assert.ok(!(await invoke('state')).engine)
  assert.deepEqual(errors,[])
  console.log('PASS mismatched projector rejected, text-only reload, re-enable and unload',en?'en':'zh')
}finally{
  await electron?.close()
  await rm(state,{recursive:true,force:true,maxRetries:6})
}
