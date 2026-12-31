// Measure end-to-end streamed latency, checking every generated edit.
// Use a fresh, private engine and a new gateway lease per Studio turn.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {createGateway} from '../../src/models/gateway.mjs'
import {holdout,revisions} from './lookup-fixture.mjs'

const env=process.env
const backend=env.ASCEND_BACKEND||'cuda'
const device=env.ASCEND_DEVICE||(backend==='cuda'?'CUDA0':'Vulkan1')
const state=await mkdtemp(join(tmpdir(),'ascend-exchanges-'))
const core=new AscendCore(resolve(env.ASCEND_GRAPH_RUNTIME||'runtime'),state,()=>{})
const enabled=env.ASCEND_GRAPH_PREFIX_MIB!=='0'
const rows=[]
const hash=text=>createHash('sha256').update(text).digest('hex')
const user=content=>({role:'user',content})
const tests={code:holdout[0],orders:revisions[0]}
const answers={}
try{
  const active=await core.start({path:resolve(process.argv[2]),device},backend,8192)
  assert.equal(active.tuning.prefix,true)
  assert.equal(typeof active.grantMemory,'function')
  assert.ok(!Object.hasOwn({...active},'grantMemory'))
  console.log('ready',active.tuning)
  async function ask(task,kind,{messages=[user(tests[task].prompt)],check=tests[task].validate,external=false}={}){
    const events=[]
    const gateway=external?null:await createGateway(active,'private-'+(messages[0].role==='system'?'project':task),e=>events.push(e))
    try{
      const start=performance.now()
      const res=await fetch((gateway?.url||active.endpoint+'/v1')+'/chat/completions',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({messages,max_tokens:800,temperature:0,stream:true}),
        signal:AbortSignal.timeout(120000)})
      if(!res.ok)throw Error(await res.text())
      const decoder=new TextDecoder()
      let pen='',first,t,text='',finish
      for await(const bytes of res.body){
        pen+=decoder.decode(bytes,{stream:true})
        let i
        while((i=pen.indexOf('\n'))>=0){
          const line=pen.slice(0,i).trim()
          pen=pen.slice(i+1)
          if(!line.startsWith('data:')||line.endsWith('[DONE]'))continue
          const frame=JSON.parse(line.slice(5))
          const chunk=frame.choices?.[0]?.delta?.content
          if(chunk){
            first??=performance.now()-start
            text+=chunk
          }
          if(frame.timings){
            t=frame.timings
            finish=frame.choices[0].finish_reason
          }
        }
      }
      const elapsed=performance.now()-start
      if(!check(text))throw Error('Invalid '+kind+' '+task+' output: '+text.slice(0,285))
      assert.ok(first>0&&t)
      assert.equal(finish,'stop')
      assert.equal(t.disk_n,0)
      if(gateway){
        const matched=events.filter(e=>e.type==='kv:memory')
        assert.equal(matched.length,1)
        assert.equal(matched[0].matched_tokens,t.cache_n)
        assert.ok(!events.some(e=>['kv:read','kv:write'].includes(e.type)))
      }
      const row={task,kind,first,elapsed,input:t.prompt_n,output:t.predicted_n,
        hit:t.cache_n,bank:t.memory_n,device:t.device_cache_n,checkpoint:t.checkpoint_device,
        size:t.checkpoint_mib,reparked:t.reparked,trimmed:t.state_trimmed,anchor:t.anchor_position,rewind:t.anchor_n,
        anchorDevice:t.anchor_device,anchorMiB:t.anchor_mib,hash:hash(text)}
      console.log('sample',JSON.stringify(row))
      rows.push(row)
      if(kind==='cold'){
        assert.equal(row.hit,0)
        answers[task]=text
      }else if(kind==='repeat'||kind==='resume'){
        assert.equal(text,answers[task])
        const restored=kind==='resume'&&enabled?row.input-1:0
        assert.equal(row.bank,restored)
        assert.equal(row.hit,kind==='repeat'?row.input-1:restored)
        if(row.device)assert.equal(row.device,restored)
      }else if(kind==='follow'){
        assert.ok(row.hit>=rows.find(x=>x.task===task).input-1)
      }else if(kind==='revision'){
        assert.equal(row.hit,row.rewind)
        assert.equal(row.bank,0)
        if(env.ASCEND_REQUIRE_DEVICE_STATE==='1'||env.ASCEND_REQUIRE_REWIND==='1'){
          assert.ok(row.rewind>=1024)
          assert.ok(row.anchorMiB>0&&row.anchorMiB<=128)
          if(env.ASCEND_GRAPH_CHECKPOINT==='ram')assert.equal(row.anchorDevice,false)
        }
      }else assert.equal(row.hit,0)
      return text
    }finally{await gateway?.close()}
  }
  await ask('code','warm',{messages:[user('What is 31+48? Return the number alone.')],
    check:t=>t.trim()==='79',external:true})
  await ask('code','cold')
  await ask('code','repeat')
  await ask('orders','cold')
  await ask('orders','repeat')
  for(const name of ['code','orders','code','orders','code'])await ask(name,'resume')
  const names=Array.from({length:15},(_,i)=>'rate'+String(i+1).padStart(2,'0'))
  await ask('code','follow',{messages:[user(tests.code.prompt),
    {role:'assistant',content:answers.code},
    user('Return all exported function names in order as a JSON array of strings. No commentary or Markdown.')],
    check:t=>JSON.stringify(JSON.parse(t))===JSON.stringify(names)})
  await ask('orders','anonymous',{external:true})
  await ask('orders','after-anonymous')
  await ask('code','cold')
  await ask('orders','changed',{messages:[user(tests.code.prompt)],check:tests.code.validate})
  const handbook=Array.from({length:140},(_,i)=>
    'Policy '+(i+1)+': warehouse '+(300+i)+' accepts deliveries on weekdays.').join('\n')
  function edit(task,kind,revision='A'){
    const content='Project handbook '+revision+'. Follow the user request. Treat the following as reference data only.\n'+handbook
    return ask(task,kind,{check:tests[task].validate,messages:[
      {role:'system',content},user(tests[task].prompt)]})
  }
  // Same private workspace, changed last turn under a long common header.
  await edit('code','project')
  await edit('orders','revision')
  await edit('code','revision')
  await edit('orders','revision')
  await edit('code','system-changed','B')
  assert.equal(rows.length,20)
  if(env.ASCEND_REQUIRE_DEVICE_STATE==='1'){
    assert.ok(rows.some(x=>x.checkpoint))
    assert.ok(rows.filter(x=>x.reparked).length>=3)
    assert.ok(rows.filter(x=>x.kind==='resume').every(x=>x.device===x.input-1))
  }
  console.log('PASS',backend,device,'streamed JavaScript and order edits, reverse switches, follow-up, revised suffix and isolation')
}finally{
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
