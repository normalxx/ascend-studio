import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {member,openUnified} from '../../src/agents/unified.mjs'

const workspace=await mkdtemp(join(tmpdir(),'ascend-pages-'))
const file='audit.txt'
const source=Array.from({length:40000},(_,i)=>'Shipment '+(3000+i)+' returned goods').join('\r\n')
const call=(path,cursor)=>'<tool_call><function=read_file><parameter=path>'+path+'</parameter>'+
  (cursor?'<parameter=cursor>'+cursor+'</parameter>':'')+'</function></tool_call>'
const prompts=[]
let stale=false,invalid=false,malformed=false
const api=await startLocalApi({context:8192,async generate({prompt},{onText}){
  prompts.push(prompt.text)
  const cursor=prompts.length-1
  let text=cursor>1?'done':call(file,cursor)
  if(invalid)text=call(file)+call('other.txt',1)
  if(malformed&&cursor)text=call(file,1).replace('cursor>1','cursor>-1')
  if(cursor===1&&stale)await writeFile(join(workspace,file),'Replacement document')
  onText(text)
  return {text,finish_reason:'stop',timings:{prompt_n:80,predicted_n:20}}
}})
const active={...api,context:8192,model:'pages',identity:'pages',kvCapability:false}
async function check(){
  prompts.length=0
  const tools=[],deltas=[]
  const client=openUnified({
    runtime:resolve('runtime'),workspace,directory:workspace,policy:'plan',budget:6,servers:[],history:[],
    autoMemory:false,useMemory:false,pool:[member({id:'local',active,sessionId:'read'})],
    ask:async()=>assert.fail('unexpected approval'),
    notify:e=>{
      if(e.type==='agent:tool')tools.push(e)
      if(e.type==='agent:delta')deltas.push(e.delta)
    },
  })
  let result
  try{result=await client.run('读取 audit.txt 首两页发货记录并对比，禁止修改文件。')}
  catch(e){
    if(!invalid&&!malformed)throw e
    assert.match(e.message,/续读位置|工具调用|文件续读/)
  }
  finally{await client.close()}
  return {tools:tools.filter(e=>e.status!=='running'),result,answer:deltas.join('')}
}
try{
  await writeFile(join(workspace,file),source)
  const {tools,result}=await check()
  assert.equal(result.status,'completed')
  assert.equal(prompts.length,3)
  assert.equal(tools.length,2)
  const [a,b]=tools
  assert.ok(a.read.partial && b.read.continued)
  assert.match(prompts[1],/cursor=1/)
  assert.equal(b.read.from,a.read.to)
  assert.equal(a.message+b.message,source.slice(0,b.read.to))
  assert.ok(prompts[2].includes('Shipment '+(3000+b.read.start-1)))
  malformed=true
  const bad=await check()
  assert.notEqual(bad.result?.status,'completed')
  assert.doesNotMatch(bad.answer,/<tool_call>/)
  assert.equal(bad.tools.length,1)
  assert.equal(prompts.length,2)
  malformed=false
  stale=true
  const later=await check()
  assert.equal(later.tools.at(-1).status,'failed')
  assert.match(later.tools.at(-1).message,/文件已变化/)
  assert.ok(!prompts.some(p=>p.includes('Replacement document')))
  stale=false
  invalid=true
  const foreign=await check()
  assert.deepEqual(foreign.tools,[])
  assert.equal(prompts.length,1)
  console.log('PASS local HTTP read cursor, same-turn continuity, changed source, and zero dispatch for invalid batch')
}finally{
  await api.close()
  await rm(workspace,{force:true,recursive:true,maxRetries:4})
}
