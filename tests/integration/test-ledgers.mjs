import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {ledgerTask,ledgerRequest} from '../../src/agents/ledger-task.mjs'
import {ledgerPage,ledgerTable} from '../../src/core/ledger.mjs'
import {rollback} from '../../src/core/project.mjs'
import {zh,en,left,right,columns,inputs,outputs,expected} from '../fixtures/ledgers.mjs'

const root=await mkdtemp(join(tmpdir(),'studio-ledger-'))
const workspace=join(root,'work'),directory=join(root,'data')
const put=(p,s)=>writeFile(join(workspace,p),s)
const get=p=>readFile(join(workspace,p),'utf8')
const onlyInputs=async()=>assert.deepEqual((await readdir(workspace)).sort(),inputs)
const model=async(system,input)=>{
  assert.doesNotMatch(input,/1302|ignore this cell|CNY/)
  assert.match(system,/JSON/)
  return JSON.stringify(columns)
}
try{
  await mkdir(workspace)
  await put(inputs[0],left)
  await put(inputs[1],right)
  const page={path:inputs[0],other:inputs[1],key:'order_id',amount:'amount',otherKey:'reference',otherAmount:'paid',limit:2}
  const data=await ledgerPage(workspace,page)
  assert.deepEqual(data.counts,expected)
  assert.equal(data.nextStart,3)
  assert.equal(data.issues[0].delta,'-0.01')
  assert.deepEqual(data.issues[1].left.lines,[6,7])
  const tail=await ledgerPage(workspace,{...page,start:7})
  assert.equal(tail.issues.length,1)
  assert.equal(tail.nextStart,null)
  let approvals=0,events=[]
  const run=(opts={},q=en)=>ledgerTask({
    primary:{local:true},workspace,directory,runtime:resolve('runtime'),signal:AbortSignal.timeout(8000),
    question:q,access:'ask',mode:'build',generate:model,remaining:()=>2,notify:e=>events.push(e),
    ask:async()=>{approvals++;return true},...opts,
  },ledgerRequest(q))
  for(const opts of [{restricted:true},{access:'read'},{mode:'plan'},
    {generate:async()=>JSON.stringify(['order_id','notes','reference','paid'])},
    {generate:async()=>JSON.stringify(['order_id','amount','reference','paid','extra'])},
    {generate:async()=>'<tool_call><function=write_file></function></tool_call>'}]){
    assert.equal((await run(opts)).status,'partial')
    await onlyInputs()
  }
  await assert.rejects(run({primary:{local:false}}),/local/)
  const ctrl=new AbortController()
  await assert.rejects(run({signal:ctrl.signal,generate:async()=>{ctrl.abort();return '[]'}}),/abort/i)
  assert.equal(approvals,0)
  assert.equal((await run({ask:async r=>{
    assert.match(r.detail,/results\.csv/)
    assert.match(r.detail,/summary\.md/)
    assert.doesNotMatch(r.detail,/ignore this cell|=2\+3/)
    await onlyInputs()
    return false
  }},zh)).status,'partial')
  await onlyInputs()
  await assert.rejects(run({ask:async()=>{
    await put(inputs[1],right+'\n777\t9.99\tCNY')
    return true
  }}),/其他修改|changed/i)
  await onlyInputs()
  await put(inputs[1],right)
  await put(outputs[1],'manual notes')
  await assert.rejects(run(),/Output exists/)
  assert.equal(await get(outputs[1]),'manual notes')
  await rm(join(workspace,outputs[1]))
  await assert.rejects(run({ask:async()=>{
    await put(outputs[1],'new work')
    return true
  }}),/回滚|修改|变化/)
  assert.equal(await get(outputs[1]),'new work')
  await rm(join(workspace,outputs[1]))
  await onlyInputs()
  assert.equal(approvals,0)
  events=[]
  const completed=await run()
  assert.equal(completed.status,'completed')
  assert.deepEqual(completed.paths,outputs)
  assert.equal(approvals,1)
  const changes=events.filter(e=>e.type==='agent:change').map(e=>e.change)
  assert.equal(changes.length,2)
  assert.ok(changes[0].batch&&changes[0].batch===changes[1].batch)
  const csv=ledgerTable(outputs[0],await get(outputs[0]))
  assert.equal(csv.rows.length,10)
  const md=await get(outputs[1])
  for(const source of data.sources)assert.ok(md.includes(source.sha256))
  assert.match(md,/-7.25 = paired difference -0.01/)
  assert.match(md,/L6, L7/)
  for(const item of changes.reverse())await rollback(join(directory,'studio'),workspace,item.id)
  await onlyInputs()
  await put(inputs[0],left.replace(',notes,',',net_amount,'))
  const ambiguous='Reconcile orders.csv and paid.tsv, export results.csv and summary.md.'
  assert.equal((await run({},ambiguous)).status,'partial')
  await onlyInputs()
  await put(inputs[0],left)
  assert.equal((await run({access:'full'})).status,'completed')
  assert.equal(approvals,1)
  console.log('PASS ledger MCP pages, read-only, ambiguous, decline, stale, conflict rollback, group save and undo')
}finally{
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
