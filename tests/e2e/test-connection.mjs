import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createRequire} from 'node:module'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const state=await mkdtemp(join(tmpdir(),'ascend-connection-'))
const {ELECTRON_RUN_AS_NODE,...env}={...process.env,ASCEND_STUDIO_STATE:state}
delete env.ASCEND_RUNTIME_ROOT
let release, app, pause=false, active=false, stopped=0, switched=0
const errors=[]
const server=createServer(async(req,res)=>{
  const reply=v=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(v))
  if(req.url==='/old/api/tags'){
    res.once("close",()=>{if(!res.writableEnded)switched++})
    release=()=>reply({models:[{name:'stale'}]})
    return
  }
  if(req.url==='/api/tags')return reply({models:[{name:'test:4b'}]})
  if(req.url==='/api/show')return reply({details:{family:'qwen'}})
  if(req.url!=='/api/chat')return res.writeHead(404).end()
  let raw=''
  for await (const c of req) raw+=c
  const body=JSON.parse(raw)
  if(pause) {
    pause=false
    active=true
    res.once('close',()=>{active=false;if(!res.writableEnded)stopped++})
    return
  }
  const msg=body.tools ? {tool_calls:[{function:{name:'probe_connection',arguments:{value:37}}}]} : {content:'OK'}
  reply({message:{role:'assistant',...msg},model:'test-served',done:true,done_reason:'stop',
    total_duration:3123000000,load_duration:1234000000,prompt_eval_duration:755000000,eval_duration:955000000})
}).listen(0,'127.0.0.1')
await once(server,'listening')
const base='http://127.0.0.1:'+server.address().port
try{
  app=await _electron.launch({executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),args:process.argv[2]?[]:[resolve('.')],env,timeout:45000})
  const w=await app.firstWindow(),$=s=>w.locator(s)
  w.setDefaultTimeout(14000)
  w.on('pageerror',err=>errors.push(err.message))
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,720))
  for(const language of ['zh','en']){
    await $('[data-view="models"]').click()
    await $('#add-api').click()
    await $('#preset').selectOption('Ascend Studio')
    assert.equal(await $('#request-path').textContent(),'/v1/chat/completions')
    await $('#preset').selectOption('Ollama')
    assert.equal(await $('#protocol').inputValue(),'ollama')
    assert.equal(await $('#request-path').textContent(),'/api/chat')
    await $('#base').fill(base+'/old/api')
    await $('#discover').click()
    for(let i=0;i<100&&!release;i++)await w.waitForTimeout(25)
    assert.ok(release)
    const was=switched
    await $('#base').fill(base+'/api/chat')
    for(let i=0;i<100&&switched===was;i++)await w.waitForTimeout(20)
    assert.equal(switched,was+1)
    await $('#discover').click()
    await w.waitForFunction(()=>document.querySelector('#api-model').value==='test:4b')
    release()
    release=null
    await w.waitForTimeout(120)
    assert.equal(await $('#api-model').inputValue(),'test:4b')
    const oldCount=stopped
    pause=true
    await $('#try-api').click()
    for(let i=0;i<100&&!active;i++)await w.waitForTimeout(20)
    assert.ok(active)
    await w.waitForFunction(()=>document.querySelector('#test-result').textContent.includes(' s'))
    assert.ok(await $('#try-tools').isDisabled())
    await $('#try-api').click()
    for(let i=0;i<100&&stopped===oldCount;i++)await w.waitForTimeout(20)
    assert.equal(stopped,oldCount+1)
    assert.ok(await $('#try-tools').isEnabled())
    await $('#try-api').click()
    await w.waitForFunction(()=>document.querySelector('#test-result').textContent.includes('test-served'))
    assert.match(await $('#test-result').textContent(),language==='zh'?/试推理成功/:/Reply received/)
    await $('#test-result summary').click()
    assert.match(await $('#test-result small').textContent(),language==='zh'?/模型加载 1234 ms/:/Load 1234 ms/)
    assert.ok(await $('#test-result small').isVisible())
    await $('#try-tools').click()
    await w.waitForFunction(()=>document.querySelector('#test-result').textContent.includes('test-served'))
    assert.match(await $('#test-result').textContent(),language==='zh'?/未执行/:/no execution/)
    assert.ok(await $('#api-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    if (language==='zh'){
      await $('#protocol').selectOption('chat')
      assert.equal(await $('#api-model').inputValue(),'')
      assert.equal(await $('#model-options option').count(),0)
      await $('#api-dialog [data-close]').click()
      await Promise.all([w.waitForEvent('load'),$('#language').click()])
    }else{
      await $('#save-api').click()
      await $('#api-dialog').waitFor({state:'hidden'})
      const rows=await w.evaluate(async()=>(await window.studio.invoke('state')).connections)
      assert.equal(rows.length,1)
      assert.equal(rows[0].protocol,'ollama')
      assert.equal(rows[0].base,base)
      assert.equal(rows[0].model,'test:4b')
      const settings=w.getByRole('button',{name:'Model settings',exact:true})
      await settings.click({timeout:5000})
      assert.ok(await $('#effort-field').isVisible())
      assert.equal(await $('#think-effort').inputValue(),'off')
      assert.deepEqual(await $('#think-effort option').allTextContents(),['Off or minimum','Model default'])
      await $('#think-effort').selectOption('provider')
      await $('#limits-save').click()
      await $('#limits-dialog').waitFor({state:'hidden'})
      const changed=await w.evaluate(async()=>(await window.studio.invoke('state')).connections[0])
      assert.equal(changed.effort,'provider')
      await settings.click()
      assert.equal(await $('#think-effort').inputValue(),'provider')
      await $('#limits-reset').click()
      assert.equal(await $('#think-effort').inputValue(),'off')
    }
  }
  assert.deepEqual(errors,[])
  console.log('PASS native API, close on switch, stop, retry, bilingual timings and tool check')
}finally{
  release?.()
  await app?.close()
  server.closeAllConnections()
  server.close()
  await rm(state,{recursive:true,force:true,maxRetries:4})
}
