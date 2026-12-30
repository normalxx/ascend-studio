import assert from 'node:assert/strict'
import {estimate} from '../../src/core/context.mjs'
import {directoryOutput,extensionOutput,toolOutput} from '../../src/agents/tool-output.mjs'
import {outcome,stepTitle,recoveryFolder,describeSteps,quoteState,outputHint} from '../../src/ui/tool-history.mjs'

const data=(text,more={})=>({type:'text',text,...more})
const truncated={_meta:{'ascend.studio/truncated':true}}
for(const [source,expected] of [
  [{content:[data('ordinary…')]},'ordinary…'],
  [{structuredContent:{truncated:true}},'{"truncated":true}'],
  [{content:[data('a'),data('b')]},'a\nb'],
]){
  const step={}
  assert.equal(toolOutput(extensionOutput(source),160,step),expected)
  assert.equal(step.excerpt,undefined)
}
assert.throws(()=>extensionOutput({content:[data('not found')],isError:true}),/not found/)
for(const [value,reason] of [
  [extensionOutput({content:[data('north',truncated)]}),'source'],
  [extensionOutput({content:[data('short')],...truncated}),'source'],
  [extensionOutput({content:[data('first'),{type:'image',data:'hidden'}]}),'media'],
  ['前言💡'.repeat(3000),'budget'],
  [directoryOutput(Array(501).fill('entry')),'directory'],
  [{limited:true,matches:['a']},'search'],
]){
  for(let budget=160;budget<175;budget++){
    const step={name:'search_text',status:'completed'}
    const output=toolOutput(value,budget,step)
    assert.equal(step.excerpt,reason)
    assert.ok(output.isWellFormed() && output.endsWith(step.message))
    assert.ok(estimate(output)<=budget)
    assert.ok(outputHint(step,true) && outputHint(step,false))
    assert.equal(quoteState(step,step.message),'skip')
    assert.doesNotMatch(output,/hidden/)
  }
}
assert.equal(directoryOutput(Array(500).fill('item')).length,500)
const done={status:'completed',id:'success'}
for(const status of ['failed','declined','interrupted','running','partial']) {
  assert.equal(quoteState({status},'x'),'skip')
}
assert.equal(quoteState(done,'x'.repeat(16000)),'ready')
assert.equal(quoteState(done,'x'.repeat(16001)),'oversize')
assert.equal(quoteState({...done,read:{partial:true}},'page'),'skip')
assert.equal(outcome({...done,name:'run_tests',checks:{passed:4,total:5}}),'checks')
const rows=[done,{...done,id:'cut',excerpt:'budget'},{id:'later',status:'failed'}]
assert.equal(describeSteps(rows,true).target,'later')
assert.equal(describeSteps(rows.slice(0,2),false).target,'cut')
assert.equal(describeSteps([done],true).text,'1 tool step')
console.log('PASS tool output provenance, text budgets, partial content and quote policy')

const missing={name:'read_file',status:'failed',message:'ENOENT'}
for(const path of ['../bad','./../secret','file:bad','/root/file','src/../x','\\\\server\\file','bad\nfile','a//b']) {
  assert.equal(recoveryFolder({...missing,args:JSON.stringify({path})}),undefined)
}
assert.equal(recoveryFolder({...missing,args:'{}'}),undefined)
const lost={...missing,args:JSON.stringify({path:'src\\wrong.txt'})}
assert.equal(recoveryFolder(lost),'src/')
assert.equal(recoveryFolder({...lost,status:'completed'}),undefined)
assert.equal(recoveryFolder({...lost,message:'Denied'}),undefined)
assert.equal(stepTitle(lost,true),'Read file · wrong.txt')
assert.equal(stepTitle({name:'extension__tool'},false),'extension__tool')

const checkpoint=(stage,passed,path='a.mjs')=>({name:'run_tests',id:stage,stage,
  args:JSON.stringify({path,spec:'a.test.mjs',stage}),status:'completed',checks:{passed,total:10}})
const repaired=[checkpoint('before',3),checkpoint('candidate',4),checkpoint('saved',10)]
const final=describeSteps(repaired,false,true)
assert.equal(final.text,'工具记录 · 3 步 · 复测 10/10')
assert.equal(final.target,'saved')
assert.deepEqual([...final.retired].sort(),[0,1])
assert.equal(describeSteps(repaired,true,false).kind,'checks')
assert.equal(describeSteps([repaired[0],checkpoint('saved',10,'b.mjs')],true,true).kind,'checks')
assert.equal(describeSteps([repaired[0],checkpoint('candidate',10)],true,true).kind,'checks')
assert.equal(describeSteps([...repaired,{id:'other',status:'failed'}],true,true).target,'other')
assert.equal(describeSteps([repaired[2],repaired[1]],true,true).target,'candidate')
assert.equal(describeSteps([{...repaired[0],args:'bad'},repaired[2]],true,true).kind,'checks')
assert.equal(describeSteps([{...repaired[1],status:'failed',discardedCandidate:true},repaired[2]],true,true).kind,'completed')
