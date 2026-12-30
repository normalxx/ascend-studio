import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {repairCommand} from '../../src/core/check-command.mjs'
import {toolsFor} from '../../src/agents/unified.mjs'
import {repairFromCheck} from '../../src/agents/repair-project.mjs'
import {rollback} from '../../src/core/project.mjs'
import {js,py,expected,patch} from '../fixtures/repair-checks.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-fix-'))
const runtime=resolve(process.env.ASCEND_CHECK_RUNTIME||'runtime')
const workspace=join(root,'work'),directory=join(root,'state')
const write=(f,s)=>writeFile(join(workspace,f),s)
const read=f=>readFile(join(workspace,f),'utf8')
const events=[],approvals=[]
const execute=(spec,options={})=>{
  const question=options.question??spec.en
  assert.equal(toolsFor(question),'build')
  events.length=approvals.length=0
  return repairFromCheck({directory,workspace,runtime,question,policy:'build',access:'default',projectChecks:true,
    signal:new AbortController().signal,notify:e=>events.push(e),
    primary:{local:true,builtin:true,model:'fixture',context:8192,max:2048},
    flow:{tasks:[],peak:0,warnings:[]},remaining:()=>2,publish:()=>{},generate:async()=>patch(spec),
    ask:async r=>{assert.ok(r.projectCheck);approvals.push(r);return true},...options},repairCommand(question))
}
try{
  for(const dir of ['src','tests'])await mkdir(join(workspace,dir),{recursive:true})
  for(const spec of [js,py]){
    const {source,test,code,tests}=spec
    await write(source,code)
    await write(test,tests)
    for(const opt of [{offline:true},{access:'read'},{projectChecks:false},{primary:{local:true,builtin:false}},
      {primary:{local:false,account:true}}]){
      assert.equal((await execute(spec,{...opt,ask:()=>assert.fail(),generate:()=>assert.fail()})).status,'partial')
      assert.ok(!events.some(e=>e.type==='agent:tool'))
    }
    assert.equal((await execute(spec,{ask:async()=>false,generate:()=>assert.fail()})).status,'partial')
    assert.ok(!events.some(e=>e.type==='agent:tool'))
    let count=0
    const no=await execute(spec,{ask:async()=>++count===1})
    assert.equal(no.status,'partial')
    assert.equal(count,2)
    assert.equal(await read(source),code)
    assert.ok(!events.some(e=>e.type==='agent:change'))
    const denied=await execute(spec,{generate:async()=>patch(spec).replaceAll(source,test)})
    assert.equal(denied.status,'partial')
    assert.equal(approvals.length,1)
    assert.equal(await read(test),tests)
    // The user saw and accepted a diff, but only one of two defects was fixed.
    // Rerun the actual command on disk and restore the original.
    await assert.rejects(execute(spec,{generate:async()=>patch(spec,spec.changes.slice(0,1))}),/Retest failed/)
    assert.equal(await read(source),code)
    assert.ok(!events.some(e=>e.type==='agent:change'))
    // One incomplete but valid repair. Only a new reviewed proposal may
    // follow a failed retest, after rollback to the original source.
    count=0
    const again=await execute(spec,{generate:async(m,system,input)=>{
      if(++count===1)return patch(spec,spec.changes.slice(0,1))
      assert.equal(await read(source),code)
      assert.ok(input.includes('Results with the rejected patch'))
      return patch(spec,spec.changes.map(([n,to])=>[n,' '+to]))
    }})
    assert.equal(again.status,'completed')
    assert.equal(approvals.length,3)
    assert.ok(approvals[2].title.includes('New attempt'))
    assert.deepEqual(events.filter(e=>e.checks).map(e=>e.stage),['before','saved','saved'])
    const retryChanges=events.filter(e=>e.type==='agent:change')
    assert.equal(retryChanges.length,1)
    assert.equal(await read(source),expected(spec))
    await rollback(join(directory,'studio'),workspace,retryChanges[0].change.id)
    assert.equal(await read(source),code)
    count=0
    const declined=await execute(spec,{generate:async()=>patch(spec,++count===1?spec.changes.slice(0,1):spec.changes),
      ask:async req=>!req.title.includes('New attempt')})
    assert.equal(declined.status,'partial')
    assert.equal(count,2)
    assert.equal(await read(source),code)
    assert.ok(!events.some(e=>e.type==='agent:change'))
    count=0
    await assert.rejects(execute(spec,{ask:async()=>{
      if(++count===2)await write(test,tests+'\n')
      return true
    }}),/changed/)
    assert.equal(await read(source),code)
    assert.equal(await read(test),tests+'\n')
    await write(test,tests)
    if(spec===py){
      // A worse proposal must be rolled back before another inference.
      // Lost operands are reported as hints, not rewritten by the runner.
      let calls=0
      const bad=[[5,'  available = stock + incoming'],[7,' return (needed + pack - 1) // pack']]
      const recovered=await execute(spec,{generate:async(m,system,input)=>{
        if(++calls===1)return patch(spec,bad)
        assert.equal(await read(source),code)
        assert.match(input,/dropped reserved/)
        assert.match(input,/output unit/)
        assert.ok(input.includes('stock + reserved + incoming'))
        return patch(spec)
      }})
      assert.equal(recovered.status,'completed')
      assert.equal(approvals.length,3)
      assert.equal(await read(source),expected(spec))
      await rollback(join(directory,'studio'),workspace,events.find(e=>e.type==='agent:change').change.id)
      assert.equal(await read(source),code)
      // A syntax failure has no trustworthy assertion receipt. Stop even
      // when the model still has a budget for more calls.
      let unexpected=0
      await assert.rejects(execute(spec,{generate:async()=>{
        unexpected++
        return patch(spec,[[5,'    available = )']])
      }}),/Retest failed/)
      assert.equal(unexpected,1)
      assert.equal(await read(source),code)
    }
    const result=await execute(spec,{question:spec.zh})
    assert.equal(result.status,'completed')
    assert.equal(approvals.length,2)
    assert.ok(approvals[1].detail.includes(source))
    assert.equal(await read(source),expected(spec))
    assert.equal(await read(test),tests)
    const checks=events.filter(e=>e.checks)
    assert.deepEqual(checks.map(e=>e.stage),['before','saved'])
    assert.ok(checks[0].checks.passed<checks[0].checks.total)
    assert.equal(checks[1].checks.passed,checks[0].checks.total)
    assert.equal(checks[1].exit,0)
    const change=events.filter(e=>e.type==='agent:change')
    assert.equal(change.length,1)
    assert.equal(change[0].change.path,source)
    const stable=await execute(spec,{access:'full',generate:()=>assert.fail(),ask:()=>assert.fail()})
    assert.equal(stable.status,'completed')
    await rollback(join(directory,'studio'),workspace,change[0].change.id)
    assert.equal(await read(source),code)
    console.log('PASS',source,checks.map(e=>e.checks),'review, saved test, rejection, stale check, rollback, undo')
  }
}finally{await rm(root,{recursive:true,force:true,maxRetries:6})}
