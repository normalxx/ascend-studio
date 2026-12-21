// Offline Windows recognition and real local planning in a headless Chrome
// panel. Replay the transcript without opening a microphone. The window
// bridge is a fixture so this test can detect unintended calls safely.
import {desktopPanel} from '../../src/ui/desktop.mjs'
import {DesktopSession} from '../../src/tools/desktop.mjs'
import {chromium} from '../../runtime/browser/node_modules/playwright/index.mjs'
import {execFileSync} from 'node:child_process'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
const transcript=execFileSync(resolve('runtime/ascend/ascend-voice-test.exe'),[],{encoding:'utf8'})
const events=transcript.trim().split(/\r?\n/).map(e=>JSON.parse(e))
const phrases=events.filter(e=>e.eventName==='phrase')
assert.deepEqual(phrases.map(e=>e.text),['点击红点','点击蓝点','停止'])
const tmp=await mkdtemp(join(tmpdir(),'ascend-voice-'))
const core=new AscendCore(resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime'),tmp,()=>{})
let browser,session
try {
  const active=await core.start(await readModelProfile(process.env.ASCEND_TEST_NVFP4),'cuda',8192)
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking']})
  const page=await browser.newPage()
  const calls=[]
  session=new DesktopSession({
    async call(op){
      calls.push(op)
      if(op==='windows')return [{title:'Voice',app:'demo',id:'b'.repeat(32)}]
      if(op==='read')return []
      if(op==='pixels')return ['red dot','blue dot'].map(name=>({key:name,kind:'Dot',button:true,name}))
      return true
    },close(){}
  },()=>{})
  await page.exposeFunction('request',(_,p)=>p.op==='close'?session.close():session.handle(p,active,'default'))
  await page.setContent('<button id="desktop-assist">test</button>')
  await page.addScriptTag({content:desktopPanel.toString()+
    ';desktopPanel({invoke:request,onEvent:f=>{window.emit=f;return ()=>{}}},()=>({id:1}),false)'})
  await page.click('#desktop-assist')
  await page.getByText('连接窗口',{exact:true}).click()
  await page.getByRole('checkbox').first().check()
  await page.getByRole('checkbox').last().check()
  await page.getByText('本机听写',{exact:true}).click()
  await page.getByText('语音中 · 结束',{exact:true}).waitFor()
  for (let i=0;i<3;i++){
    const e=phrases[i]
    for(const event of [{...e,eventName:'partial'},e]){
      const stopped=session.speech(event)
      await page.evaluate(evt=>window.emit({type:'desktop',...evt}),stopped?{eventName:'stop'}:event)
      if(event.eventName==='partial')assert.equal(await page.locator('li').count(),0)
    }
    if(i===2)break
    await page.locator('li').filter({hasText:i?'blue dot':'red dot'}).waitFor({timeout:10000})
    await page.waitForFunction(()=>!document.querySelector('.primary').disabled)
    assert.equal(await page.locator('li').count(),1)
    assert.equal(await page.locator('textarea').inputValue(),e.text)
    console.log('PASS local plan',i+1,await page.locator('li').innerText())
  }
  await page.locator('dialog').waitFor({state:'detached'})
  assert(!calls.includes('point'))
  assert.equal(calls.filter(c=>c==='listen').length,1)
  assert.equal(calls.filter(c=>c==='say').length,2)
  console.log('PASS continuous panel, correction, two status requests, stop, zero unapproved actions')
}finally{
 session?.close()
 await browser?.close()
 await core.close()
 await rm(tmp,{recursive:true,force:true,maxRetries:4})
}
