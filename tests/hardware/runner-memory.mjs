// Exercise actual CLI processes, direct local weights and the local encoder.
// No API URL, external account, prompt cache or pre-seeded memories.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {withSession} from '../../src/agents/runner-session.mjs'
import {projectRoot} from '../../src/agents/runner.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {cliRuntime} from '../../src/platform/cli-runtime.mjs'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,rm,mkdir} from 'node:fs/promises'

const [, ,path,backend='auto',device]=process.argv
assert.ok(path,'Pass a model.gguf, backend and optional device')
const root=await mkdtemp(join(tmpdir(),'ascend-history-'))
const workspace=join(root,'work'),state=join(root,'state')
await mkdir(workspace)
const prompts=[
  'Our shop always accepts returns within 31 calendar days after delivery.',
  'Our shop now accepts returns within 47 calendar days after delivery.',
]
// Exceed the retained 16-pair window. A successful result then has to
// use the durable record, not old raw turns or the previous process KV.
const filler=Array.from({length:16},(_,i)=>'What is '+(1000+i)+' plus 20? Reply only with the number.')
const question='本店商品送达后，退货期限是多少个自然日（只输出数字）？'
const env={...process.env,ASCEND_AGENT_STATE:state}
async function session(queries,expected){
  const command=['scripts/agent.mjs','--workspace',workspace,'--session','policy','--gguf',resolve(path),
    '--backend',backend,...(device?['--device',device]:[]),'--mode','chat','--stdio','--steps','3',
    '--max-output','384','--context','8192']
  const child=spawn(process.execPath,command,{env,windowsHide:true,stdio:['pipe','pipe','inherit']})
  const closed=once(child,'close')
  const timer=setTimeout(()=>child.kill(),600000)
  const send=m=>child.stdin.write(JSON.stringify(m)+'\n')
  const started=performance.now()
  let count=0,last
  try{
    for await(const line of createInterface({input:child.stdout,crlfDelay:Infinity})){
      const event=JSON.parse(line)
      if(event.type==='ready'){
        assert.equal(event.source,'gguf')
        assert.equal(event.session.restored,expected)
        console.log('process',child.pid,event.backend,event.device,event.context,event.max,event.session,
          'ready_ms',Math.round(performance.now()-started))
        send({type:'run',text:queries[0]})
      }
      if(event.type==='tool'||event.type==='approval'||event.type==='error')throw Error('Unexpected execution event')
      if(event.type==='result'){
        assert.equal(event.status,'completed',event.error)
        last=event
        if(!filler.includes(queries[count])){
          console.log('result',JSON.stringify({calls:last.calls,text:last.text.slice(0,90),session:last.session,
            ms:last.elapsedMs,usage:last.usage}))
        }else assert.equal(event.text.trim(),String(1020+filler.indexOf(queries[count])))
        assert.equal(last.session.saved,true)
        if(++count===queries.length)send({type:'close'})
        else send({type:'run',text:queries[count]})
      }
    }
    assert.equal((await closed)[0],0)
    assert.equal(count,queries.length)
    return last
  }finally{
    clearTimeout(timer)
    if(child.exitCode==null){child.kill();await closed}
  }
}
async function snapshot(){
  process.env.ASCEND_AGENT_STATE=state
  const project=await projectRoot(workspace)
  const profile=await readModelProfile(resolve(path))
  const value=await withSession(project,'policy',async slot=>{
    const record=await slot.bind([project.workspace,'read',['gguf',profile.identity]],undefined,
      {runtime:cliRuntime(),secret:env.ASCEND_AGENT_SESSION_KEY})
    assert.ok(record.restored)
    return record.value
  })
  console.log('saved',JSON.stringify({turns:value.turns.length/2,
    facts:value.memories.map(m=>({revision:m.revision,embedding:!!m.embedding,text:m.text}))}))
  return value
}
try{
  const start=await session([prompts[0]],false)
  assert.equal(start.session.learning,'model')
  assert.equal(start.session.learned,1)
  const first=await snapshot()
  const updated=await session([prompts[1]],true)
  const next=await snapshot()
  assert.equal(updated.session.learning,'model')
  assert.equal(next.memories.length,1)
  assert.equal(next.memories[0].id,first.memories[0].id)
  assert.equal(next.memories[0].revision,2)
  assert.match(next.memories[0].text,/47 calendar days/)
  assert.equal(next.memories[0].embedding.length,2048)
  await session(filler,true)
  const prior=await snapshot()
  assert.equal(prior.turns.length,32)
  assert.ok(!prior.turns.some(({text:s})=>/\b(?:47|31)\b|delivery|returns/i.test(s)))
  const result=await session([question],true)
  assert.equal(result.session.semantic,1)
  assert.equal(result.text.trim(),'47')
  console.log('PASS 4 independent local CLI processes, one revised fact and semantic recall after raw turns expired')
}finally{await rm(root,{recursive:true,force:true,maxRetries:6})}
