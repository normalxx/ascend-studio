// Windows x64. Run with the Node executable from the same install.
// Uses an isolated Studio profile and the bundled Electron/Playwright.
import assert from 'node:assert/strict'
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'

const [install,model,backend]=process.argv.slice(2)
assert.ok(install && model && backend,'Pass the installation, model and expected backend')
const folder=await realpath(install)
const runtime=join(folder,'resources/runtime')
assert.equal(await realpath(process.execPath),await realpath(join(runtime,'node/node.exe')))
const load=file=>import(pathToFileURL(join(folder,'resources',file)))
const {_electron}=await load('runtime/browser/node_modules/playwright/index.mjs')
const {readModelProfile}=await load('app/src/models/gguf.mjs')
const profile=await readModelProfile(resolve(model))
const state=await mkdtemp(join(tmpdir(),'ascend-window-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
const errors=[]
let electron
try{
  await writeFile(join(state,'studio.json'),JSON.stringify({
    models:[{id:'check',label:'Local QA',path:profile.path,limits:{context:4096}}],
    selectedModel:'check',defaultLocalId:'check',browserEnabled:false
  }))
  electron=await _electron.launch({executablePath:join(folder,'Ascend Studio.exe'),
    env:{...env,ASCEND_STUDIO_STATE:state},args:[],timeout:60000})
  const page=await electron.firstWindow()
  const $=selector=>page.locator(selector)
  const get=()=>page.evaluate(()=>window.studio.invoke('state'))
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(30000)
  await $('[data-view="models"]').click()
  await $('#model-list button.primary').waitFor()
  assert.ok(!(await get()).engine)
  await $('#model-list button.primary').click()
  await page.waitForFunction(()=>!document.querySelector('#stop-model').disabled,null,{timeout:240000})
  const active=(await get()).engine
  assert.equal(active.backend,backend)
  assert.equal(active.selection.mode,'auto')
  assert.equal(active.context,4096)
  assert.ok(!active.selection.fallback)
  await $('#model-list button.icon').first().click()
  await $('#backend-status').waitFor({state:'visible'})
  assert.equal(await $('#backend-choice').inputValue(),'auto')
  const status=await $('#backend-status').textContent()
  assert.match(status,new RegExp(backend==='hip'?'ROCm':backend,'i'))
  assert.doesNotMatch(status,/[A-Z]:[\\/]|\b(?:https?|file):/i)
  console.log(JSON.stringify({backend,context:active.context,status}))
  await page.keyboard.press('Escape')
  await $('#create-session').click()
  await $('#prompt').fill('What is 31 + 48? Reply with the number only.')
  await $('#prompt').press('Enter')
  await page.waitForFunction(()=>{
    const last=document.querySelector('#transcript .assistant:last-of-type')
    return last && /\b79\b/.test(last.innerText) && !document.querySelector('#stop-model').disabled
  },null,{timeout:180000})
  await $('[data-view="models"]').click()
  await $('#model-list button.primary').click()
  await page.waitForFunction(()=>document.querySelector('#stop-model').disabled &&
    !document.querySelector('#model-list button.primary').disabled)
  assert.ok(!(await get()).engine)
  assert.deepEqual(errors,[])
  console.log('PASS installed UI, auto load, current backend, Enter, answer 79 and unload')
} catch(error){
  if(electron){
    const page=await electron.firstWindow().catch(()=>null)
    if(page)console.error('Visible status:',(await page.locator('body').innerText().catch(()=>'' )).slice(-360))
  }
  throw error
} finally {
  await electron?.close()
  await rm(state,{recursive:true,force:true,maxRetries:5,retryDelay:300})
}
