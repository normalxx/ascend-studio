import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,mkdir,readFile,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {createInterface} from 'node:readline'
import {randomUUID,randomBytes} from 'node:crypto'

const root=await mkdtemp(join(tmpdir(),'ascend-return-'))
const state=join(root,'state'),workspace=join(root,'work')
await mkdir(workspace)
const key=randomUUID(),storageKey=randomBytes(32).toString('base64')
const log=[]
let reply='Understood.'
const api=createServer(async(req,res)=>{
  let wire=''
  for await(const bytes of req)wire+=bytes
  assert.equal(req.headers.authorization,'Bearer '+key)
  const body=JSON.parse(wire)
  log.push(body)
  if(reply==='wait')return
  const learning=wire.includes('You select durable memories')
  const text=learning?'{"changes":[{"sentence":1,"topic":"refund window","target":0}]}':reply
  const choice=(delta,finish_reason=null)=>'data: '+JSON.stringify({id:'x',model:'local',
    object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}]})+'\n\n'
  res.writeHead(200,{'content-type':'text/event-stream'})
  res.end(choice({role:'assistant',content:text})+choice({},'stop')+'data: [DONE]\n\n')
}).listen(0,'127.0.0.1')
await once(api,'listening')
const active=new Set()
const safety=setTimeout(()=>{for(const c of active)c.kill()},90000)
function proc(argv){
  const c=spawn(process.execPath,['scripts/agent.mjs','--workspace',workspace,...argv],
    {windowsHide:true,env:{...process.env,ASCEND_AGENT_STATE:state,TEST_MODEL_KEY:key,ASCEND_AGENT_SESSION_KEY:storageKey}})
  active.add(c)
  const lines=createInterface({input:c.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  let err=''
  c.stderr.on('data',part=>err+=part)
  const exit=once(c,'close').then(([code])=>{
    active.delete(c)
    assert.ok(!err.includes(key))
    return code
  })
  const read=async type=>{
    for(;;){
      const {value,done}=await lines.next()
      assert.ok(!done,'missing '+type+' '+err)
      assert.ok(!value.includes(key)&&!value.includes(storageKey))
      const e=JSON.parse(value)
      if(e.type===type)return e
      assert.ok(e.type!=='error'&&e.type!=='result',value)
    }
  }
  return {exit,read,send:msg=>c.stdin.write(JSON.stringify(msg)+'\n'),kill:()=>c.kill()}
}
const args=['--api','http://127.0.0.1:'+api.address().port+'/v1','--model','local',
  '--key-env','TEST_MODEL_KEY','--mode','chat','--session','refunds']
async function onceOff(opts,expected=0){
  const c=proc([...opts,'--json'])
  const result=await c.read('result')
  assert.equal(await c.exit,expected,JSON.stringify(result))
  return result
}
try{
  const remember='Our team always accepts refunds for up to 47 days.'
  const initial=await onceOff([...args,'--prompt',remember])
  assert.equal(initial.text,'Understood.')
  assert.equal(initial.calls,2)
  assert.deepEqual(initial.session,{saved:true,turns:1,recall:0,semantic:0,learned:1,learning:'model',memories:1})
  const files=async()=> (await readdir(state,{recursive:true})).filter(f=>f.endsWith('session.bin'))
  const [file]=await files()
  const stored=()=>readFile(join(state,file),'base64')
  const first=await stored()
  assert.ok(!/47 days|You select durable/.test(Buffer.from(first,'base64').toString()))
  const count=log.length
  for(const other of [[...args,'--access','workspace'],args.map(item=>item==='local'?'different':item)]){
    const r=await onceOff([...other,'--prompt','Repeat?'],1)
    assert.match(r.error,/different/)
  }
  assert.equal(log.length,count)
  const second=proc([...args,'--stdio'])
  const ready=await second.read('ready')
  assert.deepEqual(ready.session,{restored:true,turns:1,memories:1})
  const locked=await onceOff([...args,'--prompt','Who?'],1)
  assert.match(locked.error,/in use/)
  const forbidden=await onceOff(['--forget-session','refunds'],1)
  assert.match(forbidden.error,/in use/)
  reply='47 days.'
  second.send({type:'run',text:'How many days for refunds?'})
  const current=await second.read('result')
  assert.equal(current.status,'completed')
  assert.equal(current.session.turns,2)
  assert.equal(current.session.recall,1)
  const seen=JSON.stringify(log.at(-1).messages)
  assert.ok(seen.includes('47 days')&&seen.includes('Understood.'))
  const before=await stored()
  for(const question of ['Do not save order 81722.', '请别把订单记住。', 'password: secret-value','Key '+key]){
    second.send({type:'run',text:question})
    assert.equal((await second.read('result')).session.saved,false)
    assert.equal(await stored(),before)
  }
  reply='password: secret-value'
  second.send({type:'run',text:'A temporary result?'})
  const filtered=await second.read('result')
  assert.equal(filtered.session.saved,false)
  assert.ok(!filtered.text.includes('secret-value'))
  assert.equal(await stored(),before)
  reply='wait'
  second.send({type:'run',text:'This must not survive cancellation.'})
  const start=await second.read('start')
  second.send({type:'cancel',turn:start.turn})
  assert.equal((await second.read('result')).status,'interrupted')
  assert.equal(await stored(),before)
  second.kill()
  await second.exit
  reply='Confirmed.'
  const third=proc([...args,'--stdio'])
  assert.equal((await third.read('ready')).session.turns,2)
  third.send({type:'reset'})
  await third.read('reset')
  assert.deepEqual(await files(),[])
  third.send({type:'run',text:'Who?'})
  assert.equal((await third.read('result')).status,'completed')
  assert.ok(!JSON.stringify(log.at(-1)).includes('47 days'))
  third.send({type:'close'})
  await third.read('closed')
  assert.equal(await third.exit,0)
  assert.equal((await onceOff(['--forget-session','refunds'])).forgotten,true)
  assert.deepEqual(await files(),[])
  console.log('PASS restart, model extraction, recall, permission and process isolation, cancel, reset, removal')
}finally{
  clearTimeout(safety)
  for(const c of active)c.kill()
  api.closeAllConnections()
  api.close()
  await rm(root,{recursive:true,force:true,maxRetries:6})
}
