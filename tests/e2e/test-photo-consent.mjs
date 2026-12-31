import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {png} from '../fixtures/vision-card.mjs'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createRequire} from 'node:module'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

// No hardware, accounts or system clipboard. Only the explicitly selected
// loopback endpoint may receive this synthetic image, once after approval.
const requests=[]
const server=createServer(async(req,res)=>{
  let body=''
  for await(const chunk of req)body+=chunk
  requests.push({path:req.url,body})
  res.writeHead(200,{'content-type':'application/json'})
  res.end(JSON.stringify({choices:[{message:{role:'assistant',content:'Sample response.'}}]}))
}).listen(0,'127.0.0.1')
await once(server,'listening')
server.unref()
const base='http://127.0.0.1:'+server.address().port
const dir=await mkdtemp(join(tmpdir(),'ascend-attachment-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
const app=await _electron.launch({
  executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),
  args:process.argv[2]?[]:[resolve('.')],env:{...env,ASCEND_STUDIO_STATE:dir},timeout:50000,
})
try {
  const w=await app.firstWindow(),$=s=>w.locator(s),errors=[]
  const invoke=(name,data)=>w.evaluate(([k,v])=>window.studio.invoke(k,v),[name,data])
  const capture=async name=>{
    const folder=process.env.ASCEND_TEST_CAPTURES
    if(!folder)return
    await mkdir(folder,{recursive:true})
    await w.screenshot({path:join(folder,name+'.png'),animations:'disabled'})
  }
  w.setDefaultTimeout(16000)
  w.on('pageerror',e=>errors.push(e.message))
  await w.waitForFunction(async()=>!(await window.studio.invoke('state')).sessions.length)
  await $('#create-session').click()
  await $('#prompt').waitFor()
  const {id}=(await invoke('state')).sessions[0]
  const provider=await invoke('saveApi',{base,protocol:'chat',auth:'none',model:'reader-test',label:'Local test',forChat:true})
  await invoke('selectModel',{id,provider})
  await w.waitForFunction(async id=>(await window.studio.invoke('state')).sessions[0].provider===id,provider)
  // Paste only after the renderer has switched the draft's model binding.
  await $('#quick-model span').filter({hasText:'Local test'}).first().waitFor({state:'attached'})
  const attach=async()=>{
    await w.evaluate(bytes=>{
      const data=new DataTransfer()
      data.items.add(new File([Uint8Array.from(atob(bytes),c=>c.charCodeAt(0))],'private-photo.png',{type:'image/png'}))
      document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{cancelable:true,clipboardData:data}))
    },png().toString('base64'))
    const option=$('#picture-reader option').filter({hasText:'reader-test · 127.0.0.1:'})
    await option.waitFor({state:'attached'})
    const key=await option.getAttribute('value')
    assert.ok(key)
    await $('#picture-reader').selectOption(key)
    assert.equal(await $('#picture-reader').inputValue(),key)
  }
  await attach()
  const prompt=$('#prompt')
  for(const text of ['请分析图片，禁止联网。','Please describe this picture. Do not upload it.',
    '请识别这张图，不要把这张照片上传到云端。','请勿上传图片，只做文字识别。',
    '请描述图片，请不要将照片发送到云端。','Describe the picture without uploading it.']){
    await prompt.fill(text)
    assert.equal(await $('#send').isDisabled(),true)
    assert.match(await $('#picture-label').innerText(),/本机识别/)
    await prompt.press('Enter')
    assert.equal(await prompt.inputValue(),text)
    assert.equal(await $('#pending-picture').isVisible(),true)
    assert.equal((await invoke('state')).sessions[0].messages.length,0)
    assert.equal(requests.length,0)
  }
  await capture('image-local-only')
  const textFile=join(dir,'private-notes.txt')
  await writeFile(textFile,'PRIVATE_ATTACHMENT')
  await app.evaluate(({dialog},path)=>{
    const original=dialog.showOpenDialog
    dialog.showOpenDialog=async()=>{
      dialog.showOpenDialog=original
      return {canceled:false,filePaths:[path]}
    }
  },textFile)
  await $('#attach').click()
  await $('#draft-files .file-remove').waitFor({state:'attached'})
  await prompt.fill('Describe the image.')
  assert.equal(await $('#send').isDisabled(),true)
  assert.match(await $('#picture-label').innerText(),/分开发送/)
  await prompt.press('Enter')
  assert.equal(requests.length,0)
  assert.equal((await invoke('state')).sessions[0].messages.length,0)
  assert.equal(await prompt.inputValue(),'Describe the image.')
  assert.equal(await $('#pending-picture').isVisible(),true)
  await capture('image-separate')
  await $('#draft-files .file-ref').hover()
  await $('#draft-files .file-remove').click()
  assert.ok(await $('#send').isEnabled())
  await prompt.fill('Describe the color.')
  assert.ok(await $('#send').isEnabled())
  await $('#send').click()
  await $('#pending-approvals .primary').waitFor()
  assert.equal(requests.length,0)
  await $('#pending-approvals .secondary').click()
  await w.waitForFunction(async()=>!(await window.studio.invoke('state')).running)
  assert.equal(requests.length,0)
  await attach()
  await prompt.fill('One approved image.')
  await $('#send').click()
  await $('#pending-approvals .primary').waitFor()
  assert.equal(requests.length,0)
  await $('#pending-approvals .primary').click()
  await w.waitForFunction(async()=>!(await window.studio.invoke('state')).running)
  assert.equal(requests.length,1)
  assert.equal(requests[0].path,'/v1/chat/completions')
  assert.match(requests[0].body,/One approved image/)
  assert.match(requests[0].body,/data:image\//)
  assert.doesNotMatch(requests[0].body,/private-photo|Describe the color|PRIVATE_ATTACHMENT/)
  const snapshot=await invoke('state')
  assert.equal(snapshot.sessions[0].messages.at(-1).text,'Sample response.')
  assert.doesNotMatch(JSON.stringify(snapshot),/private-photo|data:image\//)
  assert.deepEqual(errors,[])
  console.log('PASS local-only image drafts, rejection, one-shot consent and no history transfer')
} finally {
  server.closeAllConnections()
  server.close()
  await app.close()
  await rm(dir,{recursive:true,force:true,maxRetries:4})
}
