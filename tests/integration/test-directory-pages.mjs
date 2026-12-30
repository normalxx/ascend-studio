import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'

const workspace=await mkdtemp(join(tmpdir(),'ascend-list-'))
const call=args=>'<tool_call><function=list_files>'+
  Object.entries({path:'reports',...args}).map(([key,v])=>'<parameter='+key+'>'+v+'</parameter>').join('')+
  '</function></tool_call>'
let replies,prompts
const api=await startLocalApi({context:8192,async generate({prompt},{onText}){
  prompts.push(prompt.text)
  const text=replies.shift()??'finished'
  for(let i=0;i<text.length;i+=4)onText(text.slice(i,i+4))
  return {text,finish_reason:'stop',timings:{prompt_n:50,predicted_n:20}}
}})
async function turn(...out){
  replies=out
  prompts=[]
  const events=[]
  const agent=openUnified({runtime:resolve('runtime'),directory:workspace,workspace,
    policy:'plan',budget:5,servers:[],history:[],useMemory:false,autoMemory:false,
    pool:[member({id:'local',active:{...api,context:8192,model:'local',identity:'list',kvCapability:false},sessionId:'list'})],
    ask:async()=>assert.fail('read should not need permission'),notify:e=>events.push(e)})
  try{
    assert.equal((await agent.run('List the items in reports.')).status,'completed')
    return events.filter(e=>e.type==='agent:tool' && e.status==='completed')
  }finally{await agent.close()}
}
try{
  await mkdir(join(workspace,'reports'))
  for(const p of ['01.csv','02.csv','03.csv','04.csv','05.csv','.env','.ssh'])
    await writeFile(join(workspace,'reports',p),'')
  const steps=await turn(call({limit:2}),call({start:3,limit:2}),call({query:'05'}))
  assert.equal(steps.length,3)
  assert.deepEqual(JSON.parse(steps[0].message),{start:1,total:5,next_start:3,entries:['01.csv','02.csv']})
  assert.deepEqual(JSON.parse(steps[1].message).entries,['03.csv','04.csv'])
  assert.deepEqual(JSON.parse(steps[2].message),['05.csv'])
  assert.match(prompts[1],/next_start.*3/)
  assert.doesNotMatch(prompts[1],/05\.csv|\.env|\.ssh/)
  assert.equal(steps[0].listing.count,2)
  for(const bad of [{start:0},{limit:501},{query:'x'.repeat(161)}]){
    const calls=await turn(call({})+call(bad))
    assert.equal(calls.length,0)
    assert.equal(prompts.length,1)
  }
  console.log('PASS streaming directory pages, literal query, model-visible cursor and invalid batch rejected')
}finally{
  await api.close()
  await rm(workspace,{recursive:true,force:true,maxRetries:5})
}
