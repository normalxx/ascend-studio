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
let script,prompts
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
  script=[...calls]
  let reviews=0,writes=0
  await writeFile(file,before)
  const agent=openUnified({workspace,runtime:resolve('runtime'),directory:join(root,'state'),
    policy,access,budget,servers:[],localOnly:true,useMemory:false,autoMemory:false,
    notify:e=>{if(e.type==='agent:change')writes++},
    ask:async r=>{
      assert.equal(r.title,'修改 '+path)
      assert.equal(await readSource(),before)
      assert.match(r.detail,/a\+b/)
      reviews++
      if(other)await writeFile(file,other)
      return accept
    },
    pool:[member({id:'local',active,sessionId:'editing'})]})
  try{await agent.run(input)}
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
  console.log('PASS reviewed body only, ambiguous scope, stale revisions, veto, read-only and no-progress recovery')
}finally{
  await api.close()
  await rm(root,{recursive:true,force:true,maxRetries:4})
}
