import {createServer} from 'node:http'
import {once} from 'node:events'
import {join,resolve} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {BrowserSessions} from '../../src/tools/browser-sessions.mjs'
import {browserEntry} from '../../src/agents/clients/adapters.mjs'
import {runPanelTool} from '../../src/tools/mcp.mjs'
import assert from 'node:assert/strict'
import {AscendCore} from '../../src/models/engine.mjs'
import {openUnified,member} from '../../src/agents/unified.mjs'

const runtime=resolve('runtime')
const dir=await mkdtemp(join(tmpdir(),'studio-visual-'))
const browsers=new BrowserSessions(runtime)
const row=browserEntry(runtime,dir,'chrome')
const page=createServer((req,res)=>{
 if(req.url==='/solid')return res.writeHead(200,{'content-type':'text/html'}).end('<title>Plain</title><body style="background:#333"></body>')
 const red=req.url==='/b'
 res.writeHead(200,{'content-type':'text/html;charset=utf-8','cache-control':'no-store'}).end(
    '<title>Board</title><body style="margin:0"><canvas width=640 height=320></canvas><script>'+
    'const c=document.querySelector("canvas").getContext("2d");'+
    'c.fillStyle="white";c.fillRect(0,0,640,320);c.fillStyle="'+(red?'#ff0000':'#0041ff')+'";c.fillRect(40,22,560,74);'+
    'c.fillStyle="#111";c.font="bold 145px Arial";c.textAlign="center";c.fillText("'+(red?'8306':'5724')+'",320,255)</script>')
})
page.listen(0,'127.0.0.1')
await once(page,'listening')
const host='http://127.0.0.1:'+page.address().port
async function prime(id,path){
 const lease=await browsers.use(id,row,dir)
 try{
  const {client,options}=lease
  const act=(name,args)=>runPanelTool(client,options,name,args)
  await act('browser_resize',{width:640,height:320})
  const nav=await act('browser_navigate',{url:host+path})
  if(nav.isError)throw Error('Cannot open local page')
  const info=await act('browser_snapshot',{})
  assert.equal(info.isError||false,false)
  if(JSON.stringify(info).match(/5724|8306|blue|red bar/i))throw Error('Leaked expected answer')
  return info
 }finally{await lease.release()}
}
const [file,vision]=process.argv.slice(2)
const cfg={state:dir,model:resolve(file),vision:resolve(vision),backend:process.env.ASCEND_BACKEND||'cuda',
  dev:process.env.ASCEND_DEVICE||'CUDA0'}
const engine=new AscendCore(process.env.ASCEND_GRAPH_RUNTIME||runtime,cfg.state,()=>{})
try{
 await prime('a','/a')
 await prime('b','/b')
 const active=await engine.start({path:cfg.model,projectorPath:cfg.vision,device:cfg.dev},cfg.backend,8192)
 const answers=[]
 for(const id of ['deny','a','b','a','solid','dom']){
   if(id==='solid'||id==='dom')await prime(id,id==='solid'?'/solid':'/a')
   const question='Read the current page screenshot. Reply with the four digits followed by the color of the top bar in English. Nothing else.'
   let approvals=0
   const events=[]
   const model=member({id:'local',active,sessionId:id})
   if(id==='dom')model.vision=false
   let leased=0
   const runner=openUnified({runtime,pool:[model],question,servers:[row],budget:4,workspace:dir,
    browserSession:(server,root)=>{leased++;return browsers.use(id,server,root)},policy:'auto',access:'default',
    autoMemory:true,memories:[],notify:e=>events.push(e),ask:async r=>{approvals++;return id!=='deny'}})
   try{
    if(id==='deny'){
      await assert.rejects(runner.run(question),/拒绝/)
      assert.equal(leased,0)
      assert.equal(approvals,1)
      assert.ok(!events.some(e=>e.type==='agent:usage'))
      continue
    }
    const result=await runner.run(question)
    const answer=events.filter(e=>e.type==='agent:delta').map(e=>e.delta).join('')
    const tool=events.find(e=>e.type==='agent:tool'&&e.status==='completed')
    console.log(id,result.status,answer,tool?.message,events.find(e=>e.type==='agent:usage'))
    assert.equal(leased,1)
    assert.ok(events.some(e=>e.flow?.privateContext))
    assert.doesNotMatch(JSON.stringify(events),/base64|[.]png/)
    if(id==='solid'||id==='dom'){
      assert.equal(result.status,'partial')
      assert.equal(tool.name,id==='solid'?'browser_take_screenshot':'browser_snapshot')
      assert.match(answer,id==='solid'?/solid color/:/Text-only/)
      assert.equal(events.filter(e=>e.type==='agent:usage').length,id==='solid'?1:0)
      continue
    }
    assert.match(tool.message,/640 × 320 · [1-9][0-9]* tokens/)
    answers.push(answer.toLowerCase().replace(/[^a-z0-9]/g,''))
    assert.equal(result.status,'completed')
    assert.equal(approvals,1)
    assert.equal(tool?.name,'browser_take_screenshot')
   }finally{await runner.close()}
 }
 assert.deepEqual(answers,['5724blue','8306red','5724blue'])
 console.log('PASS isolated local MCP pixel QA')
}finally{
 page.close()
 await browsers.close()
 await engine.close()
 await rm(dir,{recursive:true,force:true,maxRetries:4})
}
