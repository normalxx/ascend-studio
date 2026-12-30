import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,rm,writeFile,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'
import {functionReview} from '../../src/core/function-review.mjs'

const q='修复计费函数 sumCents，只修改该函数，不要修改文件的其他部分。'
assert.equal(functionReview(q),'sumCents')
assert.equal(functionReview('Only edit function sumCents. Do not modify anything else.'),'sumCents')
for(const input of ['只读。'+q,'不要修改文件。'+q,q+'不要修改源文件。','只讨论。'+q,
    '不要调用工具，'+q,'修复函数 one 和函数 two，只修改该函数，不要修改其他代码',
    '只修改该函数，不要修改其他代码','仅读取文件，不要修改它','Fix it. Do not edit anything else.'])
  assert.equal(functionReview(input),undefined,input)
const root=await mkdtemp(join(tmpdir(),'ascend-scope-'))
const workspace=join(root,'workspace')
const path='sum.mjs',file=join(workspace,path)
const before='export function sumCents(a,b){return a-b}\nexport const audit = 1\n'
const corrected=before.replace('a-b','a+b')
const call=(name,params)=>'<tool_call><function='+name+'>'+
  Object.entries(params).map(([k,v])=>'<parameter='+k+'>'+v+'</parameter>').join('')+
  '</function></tool_call>'
const read=call('read_file',{path})
const replace=(from,to)=>call('replace_text',{path,from,to})
const edit=replace('a-b','a+b')
const readSource=()=>readFile(file,'utf8')
let script,prompts,events,lastStatus
const api=await startLocalApi({context:8192,
  async generate({prompt},{onText}){
    prompts.push(prompt)
    const text=script.shift() || 'done'
    onText(text)
    return {text,finish_reason:'stop',timings:{prompt_n:100,predicted_n:8}}
  }})
const active={...api,context:8192,model:'local',kvCapability:false,identity:'local'}
async function turn(calls,{input=q,policy='auto',access='full',accept=false,other,budget=7}={}){
  prompts=[]
  events=[]
  script=[...calls]
  let reviews=0,writes=0
  await writeFile(file,before)
  const agent=openUnified({workspace,runtime:resolve('runtime'),directory:join(root,'state'),
    policy,access,budget,servers:[],localOnly:true,useMemory:false,autoMemory:false,
    notify:e=>{events.push(e);if(e.type==='agent:change')writes++},
    ask:async r=>{
      assert.equal(r.title,'修改 '+path)
      assert.equal(await readSource(),before)
      assert.match(r.detail,/a\+b/)
      reviews++
      if(other)await writeFile(file,other)
      return accept
    },
    pool:[member({id:'local',active,sessionId:'editing'})]})
  try{lastStatus=(await agent.run(input)).status}
  finally{await agent.close()}
  return {reviews,writes}
}
try{
  await mkdir(workspace)
  const none={reviews:0,writes:0}
  assert.deepEqual(await turn([read,edit],{accept:true}),{reviews:1,writes:1})
  assert.equal(await readSource(),corrected)
  assert.ok(prompts[0].text.includes('replace_text'))
  assert.doesNotMatch(prompts[0].text,/write_file|verify_project/)
  assert.deepEqual(await turn([read,edit,edit]),{reviews:1,writes:0})
  assert.equal(await readSource(),before)
  const other=before+'// newer\n'
  assert.deepEqual(await turn([read,edit],{accept:true,other}),{reviews:1,writes:0})
  assert.equal(await readSource(),other)
  for (const change of [replace('audit = 1','audit = 2'),replace('a,b','a,c'),
    replace('a-b','a+b} export function injected(){return 0'),replace('a-b','[')]) {
    assert.deepEqual(await turn([read,change],{accept:true}),none)
    assert.equal(await readSource(),before)
  }
  assert.deepEqual(await turn([edit],{accept:true}),none)
  await writeFile(join(workspace,'copy.js'),before)
  assert.deepEqual(await turn([read,edit],{accept:true}),none)
  await unlink(join(workspace,'copy.js'))
  for(const opts of [{access:'read'},{policy:'plan'},{input:'只读。'+q},{input:'不要修改任何代码。'+q}]){
    assert.deepEqual(await turn([read],opts),none)
    assert.doesNotMatch(prompts[0].text,/replace_text|write_file|verify_project/)
  }
  assert.deepEqual(await turn([read,read,read,read],{policy:'plan',budget:8}),none)
  assert.ok(prompts.length<=5)
  assert.equal(prompts.at(-1).tools.length,0)
  const input='修复 sum.mjs 里的求和错误，直接修改这一处，保留其余内容。修改后重新读取文件核对。'
  const focus={input,policy:'build',access:'ask',accept:true}
  assert.deepEqual(await turn([read,edit],focus),{reviews:1,writes:1})
  assert.equal(lastStatus,'completed')
  assert.equal(await readSource(),corrected)
  assert.equal(prompts.length,3)
  assert.match(prompts[0].text,/replace_text/)
  assert.doesNotMatch(prompts[0].text,/write_file|search_text|list_files|update_plan|verify_project/)
  const actions=events.filter(t=>t.type==='agent:tool'&&t.status==='completed')
  assert.deepEqual(actions.map(t=>t.name),['read_file','replace_text','read_file'])
  assert.ok(actions.at(-1).id.startsWith('readback-'))
  assert.deepEqual(events.filter(e=>e.type==='agent:plan').at(-1).steps.map(s=>s.status),Array(3).fill('completed'))
  assert.deepEqual(await turn([read,edit],{...focus,accept:false}),{reviews:1,writes:0})
  assert.notEqual(lastStatus,'completed')
  assert.equal(await readSource(),before)
  assert.deepEqual(await turn([read,edit],{...focus,other}),{reviews:1,writes:0})
  assert.equal(await readSource(),other)
  assert.deepEqual(await turn([read,edit],{...focus,access:'full'}),{reviews:0,writes:1})
  assert.equal(await readSource(),corrected)
  assert.deepEqual(await turn([read],{...focus,access:'read'}),none)
  assert.doesNotMatch(prompts[0].text,/replace_text/)
  for(const batch of [[edit],[read,edit+edit],[read+call('read_file',{path:'other.js'})]]){
    await assert.rejects(turn(batch,focus))
    assert.equal(events.filter(t=>t.type==='agent:change').length,0)
    assert.equal(await readSource(),before)
  }
  console.log('PASS one-file workflow, verified readback, rejected and conflicting writes')
  console.log('PASS reviewed body only, ambiguous scope, stale revisions, veto, read-only and no-progress recovery')
}finally{
  await api.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
