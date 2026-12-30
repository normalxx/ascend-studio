import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {apiRelay,normalize} from '../../src/models/connections.mjs'
import {openStudio} from '../../src/agents/studio-agent.mjs'

const workspace=await mkdtemp(join(tmpdir(),'studio-responses-'))
const runtime=resolve('runtime')
const tool=(i,path)=>({id:'fc_'+i,type:'function_call',name:'read_file',
  arguments:JSON.stringify({path}),call_id:'call_'+i,status:'completed'})
const a=tool(0,'a.txt'),b=tool(1,'b.txt')
const msg=text=>({type:'message',role:'assistant',id:'msg_0',status:'completed',
  content:[{type:'output_text',text,annotations:[]}]})
let mode,requests,release
const fixtures=[]
const server=createServer(async (req,res)=>{
  try{
    let raw=''
    for await(const chunk of req)raw+=chunk
    const body=JSON.parse(raw)
    requests.push(body)
    assert.equal(req.url,'/v1/responses')
    assert.equal(body.stream,true)
    assert.ok(body.tools.some(t=>t.name==='read_file'))
    const next=requests.length>1
    const response={id:'resp_'+requests.length,object:'response',created_at:123,
      status:'completed',model:'test',output:[],usage:{input_tokens:23,output_tokens:4,total_tokens:27}}
    if(next){
      response.output=[msg('checked')]
    }else if(mode==='bad-json'){
      response.output=[a,{...b,arguments:'{"path":"b.txt"'}]
    }else response.output=[a,b]
    if(next&&mode!=='reverse'||mode.endsWith('json')){
      res.writeHead(200,{'content-type':'application/json'})
      return res.end(JSON.stringify(response))
    }
    res.writeHead(200,{'content-type':'text/event-stream'})
    const emit=(type,data)=>res.write('event: '+type+'\r\ndata: '+JSON.stringify({type,...data})+'\r\n\r\n')
    emit('response.created',{response:{...response,output:[],status:'in_progress'}})
    const open=(it,n)=>emit('response.output_item.added',{output_index:n,item:{...it,arguments:'',status:'in_progress'}})
    const close=(it,n)=>{
      emit('response.function_call_arguments.delta',{output_index:n,item_id:it.id,delta:it.arguments})
      emit('response.function_call_arguments.done',{output_index:n,item_id:it.id,arguments:it.arguments})
      emit('response.output_item.done',{output_index:n,item:it})
    }
    if(next){
      const item=response.output[0]
      emit('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',content:[]}})
      emit('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:'chec'})
      emit('response.output_item.done',{output_index:0,item})
      emit('response.completed',{response})
      return res.end()
    }
    open(a,0)
    open(b,1)
    if(mode==='reverse'){
      close(b,1)
      close(a,0)
    }else{
      close(a,0)
      if(mode==='stop'){
        res.write(': keep alive\n\n')
        release()
        return
      }
      if(mode==='disconnect')return res.end()
      if(mode==='truncated'){
        response.status='incomplete'
        response.incomplete_details={reason:'max_output_tokens'}
        response.output=[a,{...b,arguments:'{"path":',status:'incomplete'}]
      }else{
        if(mode==='duplicate')response.output[1]={...b,arguments:'{"path":"b","p\\u0061th":"b.txt"}'}
        close(response.output[1],1)
        if(mode==='replaced')response.output[1]={...b,arguments:a.arguments}
      }
    }
    emit('response.'+response.status,{response})
    res.end()
  }catch(e){
    fixtures.push(e)
    res.writeHead(500).end()
  }
}).listen(0,'127.0.0.1')
await once(server,'listening')
const row=normalize({auth:'none',base:'http://127.0.0.1:'+server.address().port,
  model:'test',protocol:'responses'})
const events=[]
const relay=await apiRelay(row,'',e=>events.push(e))
try{
  await writeFile(join(workspace,'a.txt'),'alpha-fixture-private')
  await writeFile(join(workspace,'b.txt'),'beta-fixture-private')
  for(mode of ['disconnect','bad-json','truncated','duplicate','replaced','stop','reverse','success-json']){
    requests=[]
    events.length=0
    const client=await openStudio({runtime,directory:workspace,workspace,
      endpoint:relay.url,modelId:'test',context:8192,max:1024,protocol:'responses',
      mode:'build',servers:[],budget:4,ask:async()=>false,notify:e=>events.push(e)})
    const ready=new Promise(r=>{release=r})
    try{
      const run=client.run('Read a.txt and b.txt and compare them.')
      if(['reverse','success-json'].includes(mode)){
        assert.equal((await run).status,'completed')
        assert.equal(requests.length,2)
        const answers=requests[1].input.filter(f=>f.type==='function_call_output')
        assert.equal(answers.length,2)
        assert.match(JSON.stringify(answers.find(f=>f.call_id===a.call_id)),/alpha-fixture-private/)
        assert.match(JSON.stringify(answers.find(f=>f.call_id===b.call_id)),/beta-fixture-private/)
        assert.equal(events.filter(e=>e.type==='agent:tool'&&e.status==='completed').length,2)
        assert.equal(events.filter(e=>e.type==='agent:delta').map(e=>e.delta).join('').trim(),'checked')
      }else{
        const check=assert.rejects(run)
        if(mode==='stop'){await ready;await client.cancel()}
        await check
        assert.equal(requests.length,1)
        assert.ok(!events.some(e=>['agent:tool','agent:change','agent:resume'].includes(e.type)))
        assert.ok(!JSON.stringify(events).includes('fixture-private'))
      }
      assert.deepEqual(fixtures,[])
      console.log('PASS Responses SDK',mode,requests.length)
    }finally{await client.close()}
  }
  assert.equal(await readFile(join(workspace,'a.txt'),'utf8'),'alpha-fixture-private')
}finally{
  await relay.close()
  server.closeAllConnections()
  server.close()
  await rm(workspace,{recursive:true,force:true,maxRetries:5})
}
