// Real Chrome, isolated user data, no network. Only the canvas has the text and moving target.
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile,copyFile} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {chromium} from '../../runtime/browser/node_modules/playwright/index.mjs'
import {openBridge,DesktopSession} from '../../src/tools/desktop.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const runtime=resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime')
const tmp=await mkdtemp(join(tmpdir(),'ascend-pixels-'))
const title='Pixel exercise '+process.pid
const model=process.env.ASCEND_TEST_NVFP4
const site=join(tmp,'index.html')
const core=new AscendCore(runtime,tmp,()=>{})
let browser,session
try {
  if(process.env.ASCEND_TEST_PHOTO)await copyFile(process.env.ASCEND_TEST_PHOTO,join(tmp,'subject.jpg'))
  await writeFile(site,`<!doctype html><title>${title}</title>
<style>body{margin:0}</style><canvas width="520" height="325"></canvas><script>
const c=document.querySelector('canvas'),g=c.getContext('2d')
let start=0,x=95
const image=new Image()
document.body.dataset.stage='ready'
function draw(t) {
  g.fillStyle='#fff';g.fillRect(0,0,520,325)
  if(image.naturalWidth){
    x=104+68*Math.sin(t/1040)
    g.drawImage(image,x,20,384,288)
  } else if(!start) {
    g.fillStyle='#121212';g.font='bold 42px Arial';g.fillText('START',156,134)
  } else {
    x=245+145*Math.sin(t/860)
    const mode=document.body.dataset.obstacle
    function dot(cx,cy,r) {
      g.fillStyle=document.body.dataset.color==='blue'?'#1644ec':'#ee1423';g.beginPath();g.arc(cx,cy,r,0,Math.PI*2);g.fill()
    }
    if(mode!=='lost')dot(x,146,mode==='resized'?46:29)
    if(mode==='duplicate')dot(246,48,29)
  }
  requestAnimationFrame(draw)
}
c.onclick=e=>{
  if(image.naturalWidth){
    document.body.dataset.stage=e.offsetX>x+64 && e.offsetX<x+185 && e.offsetY>128 && e.offsetY<285?'photoHit':'unsafe'
    return
  }
  if(document.body.dataset.obstacle){document.body.dataset.stage='unsafe';return}
  if(!start && e.offsetX>=155&&e.offsetX<=302&&e.offsetY>=99&&e.offsetY<=135) {
    start=1;document.body.dataset.stage='moving'
  } else if(start&&Math.hypot(e.offsetX-x,e.offsetY-146)<29)document.body.dataset.stage='hit'
  else document.body.dataset.stage='miss'
}
requestAnimationFrame(draw)
</script>`)
  const active=await core.start(await readModelProfile(model),'cuda',8192)
  browser=await chromium.launchPersistentContext(join(tmp,'browser'),{channel:'chrome',headless:false,
    viewport:null,args:['--no-first-run','--disable-sync','--disable-background-networking','--window-size=640,520','--app='+pathToFileURL(site).href]})
  const page=browser.pages().find(p=>p.url().startsWith('file:'))??browser.pages()[0]
  await page.waitForSelector('canvas',{timeout:9000})
  await page.waitForTimeout(1100)
  const bridge=openBridge(join(runtime,'ascend','ascend-desktop.exe'),()=>{})
  const tracks=[]
  session=new DesktopSession(bridge,e=>{if(e.tracking)tracks.push(e.tracking)})
  const send=(op,fields={})=>session.handle({op,...fields},active,'default')
  const target=(await send('windows')).find(w=>w.title.includes(title)&&w.app==='chrome')
  assert(target)
  await send('select',{window:target.id})
  assert(!session.frame.nodes.some(n=>n.name==='START'))
  const stage=()=>page.locator('body').getAttribute('data-stage')
  let phrases
  let voiceTask='点击移动中的红点'
  if(process.env.ASCEND_TEST_VOICE==='1') {
    const transcript=execFileSync(resolve('runtime/ascend/ascend-voice-test.exe'),[],{encoding:'utf8'})
    const events=transcript.trim().split(/\r?\n/).map(line=>JSON.parse(line))
    assert(events.some(e=>e.eventName==='partial'))
    phrases=events.filter(e=>e.eventName==='phrase').map(e=>e.text)
    assert.deepEqual(phrases,['点击红点','点击蓝点','停止'])
    voiceTask=phrases[0]
    console.log('PASS speech input from offline Windows synthesis via the live SAPI recognizer')
  }
  for(const [task,kind,before,after] of [
    ['点击 START','OCR','ready','moving'],[voiceTask,'Dot','moving','hit']
  ]) {
    const plan=await send('plan',{task,vision:true})
    console.log('vision',plan.actions.map(a=>[a.kind,a.name]),plan.planMs)
    assert.equal(plan.actions.length,1)
    assert.equal(plan.actions[0].kind,kind)
    await send('guide',{ticket:plan.ticket})
    assert.equal(await stage(),before)
    await send('execute',{ticket:plan.ticket})
    await page.waitForTimeout(300)
    console.log(await stage(),tracks.slice(-2))
    assert.equal(await stage(),after)
    await assert.rejects(send('execute',{ticket:plan.ticket}),/EXPIRED/)
  }
  assert(tracks[2].frames>=3)
  console.log('PASS OCR, dynamic guidance, re-acquisition and a real hit in Chrome')
  async function changeScene(mode) {
    await page.evaluate(value=>{
      document.body.dataset.obstacle=value
      return new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))
    },mode)
    await page.waitForTimeout(150)
  }
  for(const mode of ['duplicate','lost','resized']) {
    const {ticket}=await send('plan',{task:voiceTask,vision:true})
    await changeScene(mode)
    await assert.rejects(send('execute',{ticket}),mode==='resized'?/TARGET_CHANGED/:/TARGET_LOST/)
    await assert.rejects(send('execute',{ticket}),/EXPIRED/)
    assert.equal(await stage(),'hit')
    await changeScene('')
  }
  console.log('PASS no click after a duplicate, missing or resized target, approval consumed')
  if(phrases){
    await page.evaluate(()=>{document.body.dataset.color='blue';document.body.dataset.stage='blue'})
    await page.waitForTimeout(200)
    const plan=await send('plan',{task:phrases[1],vision:true})
    assert.equal(plan.actions[0].name,'blue dot')
    assert.equal(await stage(),'blue')
    await send('execute',{ticket:plan.ticket})
    await page.waitForTimeout(250)
    assert.equal(await stage(),'hit')
    console.log('PASS second spoken instruction, moving blue target, separate approval')
  }
  // Darknet data/dog.jpg (768 x 576). The hit box is only the dog, not the photo.
  if(process.env.ASCEND_TEST_PHOTO){
    await page.evaluate(()=>{document.body.dataset.stage='photo';image.src='subject.jpg'})
    await page.waitForTimeout(600)
    const plan=await send('plan',{task:'点击照片中的狗',vision:true})
    const [action]=plan.actions
    console.log('object',action.kind,action.name,plan.planMs)
    assert.equal(action.kind,'Object')
    assert.equal(action.name,'dog')
    await send('guide',{ticket:plan.ticket})
    assert.equal(await stage(),'photo')
    await send('execute',{ticket:plan.ticket})
    await page.waitForTimeout(200)
    assert.equal(await stage(),'photoHit')
    console.log('PASS moving photo, dog recognized and hit',tracks.slice(-2))
  }
} finally {
  session?.close()
  await browser?.close()
  await core.close()
  await rm(tmp,{recursive:true,force:true,maxRetries:5})
}
