import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createRequire} from 'node:module'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'
import {createPatch} from '../../runtime/dsh/node_modules/diff/libesm/index.js'

// Exercise the renderer with the same event and real patch format as a merged
// local edit. No request is submitted and no workspace changes are made.
const state=await mkdtemp(join(tmpdir(),'ascend-group-ui-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
const app=await _electron.launch({
  executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),
  args:process.argv[2]?[]:[resolve('.')],env:{...env,ASCEND_STUDIO_STATE:state},timeout:45000})
const shots=process.env.ASCEND_TEST_CAPTURES
const names=['src/订单-📦.mjs','src/shipping.mjs']
const patches=[
  createPatch(names[0],'old\n','new 📦\nIndex: forged-file\n'+'audit line\n'.repeat(60)),
  createPatch(names[1],'','export const shipping = 7\n')
]
const changeSet=patches.map((patch,i)=>({path:names[i],create:i===1,length:patch.length}))
try{
  const page=await app.firstWindow(),$=s=>page.locator(s),errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(16000)
  await $('#create-session').click()
  await $('#prompt').waitFor()
  const sessionId=await page.evaluate(async()=>(await window.studio.invoke('state')).sessions[0].id)
  const send=data=>app.evaluate(({BrowserWindow},request)=>{
    BrowserWindow.getAllWindows()[0].webContents.send('studio:event',request)
  },{sessionId,...data,id:'review-layout'})
  const picker=$('.review-picker select'),body=$('.review-file-diff pre')
  const geometry=async()=>{
    // No actionability check or scrollIntoView before the measurements.
    const bad=await $('.review-group').evaluate(card=>{
      const outer=card.parentElement.getBoundingClientRect()
      const bad=[]
      for(const ctrl of card.querySelectorAll('button,select,pre')){
        const r=ctrl.getBoundingClientRect()
        const hit=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)
        if(!ctrl.contains(hit)||r.width<16||r.height<24||r.bottom>outer.bottom+1||r.top<outer.top-1||
          r.top<0||r.left<0||r.right>innerWidth+1||r.bottom>innerHeight+1)
          bad.push([ctrl.tagName,r.top,r.height,innerHeight,outer.bottom,hit?.className])
      }
      return bad
    })
    assert.deepEqual(bad,[])
  }
  for(const lang of ['zh','en']){
    if(lang==='en')await Promise.all([page.waitForEvent('load'),$('#language').click()])
    await $('#prompt').fill(lang==='en'?'Keep this draft':'保留草稿')
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1200,800))
    await send({type:'approval:open',title:'Review changes',detail:patches.join('\n'),changeSet,expiresAt:Date.now()+180000})
    await picker.waitFor()
    await geometry()
    assert.equal(await picker.locator('option').count(),2)
    assert.match(await body.innerText(),/new 📦/)
    assert.doesNotMatch(await body.innerText(),/shipping = 7/)
    await picker.selectOption('1')
    assert.match(await body.innerText(),/shipping = 7/)
    assert.doesNotMatch(await body.innerText(),/forged-file/)
    assert.equal(await $('.review-group .primary').innerText(),lang==='en'?'Write 2 files':'写入 2 个文件')
    if(shots){
      await mkdir(shots,{recursive:true})
      await page.mouse.move(45,100)
      await page.screenshot({path:join(shots,'approval-files-'+lang+'.png'),animations:'disabled'})
    }
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(900,660))
    for(const zoom of [1,1.25,1.5,1]){
      await app.evaluate(({BrowserWindow},factor)=>BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor),zoom)
      await page.waitForTimeout(180)
      await geometry()
      await picker.selectOption('0')
      await body.evaluate(pre=>pre.scrollTop=pre.scrollHeight)
      await geometry()
      await picker.selectOption('1')
    }
    await send({type:'approval:closed'})
    await picker.waitFor({state:'hidden'})
    assert.equal(await $('#prompt').inputValue(),lang==='en'?'Keep this draft':'保留草稿')
  }
  // Corrupt metadata must never hide any part of the original approval.
  await send({type:'approval:open',title:'Review changes',detail:patches.join('\n'),changeSet:[changeSet[0]]})
  await $('#pending-approvals pre').waitFor()
  assert.equal(await picker.count(),0)
  assert.match(await $('#pending-approvals pre').innerText(),/shipping = 7/)
  await send({type:'approval:closed'})
  assert.deepEqual(errors,[])
  console.log('PASS grouped file chooser, scoped patch, visible actions before clicks, both languages, 100/125/150%')
}finally{
  await app.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
