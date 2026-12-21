// Windows interactive desktop only. The fixture runs in this session and moves a button mid-batch.
import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {mkdtempSync,rmSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {openBridge,DesktopSession,parseActions} from '../../src/tools/desktop.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const runtime=resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime')
const tmp=mkdtempSync(join(tmpdir(),'ascend-window-'))
const exe=join(tmp,'Fixture.exe')
const helper=join(runtime,'ascend','ascend-desktop.exe')
const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
execFileSync(csc,['/nologo','/codepage:65001','/target:winexe','/r:System.Drawing.dll',
  '/r:System.Windows.Forms.dll','/out:'+exe,resolve('tests/hardware/desktop-fixture.cs')])
const core=new AscendCore(runtime,tmp,()=>{})
let active,form,session
const model=process.env.ASCEND_TEST_NVFP4
try {
  if (model) active=await core.start(await readModelProfile(model),'cuda',8192)
  form=spawn(exe,[],{windowsHide:false})
  const bridge=openBridge(helper,()=>{})
  const fallback=async(_,task,nodes)=>parseActions(JSON.stringify([...task].map(label=>
    ['click',nodes.findIndex(n=>n.name===label)])),nodes)
  session=new DesktopSession(bridge,()=>{},model?undefined:fallback)
  const send=(op,fields)=>session.handle({op,...fields},active,'default')
  await delay(1150)
  const window=(await send('windows')).find(w=>w.title==='Ascend Test '+form.pid)
  assert(window,'Log in to a Windows desktop before running this test')
  await send('select',{window:window.id})
  const preview=await send('preview')
  assert(preview.jpeg.length>300)
  const before=session.frame.nodes.find(n=>n.name==='7').x
  const start=performance.now()
  const plan=await send('plan',{task:model?'请用窗口里的计算器算出 27 乘以 13。':'27×13='})
  const elapsed=Math.round(performance.now()-start)
  assert.deepEqual(plan.actions.map(x=>x.name),[...'27×13='])
  const receipt=await send('execute',{ticket:plan.ticket})
  assert.equal(receipt.count,6)
  assert(receipt.fields.includes('351'))
  assert.notEqual(session.frame.nodes.find(n=>n.name==='7').x,before)
  await assert.rejects(send('execute',{ticket:plan.ticket}),/EXPIRED/)
  console.log({planner:model?'local CUDA':'fixture',elapsed,actions:receipt.count,display:receipt.fields[0],moved:true})
  const byName=name=>session.frame.nodes.find(n=>n.name===name)
  if (!model) session.planner=async(_,task,nodes)=>parseActions(JSON.stringify([
    ['set',nodes.indexOf(byName('Memo')),'订单 A17'],['toggle',nodes.indexOf(byName('Reviewed'))]]),nodes)
  const p=await send('plan',{task:'把 Memo 改成“订单 A17”，然后勾选 Reviewed。'})
  assert.deepEqual(p.actions.map(x=>[x.op,x.name,x.value]),[
    ['set','Memo','订单 A17'],['toggle','Reviewed',undefined],
  ])
  await send('guide',{ticket:p.ticket})
  assert.equal(byName('Memo').value,'')
  await send('execute',{ticket:p.ticket})
  assert.equal(byName('Memo').value,'订单 A17')
  assert.equal(byName('Reviewed').value,'On')
  console.log('guide, scoped text and toggle verified')
} finally {
  session?.close()
  form?.kill()
  await core.close()
  rmSync(tmp,{recursive:true,force:true,maxRetries:8})
}
