import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'

const root=await mkdtemp(join(tmpdir(),'ascend-runner-'))
const workspace=join(root,'work')
await mkdir(workspace)
const file=join(workspace,'orders.mjs')
const source='export const due = (a,b) => a + b\n'
const fixed=source.replace('a + b','a - b')
await writeFile(file,source)
const key=randomUUID()
const env={...process.env,ASCEND_AGENT_STATE:join(root,'state'),UNIT_MODEL_KEY:key}
const entry='scripts/agent.mjs'
const log=[]
let reply
const api=createServer(async(req,res)=>{
  let text=''
  for await(const chunk of req)text+=chunk
  assert.equal(req.url,'/v1/chat/completions')
  assert.equal(req.headers.authorization,'Bearer '+key)
  const body=JSON.parse(text)
  assert.equal(body.model,'loopback')
  log.push(body)
  if(reply==='block')return
  const next=typeof reply==='function'?reply(body):reply
  res.writeHead(200,{'content-type':'text/event-stream'})
  function send(delta,finish_reason=null){
    res.write('data: '+JSON.stringify({id:'cmpl-1',object:'chat.completion.chunk',created:1,
      model:'loopback',choices:[{index:0,delta,finish_reason}]})+'\n\n')
  }
  if(typeof next==='string'){
    send({role:'assistant',content:next.slice(0,10)})
    send({content:next.slice(10)})
    send({},'stop')
  }else{
    send({role:'assistant',tool_calls:[{index:0,type:'function',id:'call_'+log.length,
      function:{name:next.name,arguments:JSON.stringify(next.args)}}]})
    send({},'tool_calls')
  }
  res.end('data: [DONE]\n\n')
}).listen(0,'127.0.0.1')
await once(api,'listening')
const args=['--workspace',workspace,'--api','http://127.0.0.1:'+api.address().port+'/v1',
  '--model','loopback','--key-env','UNIT_MODEL_KEY','--mode','build']
const patch={name:'replace_text',args:{path:'orders.mjs',from:'a + b',to:'a - b'}}
const local=new Set()
function child(argv) {
  const c=spawn(process.execPath,[entry,...argv],{env,windowsHide:true})
  local.add(c)
  let out='',err=''
  c.stdout.on('data',s=>out+=s)
  c.stderr.on('data',s=>err+=s)
  const done=once(c,'close').then(([code])=>{
    local.delete(c)
    assert.ok(!out.includes(key)&&!err.includes(key),'The runner must not echo provider credentials')
    return {code,out,err}
  })
  return {c,done}
}
async function single(argv,code,input=''){
  const {c,done}=child(argv)
  c.stdin.end(input)
  const result=await done
  assert.equal(result.code,code,result.err+' '+result.out)
  return result
}
const timer=setTimeout(()=>{for(const c of local)c.kill()},80000)
try{
  const body='Fix the subtraction in orders.mjs using replace_text.'
  reply=patch
  const r=await single([...args,'--json','--prompt',body],1)
  assert.ok(!log.at(-1).tools?.some(t=>t.function?.name==='replace_text'))
  assert.equal(await readFile(file,'utf8'),source)
  assert.ok(r.out.includes('"failed"'))
  reply=b=>b.messages.at(-1).role==='tool'?'Reviewed.':patch
  await single([...args,'--access','ask','--prompt','-'],2,body)
  assert.equal(await readFile(file,'utf8'),source)
  const {c,done}=child([...args,'--access','ask','--stdio'])
  const lines=createInterface({input:c.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]()
  const send=value=>c.stdin.write(JSON.stringify(value)+'\n')
  async function read(type){
    for(;;){
      const {value,done}=await lines.next()
      assert.ok(!done,'Unexpected runner exit: '+type)
      const e=JSON.parse(value)
      if(e.type===type)return e
      assert.ok(!['result','error'].includes(e.type),value)
    }
  }
  assert.equal((await read('ready')).local,true)
  c.stdin.write('not-json\n')
  assert.match((await read('error')).error,/Invalid JSON/)
  send({type:'run',text:'x'.repeat(513*1024)})
  assert.match((await read('error')).error,/too large/)
  send({type:'run',text:body})
  const first=await read('approval')
  assert.ok(first.detail.includes('a - b')&&first.detail.includes('a + b'))
  send({type:'run',text:'concurrent attempt'})
  assert.match((await read('error')).error,/busy/)
  send({type:'answer',turn:first.turn,id:randomUUID(),choice:'allow'})
  assert.match((await read('error')).error,/Expired/)
  send({type:'cancel',turn:first.turn})
  assert.equal((await read('result')).status,'interrupted')
  send({type:'run',text:body})
  const second=await read('approval')
  send({type:'answer',turn:first.turn,id:first.id,choice:'allow'})
  assert.match((await read('error')).error,/Expired/)
  assert.equal(await readFile(file,'utf8'),source)
  send({type:'answer',turn:second.turn,id:second.id,choice:'allow'})
  const result=await read('result')
  assert.equal(result.status,'completed',JSON.stringify(result))
  assert.equal(result.changes.length,1)
  assert.ok(result.firstToolMs>=0 && result.firstToolMs<=result.firstTextMs)
  assert.ok(result.calls>=2 && result.elapsedMs>=result.firstTextMs)
  assert.equal(await readFile(file,'utf8'),fixed)
  reply='Answer: '+key
  send({type:'run',text:'Describe the previous change.'})
  const progress=await read('progress')
  assert.equal(progress.phase,'writing')
  assert.equal(progress.text,undefined)
  const echo=await read('result')
  assert.ok(!echo.text.includes(key))
  assert.ok(JSON.stringify(log.at(-1)).includes('Reviewed.'))
  reply='OK'
  send({type:'run',text:'One more question.'})
  await read('result')
  assert.ok(!JSON.stringify(log.at(-1).messages).includes(key))
  send({type:'reset'})
  await read('reset')
  reply='Ready'
  send({type:'run',text:'Are you ready?'})
  assert.equal((await read('result')).text,'Ready')
  assert.ok(!JSON.stringify(log.at(-1)).includes('Reviewed.'))
  send({type:'close'})
  await read('closed')
  c.stdin.end()
  assert.equal((await done).code,0)
  const undo=['--workspace',workspace,'--undo',result.changes[0]]
  await writeFile(file,'another edit')
  await single(undo,1)
  assert.equal(await readFile(file,'utf8'),'another edit')
  await writeFile(file,fixed)
  await single(undo,0)
  assert.equal(await readFile(file,'utf8'),source)
  reply=b=>b.messages.at(-1).role==='tool'?'No changes.':
    {...patch,args:{...patch.args,to:'a - b // \u202e'}}
  await single([...args,'--access','ask','--prompt',body],2)
  assert.equal(await readFile(file,'utf8'),source)
  reply=b=>b.messages.at(-1).role==='tool'?'Fixed.':patch
  await single([...args,'--access','workspace','--prompt',body],0)
  assert.equal(await readFile(file,'utf8'),fixed)
  const before=log.length
  for(const url of ['https://models.invalid/v1','http://user:pass@127.0.0.1/a','http://127.0.0.1:1/v1?x=123']){
    await single(['--workspace',workspace,'--model','fixture','--api',url,'--prompt','test'],1)
  }
  assert.equal(log.length,before)
  const cloudArgs=['--workspace',workspace,'--model','x:cloud','--api',args[3],'--prompt','test']
  await single(cloudArgs,1)
  await single([...cloudArgs,'--allow-remote'],1)
  assert.equal(log.length,before)
  reply='block'
  const stopped=await single([...args,'--prompt','timeout test','--timeout','1','--json'],130)
  assert.match(stopped.out,/timed out/)
  console.log('PASS CLI read-only, approval, cancellation, replay rejection, key masking, history, reset, undo and timeout')
}finally{
  clearTimeout(timer)
  for(const c of local)c.kill()
  api.closeAllConnections()
  api.close()
  await rm(root,{recursive:true,force:true,maxRetries:8})
}
