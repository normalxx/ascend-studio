import assert from 'node:assert/strict'
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'
import {proposals,parseProposal} from '../../src/agents/module-proposals.mjs'
import {editModules} from '../../src/agents/checked-project.mjs'
import {publishChanges} from '../../src/agents/collaboration/integration.mjs'
import {parseCases,projectRequest} from '../../src/core/test-cases.mjs'
import {evaluateCases} from '../../src/core/checked-edit.mjs'
import {applyChange,rollback} from '../../src/core/project.mjs'
import {paths,specs,source,tests,question,english,unseen} from '../fixtures/order-modules.mjs'

const repairs=[[paths[0],2,'  return items.reduce((sum, row) => sum + row.price * (row.qty - row.returned), 0)'],
  [paths[1],3,'  return Math.max(0, subtotal(items) - credit) + shipping']]
const fixed=source.map((v,i)=>v.split('\n').map((l,j)=>j===repairs[i][1]-1?repairs[i][2]:l).join('\n'))

const runtime=resolve('runtime'),plan={paths,specs}
for(const q of [question,english])assert.deepEqual(projectRequest(q),plan)
for(const prefix of ['仅解释，不改动。','不要运行。','只读。','Show an example. ','Without editing. ','npm ','Do not execute. '])
  assert.equal(projectRequest(prefix+question),undefined)
for(const q of [question.replace(' 和 ','参考'),english.replace(' and ',' using '),
  english.replace('src/order','src/items'),question.replace('src/order','tests/order'),
  question.replace('src/items','../outside'),question.replace('src/items','/absolute')])
  assert.equal(projectRequest(q),undefined,q)
const asSources=code=>new Map(paths.map((p,i)=>[p,code[i]]))
const asFiles=(code,fixture=tests)=>new Map([...asSources(code),...specs.map((p,i)=>[p,fixture[i]])])
const original=asSources(source)
const good=asSources(fixed)
const patch=rows=>editModules(original,rows)
assert.deepEqual(patch(repairs),good)
const mixed=new Map([['e.mjs','first\r\nsecond\nthird']])
assert.equal(editModules(mixed,[['e.mjs',2,'new'],['e.mjs',1,'old']]).get('e.mjs'),'old\r\nnew\nthird')
for(const n of [0,-1,1.2,'2',4])assert.throws(()=>editModules(mixed,[['e.mjs',n,'new']]))
assert.throws(()=>editModules(mixed,[['e.mjs',2,'new\nmore']]))
for(const invalid of [
  [...repairs,[specs[1],'assert.','void ']], [repairs[0],repairs[0]], [repairs[0],[paths[0],2,'1']],
  [...repairs,[paths[0],repairs[0][2],'1']], [repairs[0],[paths[1],998,'b']], [[paths[1],'','false']],
  [['../out.mjs','a','b']], [[paths[0],repairs[0][1],{}]], [repairs[0],null], {}, [], [repairs[0],[]],
])assert.throws(()=>patch(invalid))
assert.throws(()=>editModules(original,JSON.stringify(repairs).slice(0,-1)))
const cases=specs.flatMap((spec,i)=>parseCases(runtime,{paths,spec},tests[i]))
const verify=code=>evaluateCases(runtime,code,cases,AbortSignal.timeout(12000))
assert.equal((await verify(original)).passed,3)
assert.equal((await verify(good)).passed,10)
for(const next of ['node:fs','../../private.js','./outside.mjs','https://example.test/app.mjs','./order.mjs']){
  await assert.rejects(verify(asSources([fixed[0],fixed[1].replace('./items.mjs',next)])))
}
for(const bad of ['import("node:fs")','await 1','import.meta.url','export * from "../test/items.test.mjs"']){
  await assert.rejects(verify(asSources([fixed[0]+'\n'+bad,fixed[1]])))
}
const guest=asSources(['export const subtotal=()=>0',
  "import {subtotal} from './items.mjs';export const due=()=>[typeof process,typeof fetch,typeof require,subtotal()]"])
assert.equal((await evaluateCases(runtime,guest,[{origin:paths[1],name:'due',args:[],
  expected:['undefined','undefined','undefined',0]}],AbortSignal.timeout(5000))).passed,1)
console.log('PASS scoped module links, independent tests, no host bindings, unsupported imports and whole-batch rejection')

const run=async answers=>{
  const primary={local:true,id:'first',context:8192,max:2700}
  const second={...primary,id:'second'}
  const forbidden={...primary,id:'external',local:false}
  const flow={tasks:[],peak:0}
  const signal=AbortSignal.timeout(3000)
  let pending=0,overlapped=0
  const o={primary,flow,lanes:[primary,forbidden,{...second,account:true},second],width:3,signal,
    parallel:true,identity:m=>m.id,remaining:()=>6,publish:()=>{},
    async generate(m,system,body){
      assert.ok(m.local&&!m.account)
      const slot=m===primary?0:1
      assert.ok(system.includes(paths[slot])&&body.includes(paths[slot]))
      overlapped=Math.max(overlapped,++pending)
      await new Promise(resolve=>setTimeout(resolve,15))
      pending--
      return answers[slot]
    }}
  const result=await proposals(o,original,'request','instructions',true)
  assert.equal(overlapped,2)
  assert.equal(flow.peak,2)
  return result
}
const encode=rows=>'PATCH\n'+rows.map(r=>r.join('|')).join('\n')+'\nEND'
const pieces=repairs.map(r=>encode([r]))
for(const bad of [pieces[0].slice(0,-1),'Example\n'+pieces[0],pieces[0]+'\nEND',
  '\u0060\u0060\u0060\n'+pieces[0]+'\n\u0060\u0060\u0060',pieces[0].replace('|2|','|02|')])
  assert.throws(()=>parseProposal(bad,paths))
const bitwise=[[paths[0],2,'  return x|y || z']]
assert.deepEqual(parseProposal(encode(bitwise),paths),bitwise)
assert.deepEqual(await run(pieces),repairs)
assert.equal(await run([...pieces].reverse()),null)
assert.equal(await run([pieces[0],pieces[1].slice(0,-1)]),null)
console.log('PASS disjoint parallel assignments, no external/account models, reject one truncated or misplaced proposal')

const directory=await mkdtemp(join(tmpdir(),'checked-modules-')),workspace=join(directory,'work')
const get=p=>readFile(join(workspace,p),'utf8')
const put=(p,v)=>writeFile(join(workspace,p),v)
async function install(contents){for(const [p,v] of contents)await put(p,v)}
async function matches(contents){for(const [p,v] of contents)assert.equal(await get(p),v)}
// A retry can reconcile the whole workspace, but only with an editor that
// already saw the snapshot. A truncated sibling invalidates the entire batch.
{
  const primary={local:true,builtin:true,id:'a',context:8192,max:2000}
  const helper={...primary,id:'b'},spare={...primary,id:'c'}
  const models=[],rotation=[]
  const o={primary,lanes:[primary,{...spare,local:false},{...spare,account:true},helper,spare],
    question:english,parallel:true,width:2,identity:m=>m.id,signal:AbortSignal.timeout(4000),
    flow:{tasks:[],peak:0},publish:()=>{},remaining:()=>5,
    async generate(m) {
      models.push(m.id)
      if(models.length===1)throw Object.assign(Error('limit'),{code:'TEXT_OUTPUT_LIMIT'})
      return models.length===2?pieces[1]:encode(repairs)
    }}
  const attempt=first=>proposals(o,original,'request','instructions',first,rotation)
  assert.equal(await attempt(true),undefined)
  assert.equal(o.flow.tasks[0].status,'partial')
  assert.match(o.flow.tasks[0].attempts[0].error,/discarded/)
  assert.deepEqual(await attempt(false),repairs)
  assert.deepEqual(await attempt(false),repairs)
  assert.deepEqual(models,['a','b','b','a'])
  // Recheck the available context on every attempt.
  helper.context=300
  assert.deepEqual(await attempt(false),repairs)
  assert.equal(models.at(-1),'a')
  o.generate=async()=>{throw Error('cancel transport')}
  await assert.rejects(attempt(false),/cancel transport/)
}
const truncated=Symbol('incomplete response')
let replies,received
const api=await startLocalApi({context:8192,async generate({prompt},{onText}){
  received.push(prompt.text??prompt)
  const next=replies.shift()??[]
  const text=next===truncated?encode(repairs):encode(next)
  onText(text)
  return {text,finish_reason:next===truncated?'length':'stop',timings:{prompt_n:150,predicted_n:15}}
}})
const active={...api,context:8192,model:'local',identity:'local',kvCapability:false}
async function turn(sequence,{approve=true,code=source,fixture=tests,mutate,access='ask',q=question,budget=6,autoContinue=true}={}){
  const files=asFiles(code,fixture)
  await install(files)
  const events=[],reviews=[]
  replies=[...sequence];received=[]
  const agent=openUnified({runtime,directory,workspace,question:q,history:[],policy:'auto',offline:true,
    pool:[member({id:'local',active,limits:{context:8192,max:1200,autoContinue}})],
    budget,width:1,access,servers:[],extensions:[],useMemory:false,autoMemory:false,
    notify:e=>events.push(e),async ask(r){
      await matches(files)
      reviews.push(r)
      if(mutate)await mutate()
      return approve
    }})
  let result
  try{result=await agent.run(q)}
  catch(e){result={status:'failed',error:e.message}}
  finally{await agent.close()}
  return {events,reviews,result,changes:events.filter(e=>e.type==='agent:change').map(e=>e.change),
    checks:events.filter(e=>e.checks).map(e=>e.checks.passed)}
}
try{
  for(const p of ['src','test'])await mkdir(join(workspace,p),{recursive:true})
  let r=await turn([[repairs[0]],[repairs[1]]])
  assert.equal(r.result.status,'completed',JSON.stringify(r.result))
  assert.deepEqual(r.checks,[3,7,10,10])
  assert.equal(r.reviews.length,1)
  assert.ok(paths.every(p=>r.reviews[0].detail.includes(p)))
  assert.ok(!r.reviews[0].detail.includes('assert.equal'))
  assert.deepEqual(r.changes.map(c=>c.path),paths)
  await matches(asFiles(fixed))
  const outside=await evaluateCases(runtime,asSources(await Promise.all(paths.map(get))),unseen,AbortSignal.timeout(5000))
  assert.equal(outside.passed,unseen.length)
  for(const c of r.changes.reverse())await rollback(join(directory,'studio'),workspace,c.id)
  await matches(asFiles(source))
  r=await turn([truncated,repairs])
  assert.equal(r.result.status,'completed',JSON.stringify(r.result))
  assert.equal(received.length,2)
  assert.match(received[1],/discarded in full/)
  assert.ok(!received[1].includes(repairs[0][2]))
  assert.deepEqual(r.checks,[3,10,10])
  assert.equal(r.reviews.length,1)
  assert.equal(r.changes.length,2)
  await matches(asFiles(fixed))
  for(const [settings,n] of [[{budget:2},2],[{autoContinue:false},1],[{},3]]){
    r=await turn([truncated,truncated,truncated,repairs],settings)
    assert.notEqual(r.result.status,'completed')
    assert.equal(received.length,n)
    assert.equal(r.reviews.length,0)
    assert.equal(r.changes.length,0)
    assert.deepEqual(r.checks,[3])
    await matches(asFiles(source))
  }
  console.log('PASS use a fresh draft on text-only cutoff, honor opt-out and never approve an incomplete set')
  r=await turn([repairs],{access:'full',q:english})
  assert.equal(r.result.status,'completed',JSON.stringify(r.result))
  assert.equal(r.reviews.length,0)
  assert.equal(r.changes.length,2)
  await matches(asFiles(fixed))
  r=await turn([],{code:fixed})
  assert.equal(r.result.status,'completed')
  assert.equal(received.length,0)
  assert.equal(r.changes.length,0)
  r=await turn([repairs],{approve:false})
  assert.equal(r.result.status,'partial')
  assert.equal(r.changes.length,0)
  assert.equal(r.reviews.length,1)
  await matches(asFiles(source))
  r=await turn([[...repairs,[specs[0],'assert','void']],[[paths[0],2,'syntax error']],[repairs[0]]])
  assert.equal(r.result.status,'partial',JSON.stringify(r.result))
  assert.equal(r.reviews.length,0)
  assert.equal(r.changes.length,0)
  await matches(asFiles(source))
  for(const path of [specs[0],paths[1]]){
    const expected=asFiles(source)
    expected.set(path,expected.get(path)+'\n// external edit')
    r=await turn([repairs],{mutate:()=>put(path,expected.get(path))})
    assert.notEqual(r.result.status,'completed')
    assert.equal(r.changes.length,0)
    await matches(expected)
  }
  r=await turn([repairs],{fixture:[tests[0],tests[1]+'\nprocess.exit(0)']})
  assert.notEqual(r.result.status,'completed')
  assert.equal(received.length,0)
  const files=asFiles(source)
  await install(files)
  const events=[]
  const publish=validateSaved=>publishChanges({directory,workspace,runtime,
    notify:e=>events.push(e),validateSaved,signal:AbortSignal.timeout(5000),ask:async()=>true},
    files,good,async()=>files)
  await assert.rejects(publish(async()=>{
    await matches(asFiles(fixed))
    const other={directory,workspace,runtime,access:'full',signal:AbortSignal.timeout(5000)}
    await assert.rejects(applyChange(other,paths[0],'racing write'),{code:'WORKSPACE_BUSY'})
    await assert.rejects(rollback(join(directory,'studio'),workspace,r.changes[0]?.id??'x'),{code:'WORKSPACE_BUSY'})
    throw Error('saved check failed')
  }),/saved check failed/)
  await matches(files)
  assert.equal(events.length,0)
  await assert.rejects(publish(async()=>{await put(paths[0],'external');throw Error('conflict')}),/conflict/)
  assert.equal(await get(paths[0]),'external')
  assert.equal(await get(paths[1]),source[1])
  assert.equal(events.length,1)
  assert.equal(events[0].change.path,paths[0])
  console.log('PASS incremental repair, one review, revalidation, holdout, refusal, stale tests, rollback and conflicts')
}finally{
  await api.close()
  await rm(directory,{recursive:true,force:true,maxRetries:6})
}
