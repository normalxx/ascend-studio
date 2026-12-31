// Exercises model settings in an isolated real Electron window. Only the file
// picker result is provided by the harness. All loading and inference is real.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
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
  const drawing=await page.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=640
    canvas.height=320
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    ctx.fillStyle='white'
    ctx.fillRect(0,0,640,320)
    ctx.fillStyle='#0041ff'
    ctx.fillRect(40,22,560,74)
    ctx.fillStyle='#111'
    ctx.font='bold 145px Arial'
    ctx.textAlign='center'
    ctx.fillText('5724',320,255)
    return canvas.toDataURL('image/png')
  })
  const png=join(state,'card-private-name.png')
  await writeFile(png,Buffer.from(drawing.split(',')[1],'base64'))
  const attached=async()=>{
    await $('#pending-picture').waitFor({timeout:6500})
    assert.match(await $('#picture-label').innerText(),/640 × 320/)
    assert.equal(await $('#picture-thumbnail').getAttribute('src'),drawing)
  }
  const input=async()=>{
    await $('#attach').click()
    await attached()
  }
  const paste=async()=>{
    await page.evaluate(data=>{
      const raw=Uint8Array.from(atob(data.split(',')[1]),x=>x.charCodeAt(0))
      const dt=new DataTransfer()
      dt.items.add(new File([raw],'pasted.png',{type:'image/png'}))
      const event=new ClipboardEvent('paste',{cancelable:true,clipboardData:dt})
      if(document.querySelector('#prompt').dispatchEvent(event))throw Error('Image not handled')
    },drawing)
    await attached()
  }
  const activeChat=(await invoke('state')).sessions[0]
  console.log('chat',activeChat.provider,activeChat.localId,active.pid)
  await invoke('selectModel',{id:activeChat.id,provider:'local',localId:model.id})
  await choose(png)
  try{
    await input()
    await $('#picture-remove').click()
    await $('#pending-picture').waitFor({state:'hidden'})
    await paste()
    assert.match(await $('#prompt').getAttribute('placeholder'),en?/picture/:/图片/)
    if(env.ASCEND_TEST_CAPTURES)await $('#chat-form').screenshot({
      path:join(env.ASCEND_TEST_CAPTURES,'attach-'+(en?'en':'zh')+'.png')})
    await $('#prompt').fill(en?
      'Reply with the four digits followed by the color of the top bar in English. Nothing else.':
      '图中四位数字和顶栏颜色是什么？只回答数字和中文颜色名称。')
    await $('#prompt').press('Enter')
    const until=Date.now()+120000
    let lastState
    for(;;){
      const s=await invoke('state')
      const turn=s.sessions[0].messages.at(-1)
      if(lastState!==turn?.state){
        console.log('turn',!!s.running,turn?.state)
        lastState=turn?.state
      }
      if(!s.running&&turn?.role==='assistant'&&turn.state!=='running')break
      if(Date.now()>until)throw Error('Visual turn timeout')
      await new Promise(done=>setTimeout(done,80))
    }
    await $('#pending-picture').waitFor({state:'hidden'})
    assert.equal(await $('#picture-thumbnail').getAttribute('src'),null)
    const snapshot=await invoke('state')
    const [user,answer]=snapshot.sessions[0].messages
    console.log(answer.state,answer.text,answer.error,answer.tools?.map(t=>t.name))
    assert.equal(answer.state,'completed')
    assert.match(answer.text,en?/5724\s*[,，]?\s*blue/i:/5724.{0,10}蓝/s)
    assert.ok(user.localOnly&&answer.localOnly&&answer.privateContext)
    assert.equal(answer.tools.length,1)
    assert.equal(answer.tools[0].name,'inspect_image')
    const persisted=await readFile(join(state,'studio.json'),'utf8')
    assert.doesNotMatch(JSON.stringify(snapshot)+persisted,/data:image|iVBORw0KGgo|card-private-name|pasted\.png/)
    await assert.rejects(invoke('run',{id:activeChat.id,text:'hi',picture:{pid:active.pid,url:'https://example.invalid'}}),/PNG|JPEG/)
    await assert.rejects(invoke('run',{id:activeChat.id,text:'hi',picture:{pid:active.pid+1,url:drawing}}),/变更/)
    console.log('PASS local image picker, remove, paste, send, history and stale guards')
    await input()
  }catch(err){
    console.log('toast',await $('#toast').innerText(),errors)
    throw err
  }
  await open()
  assert.equal(await $('#projector-choice').inputValue(),visionId)
  await $('#projector-choice').selectOption('')
  assert.equal(await $('#limits-save').innerText(),en?'Save and reload':'保存并重载')
  const plain=(await save()).engine
  assert.ok(plain.pid!==active.pid)
  assert.ok(!(await props(plain.endpoint)).image_input)
  assert.ok(!plain.tuning.vision)
  await $('#pending-picture').waitFor({state:'hidden'})
  await assert.rejects(invoke('attachment',{id:activeChat.id}),/视觉/)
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
