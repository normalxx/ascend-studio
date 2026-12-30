import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {mkdir,mkdtemp,writeFile,readFile,stat,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const directory=await mkdtemp(join(tmpdir(),'ascend-project-check-'))
const workspace=join(directory,'workspace')
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}=process.env
env.ASCEND_STUDIO_STATE=directory
const id=randomUUID()
const exists=path=>stat(join(workspace,path)).then(()=>true,()=>false)
try {
  await mkdir(join(workspace,'tests'),{recursive:true})
  await writeFile(join(workspace,'tests','receipt.test.mjs'),[
    'import {test} from "node:test"',
    'import {writeFileSync} from "node:fs"',
    'test("local receipt",()=>{console.log("private token=not-visible");writeFileSync("receipt.txt","ok")})',
  ].join('\n'))
  await writeFile(join(directory,'studio.json'),JSON.stringify({sessions:[{
    id,title:'Local tests',workspace,policy:'auto',provider:'disconnected',access:'ask',
    created:Date.now(),messages:[],tools:[],
  }]}))
  const app=await _electron.launch({
    executablePath:resolve(process.argv[2]??createRequire(import.meta.url)('electron')),
    args:process.argv[2]?[]:[resolve('.')],env,timeout:45000,
  })
  try{
    const w=await app.firstWindow()
    w.setDefaultTimeout(18000)
    const errors=[]
    w.on('pageerror',e=>errors.push(e.message))
    const $=s=>w.locator(s)
    const prompt=$('#prompt'),info=$('#command-info')
    async function openChecks(){
      await $('#command').click()
      await $('#command-list button').filter({hasText:/项目检查|Project checks/}).click()
      await info.waitFor()
    }
    async function insert(){
      await openChecks()
      await $('#command-query').fill('node --test')
      await $('#command-query').press('Enter')
      assert.equal(await prompt.inputValue(),'node --test')
      assert.equal(await exists('receipt.txt'),false)
    }
    const state=()=>w.evaluate(()=>window.studio.invoke('state'))
    const wait=async count=>{
      const deadline=Date.now()+18000
      while(Date.now()<deadline){
        const s=await state(),messages=s.sessions[0].messages
        if(!s.running&&!s.approvals.length&&messages.length===count&&
          ['completed','partial','failed'].includes(messages.at(-1).state))return messages.at(-1)
        await new Promise(done=>setTimeout(done,60))
      }
      assert.fail('Project check did not settle')
    }
    await prompt.waitFor()
    await prompt.fill('draft')
    await openChecks()
    assert.match(await info.textContent(),/草稿|draft/i)
    assert.equal(await $('#command-list button').filter({hasText:/node --test/}).count(),0)
    await w.keyboard.press('Escape')
    assert.equal(await prompt.inputValue(),'draft')
    await prompt.fill('')
    await insert()
    await prompt.press('Enter')
    await $('.approval').waitFor()
    assert.match(await $('.approval').textContent(),/node --test/)
    assert.equal(await exists('receipt.txt'),false)
    await $('.approval button').first().click()
    const declined=await wait(2)
    assert.equal(declined.state,'partial')
    assert.equal(await exists('receipt.txt'),false)
    await Promise.all([w.waitForEvent('load'),$('#language').click()])
    await insert()
    await prompt.press('Enter')
    await $('.approval').waitFor()
    assert.match(await $('.approval').textContent(),/network/i)
    await $('.approval .primary').click()
    const result=await wait(4)
    assert.equal(result.state,'completed',result.error??result.text)
    assert.ok(result.privateContext&&result.localOnly)
    assert.equal(result.model,'node')
    assert.equal(result.flow.command.exit,0)
    assert.equal(result.tools.at(-1).name,'node')
    assert.equal(await readFile(join(workspace,'receipt.txt'),'utf8'),'ok')
    assert.ok(!JSON.stringify(result).includes('not-visible'))
    assert.ok(!await w.evaluate(()=>document.querySelector('#command-info').offsetWidth))
    await w.evaluate(id=>window.studio.invoke('taskAccess',{id,access:'read',location:'local',offline:true}),id)
    await openChecks()
    assert.match(await info.textContent(),/access settings/i)
    await $('#command-list button').first().click()
    await $('#access-dialog').waitFor()
    assert.equal(await $('#workspace-access').inputValue(),'read')
    assert.equal(await $('#no-external').isChecked(),true)
    assert.deepEqual(errors,[])
    console.log('PASS bilingual project checks without a model, draft, deny, run once, receipt, permission gate')
  }finally{await app.close()}
}finally{await rm(directory,{recursive:true,force:true,maxRetries:8,retryDelay:250})}
