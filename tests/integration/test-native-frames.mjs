import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {apiRelay,normalize} from '../../src/models/connections.mjs'
import {openStudio} from '../../src/agents/studio-agent.mjs'

const workspace=await mkdtemp(join(tmpdir(),'studio-handoff-'))
const runtime=resolve('runtime')
let mode,requests,protocol
const message=(res,next)=>{
  const response={id:'msg_1',type:'message',role:'assistant',model:'test',
    usage:{input_tokens:32,output_tokens:8},stop_reason:'end_turn',content:[{type:'text',text:'OK'}]}
  const tools=['first.txt','second.txt'].map((path,i)=>({
    type:'tool_use',id:'toolu_'+i,name:'read_file',input:{path},
  }))
  if(next||mode==='json'){
    if(!next){response.stop_reason='tool_use';response.content=tools}
    return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(response))
  }
  res.writeHead(200,{'content-type':'text/event-stream'})
  const send=(type,data={})=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,...data})+'\n\n')
  send('message_start',{message:{...response,content:[],stop_reason:null}})
  const text=mode==='valid'?'Checking':''
  send('content_block_start',{index:0,content_block:{type:'text',text}})
  send('content_block_delta',{index:0,delta:{type:'text_delta',text:mode==='valid'?'...':'Partial'}})
  send('content_block_stop',{index:0})
  for(const [n,t] of tools.entries()){
    const index=n+1
    if(n&&mode==='duplicate')t.id=tools[0].id
    send('content_block_start',{index,content_block:{...t,input:{}}})
    let arg=JSON.stringify(t.input)
    if(n){
      if(mode==='bad')arg=arg.slice(0,-1)
      if(mode==='duplicate-key')arg='{"path":"abc","p\\u0061th":"second.txt"}'
      if(mode==='range')arg='{"path":"second.txt","end":-1}'
    }
    for(const partial_json of ['',arg.slice(0,7),arg.slice(7)])
      send('content_block_delta',{index,delta:{type:'input_json_delta',partial_json}})
    send('content_block_stop',{index})
  }
  send('message_delta',{delta:{stop_reason:mode==='length'?'max_tokens':'tool_use'},usage:{output_tokens:9}})
  if(mode!=='closed')send('message_stop')
  res.end()
}
const gemini=(res,next)=>{
  const data=(parts,finishReason)=>({candidates:[{index:0,content:{role:'model',parts},finishReason}]})
  const parts=['first.txt','second.txt'].map((path,i)=>({functionCall:{id:'id'+i,name:'read_file',args:{path}}}))
  if(next||mode==='json'){
    res.writeHead(200,{'content-type':'application/json'})
    return res.end(JSON.stringify(data(next?[{text:'OK'}]:parts,'STOP')))
  }
  res.writeHead(200,{'content-type':'text/event-stream'})
  const send=raw=>res.write('data: '+raw+'\n\n')
  send(JSON.stringify(data([{text:mode==='valid'?'Checking...':'Partial'}])))
  send(JSON.stringify(data([parts[0]])))
  if(mode==='duplicate')parts[1].functionCall.id='id0'
  if(mode==='bad')parts[1].functionCall.willContinue=true
  if(mode==='range')parts[1].functionCall.args.end=-1
  const reason=mode==='closed'?undefined:mode==='length'?'MAX_TOKENS':'STOP'
  let raw=JSON.stringify(data([parts[1]],reason))
  if(mode==='duplicate-key')raw=raw.replace('"path":','"path":"abc","p\\u0061th":')
  send(raw)
  res.end()
}
const server=createServer(async(req,res)=>{
  let raw=''
  for await(const bytes of req)raw+=bytes
  requests.push(JSON.parse(raw))
  const answer=protocol==='anthropic'?message:gemini
  answer(res,requests.length>1)
}).listen(0,'127.0.0.1')
await once(server,'listening')
try{
  await writeFile(join(workspace,'first.txt'),'guarded-alpha')
  await writeFile(join(workspace,'second.txt'),'guarded-beta')
  for(protocol of ['anthropic','gemini']){
    const row=normalize({protocol,auth:'none',base:'http://127.0.0.1:'+server.address().port+'/v1',model:'test'})
    const events=[]
    const relay=await apiRelay(row,'',e=>events.push(e))
    try{
      for(mode of ['bad','duplicate','duplicate-key','range','closed','length','valid','json']){
        events.length=0
        requests=[]
        const client=await openStudio({runtime,directory:workspace,workspace,endpoint:relay.url,
          modelId:'test',context:8192,max:1024,protocol,mode:'build',servers:[],budget:4,
          ask:async()=>false,notify:e=>events.push(e)})
        try{
          const run=client.run('Read first.txt and second.txt and compare them.')
          if(mode==='valid'||mode==='json'){
            assert.equal((await run).status,'completed')
            assert.equal(requests.length,2)
            assert.equal(events.filter(e=>e.type==='agent:tool'&&e.status==='completed').length,2)
            assert.match(JSON.stringify(requests[1]),/guarded-alpha/)
            assert.match(JSON.stringify(requests[1]),/guarded-beta/)
            assert.equal(events.filter(e=>e.type==='agent:delta').map(e=>e.delta).join('').replace(/\s/g,''),mode==='valid'?'Checking...OK':'OK')
          }else{
            await assert.rejects(run)
            assert.equal(requests.length,1)
            assert.ok(!events.some(e=>['agent:tool','agent:change','agent:resume'].includes(e.type)))
            assert.ok(!JSON.stringify(events).includes('guarded-'))
          }
          console.log('PASS',protocol,mode,requests.length)
        }finally{await client.close()}
      }
    }finally{await relay.close()}
  }
}finally{
  server.closeAllConnections()
  server.close()
  await rm(workspace,{recursive:true,force:true,maxRetries:5})
}
