// Force independent edits of the same source line. Only approve the generated fixture.
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {openUnified} from '../../src/agents/unified.mjs'
import {bootModels,runtime} from './models.mjs'
const files=process.argv.slice(2)
if (files.length!==2) throw Error('Pass two local chat models')
const base='export function reconcile(total, paid) { return {due: 0, refund: 0} }\n'
const suite=`import test from 'node:test'
import assert from 'node:assert/strict'
import {reconcile} from './balance.mjs'
test('additional charge',()=>assert.deepEqual(reconcile(135,34),{due:101,refund:0}))
test('refund',()=>assert.deepEqual(reconcile(23,52),{due:0,refund:29}))
test('fully paid',()=>assert.deepEqual(reconcile(431,431),{due:0,refund:0}))
test('range of payments',()=>{
  for(let a=0;a<80;a+=7) for(let b=0;b<90;b+=11) {
    const {due,refund}=reconcile(a,b)
    assert.ok(due>=0 && refund>=0 && (due===0 || refund===0))
    assert.equal(due-refund,a-b)
  }
})
`
const q=`并行开发同一文件。两个修改基于同一原版，分别实现自己的字段，合并后运行全部测试。
balance.mjs: 只修改 reconcile(total, paid) 的 due，返回尚欠金额，最低为 0。保留 refund 原值，不改其他行为。
balance.mjs: 只修改 reconcile(total, paid) 的 refund，返回超付时应退金额，最低为 0。保留 due 原值，不改其他行为。`
const root=await mkdtemp(join(tmpdir(),'ascend-merge-'))
const workspace=join(root,'project')
const source=join(workspace,'balance.mjs')
const test=join(workspace,'balance.test.mjs')
const cores=[]
let client,flow,approvals=0
try {
  await mkdir(workspace)
  await writeFile(source,base)
  await writeFile(test,suite)
  const pool=await bootModels(root,'conflict',cores,files)
  client=openUnified({runtime,workspace,pool,question:q,policy:'build',directory:join(root,'data'),
    localOnly:true,width:2,budget:12,servers:[],
    notify:e=>{if(e.type==='agent:flow') flow=e.flow},
    ask:async r=>{
      assert.equal(await readFile(source,'utf8'),base)
      assert.ok(flow.tasks.length===2 && flow.tasks.every(t=>t.path==='balance.mjs'))
      if (!approvals) {
        assert.equal(r.title,'允许隔离开发与自动验证')
        assert.ok(r.detail.includes(workspace))
      } else {
        assert.equal(approvals,1)
        assert.equal(r.title,'验证通过 · 合并 1 份文件')
        assert.equal(flow.verified,4)
        assert.ok(r.detail.includes('balance.mjs'))
      }
      approvals++
      return true
    }})
  assert.equal((await client.run(q)).status,'completed')
  assert.equal(approvals,2)
  assert.equal(flow.peak,2)
  assert.equal(new Set(flow.tasks.map(t=>t.model)).size,2)
  assert.ok(flow.merges.some(m=>m.line===1 && m.method==='model'))
  assert.equal(await readFile(test,'utf8'),suite)
  const after=spawnSync(process.execPath,['--permission','--allow-fs-read='+workspace,
    '--test','--test-isolation=none','--test-reporter=tap','./balance.test.mjs'],
    {cwd:workspace,timeout:30000,encoding:'utf8',env:{SystemRoot:process.env.SystemRoot}})
  assert.equal(after.status,0)
  assert.match(after.stdout,/# pass 4\b/)
  console.log('PASS real same-line conflict, two local models, reviewed merge, four checks on disk')
} finally {
  if(flow) console.log(JSON.stringify({phase:flow.phase,peak:flow.peak,models:flow.tasks.map(t=>t.model),
    merges:flow.merges,checks:flow.checks?.map(t=>[t.name,t.ok,t.count])}))
  await client?.close()
  await Promise.all(cores.map(core=>core.close()))
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
