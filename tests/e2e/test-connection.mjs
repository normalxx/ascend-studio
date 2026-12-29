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
let release, app
const errors=[]
const server=createServer(async(req,res)=>{
  const reply=v=>res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(v))
  if(req.url==='/old/api/tags'){
    release=()=>reply({models:[{name:'stale'}]})
    return
  }
  if(req.url==='/api/tags')return reply({models:[{name:'test:4b'}]})
  if(req.url==='/api/show')return reply({details:{family:'qwen'}})
  if(req.url!=='/api/chat')return res.writeHead(404).end()
  let raw=''
  for await (const c of req) raw+=c
  const body=JSON.parse(raw)
  const msg=body.tools ? {tool_calls:[{function:{name:'probe_connection',arguments:{value:37}}}]} : {content:'OK'}
  reply({message:{role:'assistant',...msg},model:'test-served',done:true,done_reason:'stop'})
}).listen(0,'127.0.0.1')
await once(server,'listening')
const base='http://127.0.0.1:'+server.address().port
try{
  app=await _electron.launch({executablePath:createRequire(import.meta.url)('electron'),args:[resolve('.')],env,timeout:45000})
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
    await $('#base').fill(base+'/api/chat')
    await $('#discover').click()
    await w.waitForFunction(()=>document.querySelector('#api-model').value==='test:4b')
    release()
    release=null
    await w.waitForTimeout(120)
    assert.equal(await $('#api-model').inputValue(),'test:4b')
    await $('#try-api').click()
    await w.waitForFunction(()=>document.querySelector('#test-result').textContent.includes('test-served'))
    assert.match(await $('#test-result').textContent(),language==='zh'?/试推理成功/:/Reply received/)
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
    }
  }
  assert.deepEqual(errors,[])
  console.log('PASS bilingual native API form, late result isolation, model discovery and tool check')
}finally{
  release?.()
  await app?.close()
  server.closeAllConnections()
  server.close()
  await rm(state,{recursive:true,force:true,maxRetries:4})
}
