import {resolve,join} from 'node:path'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {projectCheck} from '../../src/core/intent.mjs'
import {projectCheckRun,scriptEnvironment} from '../../src/tools/project-check.mjs'
import {transferGate,historyFor,transferScope} from '../../src/agents/transfer.mjs'
import {toolsFor} from '../../src/agents/unified.mjs'
import {applyChange} from '../../src/core/project.mjs'

assert.equal(toolsFor('仅讨论如何修复这个项目'),'chat')
assert.equal(toolsFor('只分析项目，不要修改源码'),'plan')
assert.equal(toolsFor('看 PR #5'),'research')
assert.equal(toolsFor('继续看 CI'),'research')
assert.equal(toolsFor('帮我跑 npm test'),'build')
assert.equal(projectCheck('请在当前项目运行 npm run lint'),'lint')
for(const q of ['npm test && echo bad','npm run arbitrary','仅讨论如何运行 npm test','不执行 npm test',
  'npm test\nnpm run build','Do not run npm test','npm test; exit 0']) assert.ok(!projectCheck(q),q)
const m={id:'service-a',service:'example.test',model:'text',protocol:'chat',local:false}
const local={id:'local',local:true}
const build=ask=>transferGate({ask,pool:[m,local],signal:new AbortController().signal,
  flow:{warnings:[]},publish:()=>{}})
let count=0
const gate=build(async()=>{count++;return {choice:'task'}})
const send=(gate,body={input:'a'},phase='worker')=>gate.before(m,{phase},body)
await Promise.all([send(gate),send(gate)])
assert.equal(count,1)
await send(gate,{input:'longer'})
await send(gate,{messages:[{role:'tool',content:'verified'}]})
await send(gate,{messages:[{role:'tool',content:'verified'}]})
await send(gate,{input:'a'},'final')
assert.equal(count,5)
assert.throws(()=>transferScope({input:'Bearer '+'X'.repeat(24)}),/密钥/)
const long=transferScope({input:'before'+'x'.repeat(20000)+'middle'+'y'.repeat(20000)+'after'})
assert.ok(long.large && long.preview.includes('middle'))
await assert.rejects(send(build(async()=>({choice:'omit-history'}))),/无效的审批选项/)
const denied=build(async()=>false)
await assert.rejects(send(denied),/拒绝/)
assert.ok(!denied.available(m))
const lock=build(async()=>({choice:'local'}))
const sequence=await Promise.allSettled([send(lock),send(lock)])
assert.ok(sequence.every(item=>item.status==='rejected'))
assert.ok(lock.signal.aborted && !lock.available(m) && lock.available(local))
assert.ok(historyFor([{role:'user',text:'A'},{role:'assistant',privateContext:true}],false).every(r=>r.localOnly))
console.log('PASS task grants, new categories, cancellation, masks and local restrictions')

const workspace=await mkdtemp(join(tmpdir(),'ascend-access-'))
const runtime=resolve('runtime')
const manifest=join(workspace,'package.json')
const pkg=scripts=>writeFile(manifest,JSON.stringify({name:'sample',scripts}))
const events=[]
const test=(overrides={})=>projectCheckRun({runtime,workspace,
  question:'帮我跑 npm test',policy:'auto',notify:e=>events.push(e),ask:async()=>true,...overrides})
try {
  assert.equal(scriptEnvironment(runtime,{PRIVATE:'secret'}).PRIVATE,undefined)
  for(const hidden of ['echo API_KEY=example-private','echo example\u200bname','echo \x1b[32mok','x'.repeat(8100)]){
    await pkg({pretest:hidden,test:'node check.cjs'})
    let prompts=0
    const blocked=test({ask:async()=>{prompts++;return false}})
    try{
      assert.equal((await blocked.run()).status,'partial')
      assert.equal(prompts,0)
      assert.doesNotMatch(JSON.stringify(events),/example-private/)
    }finally{await blocked.close()}
  }
  await pkg({pretest:'node -v',test:'node check.cjs',posttest:'node -v'})
  await writeFile(join(workspace,'check.cjs'),"console.log('RESULT-OK')")
  assert.equal((await test({access:'read'}).run()).status,'partial')
  assert.equal((await test({offline:true}).run()).status,'partial')
  assert.equal((await test({ask:()=>false}).run()).status,'partial')
  assert.equal(events.filter(e=>e.type==='agent:tool').length,0)
  const first=test({ask:async request=>{
    assert.ok(request.projectCheck)
    assert.match(request.detail,/pretest  node -v\ntest  node check.cjs\nposttest  node -v/)
    return true
  }})
  assert.equal((await first.run()).status,'completed')
  await first.close()
  assert.match(events.find(e=>e.delta?.includes('RESULT-OK')).delta,/退出码 0/)
  const changed=test({ask:async()=>{await pkg({test:'node -e "process.exit(6)"'});return true}})
  assert.equal((await changed.run()).status,'partial')
  assert.match(events.at(-2).delta,/审批后发生变化/)
  assert.equal((await test().run()).status,'partial')
  assert.match(events.at(-2).delta,/退出码 6/)
  const original=await readFile(manifest,'utf8')
  await assert.rejects(applyChange({workspace,runtime,access:'read'},'package.json','{}'),/只读/)
  assert.equal(await readFile(manifest,'utf8'),original)
  await pkg({test:'node -e "setTimeout(()=>{},30000)"'})
  const slow=test({timeout:1200})
  const start=Date.now()
  assert.equal((await slow.run()).status,'partial')
  assert.ok(Date.now()-start<15000)
  assert.match(events.at(-2).delta,/超时/)
  await slow.close()
  console.log('PASS npm approval, changed scripts, success, failure, timeout, read-only guard')
} finally { await rm(workspace,{recursive:true,force:true,maxRetries:3}) }

{
  const revocable=build(async()=>({choice:'task'}))
  assert.equal(revocable.canSwitch(),true)
  await send(revocable)
  revocable.useLocal()
  assert(revocable.signal.aborted)
  assert.equal(revocable.canSwitch(),false)
  assert.throws(()=>revocable.check(m),{code:'LOCAL_ONLY'})
  await assert.rejects(send(revocable),{code:'LOCAL_ONLY'})
  assert.doesNotThrow(()=>revocable.check(local))
}
