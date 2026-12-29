import assert from 'node:assert/strict'
import {mkdtemp,writeFile,readFile,mkdir,rm} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'
import {parseCases,testRequest} from '../../src/core/test-cases.mjs'
import {evaluateCases} from '../../src/core/checked-edit.mjs'

const runtime=resolve('runtime')
const path='src/bill.mjs',spec='test/bill.test.mjs'
const question='修复 src/bill.mjs 的优惠金额错误，运行 test/bill.test.mjs 复测。'
const target={path,spec}
assert.deepEqual(testRequest(question),target)
assert.deepEqual(testRequest('Fix src/bill.mjs and run test/bill.test.mjs.'),target)
for(const input of ['只讨论。','不要执行。','不要修改。','示例。','npm test ','how would you ','../foo.js ','no tests ','只读。'])
  assert.equal(testRequest(input+question),undefined,input)
const source='export function due(total, credit) { return Math.max(0, total + credit) }\n'
const good=source.replace('+','-')
const fixture=`import assert from 'node:assert/strict'
import test from 'node:test'
import {due as payable} from '../src/bill.mjs'
test('balance',()=>{
  assert.equal(payable(470,88),382)
  assert.strictEqual(payable(10,47),0)
})
assert.equal(payable(83,0),83)
`
const cases=parseCases(runtime,target,fixture)
assert.equal(cases.length,3)
for(const text of [
  fixture+'process.exit()',fixture+'assert.equal(payable(42,1),41)\nthrow 3',
  fixture.replace('payable(470','other(470'),fixture.replace('470','4+1'),
  fixture.replace('470','()=>process'),fixture.replace('470','{a:1,a:2}'),
  fixture.replace('470','-0'),fixture.replace('470','123n'),
  fixture.replace('470','{__proto__:true}'),fixture.replace('470','[/x/]'),
  fixture.replace('../src/bill','../../src/bill'),fixture.replace('strictEqual','ok'),
  fixture.replace('node:assert/strict','node:assert'),fixture.replace('()=>','async()=>'),
  fixture.replace('payable(83','payable?.(83'),fixture.replace('payable(83','eval(83'),
  fixture+"\nassert.equal(payable(1,2),0)".repeat(62)
])assert.throws(()=>parseCases(runtime,target,text))
const verify=(code,suite=cases,signal=AbortSignal.timeout(12000))=>evaluateCases(runtime,code,suite,signal)
assert.equal((await verify(source)).passed,1)
assert.equal((await verify(good)).passed,3)
for(const code of ['import fs from "node:fs";'+good,'export function due(){while(true){}}',
  'export function due(){return new Date()}','export async function due() {return 1}',
  'export const due=()=>[,,,]','export const due=()=>({get x(){return 7}})',
  'export const due=()=>NaN','export const due=()=>undefined','export const due=()=>10n',
  'export const due=()=>({toJSON(){return 0}})','export const due = ()=> {throw "example"}'])
  await assert.rejects(verify(code))
const isolated='export const due=()=>[typeof process,typeof require,typeof fetch,typeof WebAssembly,typeof global,typeof Deno]'
assert.equal((await verify(isolated,[{name:'due',args:[],expected:Array(6).fill('undefined')}])).passed,1)
const objectCases=parseCases(runtime,target,fixture.split('test(\'balance')[0]+
  "assert.deepEqual(payable({value: [7,2],code: 'Q'}),{amount:5,reference:'Q'})")
assert.equal((await verify('export const due=o=>({reference:o.code,amount:o.value[0]-o.value[1]})',objectCases)).passed,1)
const controller=new AbortController()
const hang=verify('export function due(){while(true){}}',cases,controller.signal)
setTimeout(()=>controller.abort(),60)
await assert.rejects(hang,{name:'AbortError'})
console.log('PASS strict fixture grammar, offline JS, no host bindings, JSON values, cancellation and limits')

const dir=await mkdtemp(join(tmpdir(),'ascend-fixtures-'))
const workspace=join(dir,'work')
const file=join(workspace,path),test=join(workspace,spec)
const tool=(name,data)=>'<tool_call><function='+name+'>'+Object.entries(data)
  .map(([k,v])=>'<parameter='+k+'>'+v+'</parameter>').join('')+'</function></tool_call>'
const read=tool('read_file',{path})
const change=(op,file=path)=>tool('replace_text',{path:file,from:'total + credit',to:'total '+op+' credit'})
let script,prompts
const api=await startLocalApi({context:8192,async generate({prompt},{onText}){
  prompts.push(prompt)
  const text=script.shift()||'Done'
  onText(text)
  return {text,finish_reason:'stop',timings:{prompt_n:100,predicted_n:8}}
}})
const active={...api,context:8192,model:'local',identity:'local',kvCapability:false}
async function turn(sequence,{approve=true,code=source,tests=fixture,mutate,access='ask'}={}){
  const events=[],reviews=[]
  script=[...sequence];prompts=[]
  await writeFile(file,code)
  await writeFile(test,tests)
  const agent=openUnified({runtime,directory:dir,workspace,question,history:[],policy:'auto',
    pool:[member({id:'local',active,limits:{context:8192,max:1100}})],
    budget:8,width:1,access,servers:[],extensions:[],useMemory:false,autoMemory:false,
    notify:e=>events.push(e),async ask(r){
      assert.equal(await readFile(file,'utf8'),code)
      reviews.push(r)
      if(mutate)await mutate()
      return approve
    }})
  let result
  try{result=await agent.run(question)}finally{await agent.close()}
  return {events,reviews,code:await readFile(file,'utf8'),result,tests:await readFile(test,'utf8'),
    changes:events.filter(e=>e.type==='agent:change'),checks:events.filter(e=>e.checks).map(e=>e.checks.passed)}
}
try{
  for(const sub of ['src','test'])await mkdir(join(workspace,sub),{recursive:true})
  const sample=await turn([read,change('*'),change('-')])
  assert.equal(sample.result.status,'completed')
  assert.deepEqual(sample.checks,[1,0,3,3])
  assert.equal(sample.code,good)
  assert.equal(sample.tests,fixture)
  assert.equal(sample.changes.length,1)
  assert.equal(sample.reviews.length,1)
  assert.match(sample.reviews[0].detail,/total - credit/)
  assert.doesNotMatch(sample.reviews[0].detail,/total \* credit/)
  assert.match(prompts[2].text,/No file changed/)
  const syntax=await turn([read,change(')'),change('-')])
  assert.equal(syntax.result.status,'completed')
  assert.equal(syntax.code,good)
  assert.equal(syntax.reviews.length,1)
  assert.equal(syntax.events.filter(e=>e.checks?.failures).length,0)
  const repeated=await turn([read,change('*'),change('/'),change('%'),change('-')])
  assert.equal(repeated.result.status,'partial')
  assert.equal(repeated.code,source)
  assert.equal(repeated.reviews.length,0)
  const clean=await turn([read,change('*')],{code:good})
  assert.equal(clean.result.status,'completed')
  assert.equal(clean.reviews.length,0)
  assert.deepEqual(clean.checks,[3])
  assert.deepEqual(clean.events.filter(e=>e.type==='agent:plan').at(-1).steps.map(x=>x.status),Array(3).fill('completed'))
  for(const options of [{approve:false},{mutate:()=>writeFile(test,fixture+'\n')},{tests:fixture+'runMe()'}]){
    const r=await turn([read,change('-')],options)
    assert.equal(r.changes.length,0)
    assert.equal(r.code,source)
    assert.notEqual(r.result.status,'completed')
  }
  await assert.rejects(turn([read,change('-',spec)]))
  assert.equal(await readFile(test,'utf8'),fixture)
  assert.equal(await readFile(file,'utf8'),source)
  console.log('PASS real local check before edit, bad patch withheld, new proposal, approval, independent readback and retest')
}finally{await api.close();await rm(dir,{recursive:true,force:true,maxRetries:4})}
