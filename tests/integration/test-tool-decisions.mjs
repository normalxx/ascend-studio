import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'
import {prepareCalls,toolReview,interruptTools} from '../../src/agents/tool-batch.mjs'

const missing=[{}, {id:'tool_1'}, {id:''}]
assert.ok(prepareCalls(missing,0))
assert.deepEqual(missing.map(t=>t.id),['tool_2','tool_1','tool_3'])
for(const pair of [[{id:'a'},{id:'a'}],[{id:123}],[{id:' '}],[{},{}]])
  assert.equal(prepareCalls(pair,pair[0].id===undefined?47:0),false)

const signal=new AbortController()
const catalog=new AbortController()
const stale=toolReview(()=>{catalog.abort();return false},signal.signal,1,1)
assert.equal(await stale.ask({invalidate:catalog.signal}),false)
assert.equal(stale.declined,false)
const cancelled=toolReview(()=>{signal.abort();return false},signal.signal,1,1)
await assert.rejects(cancelled.ask({}),{name:'AbortError'})
assert.equal(cancelled.declined,false)
const pending={tools:[{started:12,status:'running'},{status:'completed'},{status:'declined'}]}
interruptTools(pending,21)
interruptTools(pending,38)
assert.deepEqual(pending.tools,[{started:12,status:'interrupted',duration:9},{status:'completed'},{status:'declined'}])

const workspace=await mkdtemp(join(tmpdir(),'ascend-decision-'))
const write=file=>'<tool_call><function=write_file><parameter=path>'+file+'</parameter>'+
  '<parameter=content>approved text</parameter></function></tool_call>'
const read='<tool_call><function=read_file><parameter=path>private.txt</parameter></function></tool_call>'
let replies,prompts
const api=await startLocalApi({
  context:8192,
  async generate({prompt},{onText}){
    prompts.push(prompt.text)
    const text=replies.shift()??'Finished.'
    onText(text)
    return {text,finish_reason:'stop',timings:{prompt_n:9,predicted_n:64}}
  },
})
const active={...api,context:8192,model:'fixture',identity:'fixture',kvCapability:false}
async function turn(outputs,limit,access='ask'){
  replies=outputs
  prompts=[]
  const asked=[],tools=[]
  const agent=openUnified({
    runtime:resolve('runtime'),directory:workspace,workspace,policy:'build',access,
    budget:6,servers:[],history:[],autoMemory:false,useMemory:false,
    pool:[member({id:'local',active,sessionId:'approval'})],
    ask:async r=>{asked.push(r);return asked.length<=limit},
    notify:e=>{if(e.type==='agent:tool')tools.push(e)},
  })
  try{
    const result=await agent.run('Prepare the requested order reports.')
    return {asked,tools,status:result.status}
  }finally{await agent.close()}
}

try{
  await writeFile(join(workspace,'private.txt'),'sensitive fixture')
  const batch=[write('summary.txt'),write('detail.txt'),read].join('\n')
  for(const limit of [0,1]){
    const {asked,tools,status}=await turn([batch,write('unexpected.txt')],limit)
    assert.equal(status,'partial')
    assert.equal(prompts.length,1)
    assert.equal(asked.length,limit+1)
    assert.deepEqual(asked.at(-1).batch,{index:limit+1,total:3})
    assert.deepEqual(asked.at(-1).fileReview,{operation:'create',path:limit?'detail.txt':'summary.txt'})
    assert.equal(tools.at(-1).status,'declined')
    assert.equal(tools.at(-1).skipped,2-limit)
    assert.equal(tools.length,2*asked.length)
    assert.ok(!tools.some(e=>e.name==='read_file'))
    for(const f of ['detail.txt','unexpected.txt',...(!limit?['summary.txt']:[])])
      await assert.rejects(readFile(join(workspace,f)),{code:'ENOENT'})
  }
  assert.equal(await readFile(join(workspace,'summary.txt'),'utf8'),'approved text')
  const ok=await turn([write('detail.txt'),read],0,'full')
  assert.equal(ok.status,'completed')
  assert.equal(ok.asked.length,0)
  assert.equal(prompts.length,3)
  assert.match(prompts.at(-1),/sensitive fixture/)
  const finished=ok.tools.filter(t=>t.status==='completed')
  assert.equal(finished.length,2)
  assert.notEqual(finished[0].id,finished[1].id)
  console.log('PASS batch decisions, skipped reads, no retry, applied changes, cancellation and full access')
}finally{
  await api.close()
  await rm(workspace,{recursive:true,force:true})
}
