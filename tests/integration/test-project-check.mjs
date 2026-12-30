import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm,symlink,stat} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {projectCheckRun} from '../../src/tools/project-check.mjs'
import {exclusiveEdits} from '../../src/core/project.mjs'
import {platform} from '../../src/platform/index.mjs'

const root=await mkdtemp(join(tmpdir(),'studio-check-'))
const workspace=join(root,'project 项目')
const runtime=resolve(process.env.ASCEND_CHECK_RUNTIME||'runtime')
const node=platform.nodePath(runtime)
const put=(name,body)=>writeFile(join(workspace,name),body)
const exists=path=>stat(join(workspace,path)).then(()=>true,()=>false)
const command='node --test test/order.test.mjs'
const test='test/order.test.mjs'
const events=[]
function create(options={}){
  return projectCheckRun({workspace,runtime,question:command,ask:async()=>true,policy:'auto',access:'ask',
    notify:e=>events.push(e),...options})
}
async function task(opt){
  const client=create(opt)
  try{return await client.run()}
  finally{await client.close()}
}
const text=()=>events.filter(e=>e.type==='agent:delta').at(-1).delta
const body=(delay=360)=>[
  'import {spawn} from "node:child_process"',
  'import {writeFileSync} from "node:fs"',
  'const child=spawn(process.execPath,["residue.cjs"],{detached:true,stdio:"ignore"})',
  'child.unref()',
  'writeFileSync("parent.txt",String(child.pid))',
  'setTimeout(()=>{},'+delay+')',
].join('\n')
async function waitFor(path){
  for(let i=0;i<180;i++){
    if(await exists(path))return
    await delay(40)
  }
  assert.fail('Timed out waiting for '+path)
}
async function gone(){
  const pid=Number(await readFile(join(workspace,'child.txt'),'utf8'))
  assert.ok(Number.isInteger(pid)&&pid>0)
  for(let i=0;i<40;i++){
    try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return;throw e}
    await delay(50)
  }
  assert.fail('Child remained active after owner finished.')
}
try{
  await mkdir(join(workspace,'test'),{recursive:true})
  await put('calc.mjs','export const fee = 5\n')
  const happy=[
    'import {test} from "node:test";import {fee} from "../calc.mjs"',
    'import {writeFileSync} from "node:fs"',
    'test("订单",()=>{if(fee!==5)throw Error("price");if(process.env.EXAMPLE_SECRET)throw Error("environment leak")})',
    'console.log("API_KEY=should-stay-hidden\\n\\x1b[31mresult 订单\\x1b[0m\\n\\x60\\x60\\x60")',
    'writeFileSync("receipt.txt","1")',
  ].join('\n')
  await put(test,happy)
  const blocked=[{access:'read'},{policy:'chat'},{offline:true},{policy:'plan'},{ask:async()=>false},{ask:async()=>({choice:'unknown'})}]
  for(const options of blocked)assert.equal((await task(options)).status,'partial')
  assert.equal(events.some(e=>e.type==='agent:tool'),false)
  assert.equal(await exists('receipt.txt'),false)
  const nameChanged=await task({ask:async r=>{
    assert.equal(r.projectCheck,true)
    assert.ok(r.detail.includes(workspace))
    await put(test,happy+'\n')
    return true
  }})
  assert.equal(nameChanged.status,'partial')
  assert.match(text(),/审批后发生变化/)
  const changed=await task({ask:async()=>{
    await put('calc.mjs','export const fee = 6\n')
    return true
  }})
  assert.equal(changed.status,'partial')
  assert.equal(await exists('receipt.txt'),false)
  await put('calc.mjs','export const fee = 5\n')
  await exclusiveEdits(workspace,async()=>assert.rejects(task(),/workspace|another|busy|工作区/i))
  process.env.EXAMPLE_SECRET='not-for-project'
  const first=create()
  const [a,b]=await Promise.all([first.run(),first.run()])
  await first.close()
  assert.deepEqual(a,b)
  assert.equal(a.status,'completed',text())
  assert.equal(a.command.exit,0)
  assert.equal(events.filter(e=>e.type==='agent:tool'&&e.status==='completed').length,1)
  assert.match(text(),/result 订单/)
  assert.doesNotMatch(JSON.stringify(events),/should-stay-hidden|not-for-project/)
  assert.equal((text().match(/\x60\x60\x60/g)||[]).length,2)
  await put(test,'console.log("x".repeat(100000)+"\\n\\nLAST-LINE")')
  const verbose=await task({english:true,access:'full',ask:()=>assert.fail('One-shot access should not prompt')})
  assert.ok(verbose.command.truncated&&text().length<4500)
  assert.match(text(),/LAST-LINE/)
  await put(test,'process.exitCode=3')
  assert.equal((await task({english:true})).status,'partial')
  assert.match(text(),/Exit [1-9]/)
  if(process.platform!=='win32'){
    await symlink(join(workspace,test),join(workspace,'link.mjs'))
    assert.equal((await task({question:'node --test link.mjs',ask:()=>assert.fail()})).status,'partial')
  }
  const py='python -m unittest discover -s test -p test_fee.py'
  await put('fee.py','def fee(n): return n * 2\n')
  await put('test/test_fee.py','import unittest\nfrom fee import fee\nclass Cost(unittest.TestCase):\n    def test_cost(self): self.assertEqual(fee(6), 12)\n')
  assert.equal((await task({question:py})).status,'completed',text())
  assert.match(text(),/Ran 1 test/)
  await put('fee.py','def fee(n): return n * 3\n')
  assert.equal((await task({question:py})).status,'partial')
  assert.match(text(),/AssertionError/)
  await put('test/test_fee.py','import unittest\n')
  assert.equal((await task({question:py,english:true})).status,'partial')
  assert.match(text(),/No tests discovered/)
  console.log('PASS project check review, write lock, exact input, bilingual logs, Node.js and Python')
  if(process.platform==='win32'){
    await put('residue.cjs','require("node:fs").writeFileSync("child.txt",String(process.pid));setTimeout(()=>{},10000)')
    for(const kind of ['normal','timeout','cancel','owner-exit']){
      await rm(join(workspace,'child.txt'),{force:true})
      await put(test,body(kind==='normal'?950:12000))
      if(kind==='owner-exit'){
        const owner=spawn(join(runtime,'ascend/ascend-job.exe'),[workspace,node,'--test',test],{stdio:'pipe',windowsHide:true})
        try{await waitFor('child.txt')}finally{
          const closed=once(owner,'close')
          owner.stdin.end()
          await closed
        }
      }else{
        const client=create({timeout:kind==='timeout'?3000:18000})
        const result=client.run()
        try{
          if(kind==='cancel'){
            await waitFor('child.txt')
            const stopped=assert.rejects(result,{name:'AbortError'})
            await client.cancel()
            await stopped
          }else{
            const r=await result
            assert.equal(r.status,kind==='normal'?'completed':'partial',text())
            assert.equal(r.command.expired,kind==='timeout')
          }
        }finally{await client.close()}
      }
      await gone()
      console.log('PASS no surviving detached grandchild',kind)
    }
  }
}finally{
  await rm(root,{recursive:true,force:true,maxRetries:6})
}
