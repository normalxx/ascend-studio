import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {mkdtemp,mkdir,writeFile,readFile,rm,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'
import {publishChanges} from '../../src/agents/collaboration/integration.mjs'

const dir=await mkdtemp(join(tmpdir(),'studio-undo-'))
const root=join(dir,'project')
const a='summary.txt',b='receipt.txt'
const get=p=>readFile(join(root,p),'utf8')
const put=(p,v)=>writeFile(join(root,p),v)
const before='Account\nDebit 10\nHistory\nOffice\nNote\nCredit 15\nContact\nEND\n'
const after=before.replace('Debit 10','Debit 5').replace('Credit 15','Credit 35')
const changes=[]
const errors=[]
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
env.ASCEND_STUDIO_STATE=dir
const capture=process.env.ASCEND_TEST_CAPTURES
const runtime=resolve('runtime')
async function desktop(test){
  const electron=await _electron.launch({
    executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),
    args:process.argv[2]?[]:[resolve('.')],env,timeout:45000,
  })
  try{
    const w=await electron.firstWindow()
    w.setDefaultTimeout(16000)
    w.on('pageerror',e=>errors.push(e.message))
    await electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1200,824))
    const $=s=>w.locator(s)
    await $('.review-change').first().waitFor()
    const clickBatch=async()=>{
      await $('.review-change').first().click()
      await $('.desk-version .desk-action').last().click()
      await $('.restore-apply').waitFor()
      assert.equal(await $('.restore-file').count(),2)
    }
    const confirm=async()=>{
      await $('.restore-apply').click()
      await $('#confirm-action').click()
      await $('.restore-list').waitFor({state:'hidden'})
      const state=await w.evaluate(()=>window.studio.invoke('state'))
      assert.ok(!state.loading)
      return state.sessions[0].messages[1].changes
    }
    const shot=async name=>{
      if(!capture)return
      await mkdir(capture,{recursive:true})
      await w.mouse.move(100,80)
      await w.waitForTimeout(250)
      await $('#work-dock').screenshot({path:join(capture,name+'.png')})
    }
    await test({electron,w,$,clickBatch,confirm,shot})
    assert.deepEqual(errors,[])
  }finally{await electron.close()}
}
try{
  await mkdir(root)
  await put(a,before)
  const original=new Map([[a,before]]),saved=new Map([[a,after],[b,'created\n']])
  await publishChanges({runtime,workspace:root,directory:dir,ask:async()=>true,
    signal:AbortSignal.timeout(5000),notify:e=>changes.push(e.change)},original,saved,async()=>new Map([[a,await get(a)]]))
  const created=Date.now()
  const session={id:randomUUID(),title:'Reconcile local receipts',workspace:root,created,tools:[],messages:[
    {id:randomUUID(),role:'user',text:'Update the statement and create a receipt.',created},
    {id:randomUUID(),role:'assistant',text:'Updated both files.',state:'completed',changes,created,tools:[]},
  ]}
  await writeFile(join(dir,'studio.json'),JSON.stringify({sessions:[session]}))
  await put(a,after.replace('Credit 35','Credit 20'))
  await desktop(async({w,$,clickBatch,confirm,shot})=>{
    await clickBatch()
    assert.equal(await $('.restore-choice input').count(),3)
    assert.equal(await $('.restore-choice input:disabled').count(),1)
    assert.ok(!await $('.restore-choice input').first().isChecked())
    assert.equal(await $('.restore-choice input:checked').count(),0)
    await $('.restore-file input').last().check()
    assert.ok(!await $('.restore-apply').isDisabled())
    await $('.restore-file input').last().uncheck()
    assert.ok(await $('.restore-apply').isDisabled())
    await $('.restore-choice input').first().check()
    assert.ok(!await $('.restore-apply').isDisabled())
    await shot('restore-mixed')
    const updated=await confirm()
    assert.deepEqual(updated[0].restored,[0])
    assert.equal(await get(a),before.replace('Credit 15','Credit 20'))
    assert.equal(await get(b),'created\n')
  })
  await put(a,before.replace('Credit 15','Credit 35'))
  await desktop(async({w,$,clickBatch,confirm,shot})=>{
    await Promise.all([w.waitForEvent('load'),$('#language').click()])
    await clickBatch()
    assert.equal(await $('.restore-choice input').count(),2)
    assert.ok(await $('.restore-file input').first().isChecked())
    await shot('restore-all')
    const updated=await confirm()
    assert.ok(updated.every(c=>c.undone))
    assert.equal(await get(a),before)
    await assert.rejects(stat(join(root,b)),{code:'ENOENT'})
  })
  console.log('PASS desktop undo, later user edits protected, selection persisted across restart, group restoration')
}finally{
  await rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:250})
}
