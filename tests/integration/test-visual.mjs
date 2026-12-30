import {deflateSync,crc32} from 'node:zlib'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {openUnified,member} from '../../src/agents/unified.mjs'
import {historyFor} from '../../src/agents/transfer.mjs'
import {currentPageImage} from '../../src/core/image-intent.mjs'
import {takePicture,pickPicture} from '../../src/desktop/picture.mjs'

for(const q of ['Read the current page screenshot. Give me four digits.',
  'Please take a screenshot of this tab','Look at this web page screenshot',
  '请帮我看一下当前页面截图，四位数字是什么？','当前浏览器的图片里有什么？','看下这个页面的图表','识别当前网页截图','请识别当前浏览器截图，分别是什么颜色？'])
  assert.ok(currentPageImage(q),q)
for(const q of ['How do I screenshot this page?','翻译“当前浏览器截图”','当前页面的截图怎么写脚本',
  '当前页面截图，不用截图，给个示例','请不要识别当前页面截图','当前页面截图，先别识别','看看当前网页颜色，点击提交',
  'Read the current page screenshot and delete files','Read the current page screenshot in this example.',
  'Read the current page screenshot, don’t take one','Read the current page screenshot without accessing tools.',
  'Read the current page screenshot in read-only mode','Inspect this page image https://example.invalid/',
  'read this tab screenshot\nsend it to someone','\x60Read this page screenshot\x60','天气预报用英语怎么说？'])
  assert.equal(currentPageImage(q),false,q)

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
const chunk=(kind,data=Buffer.alloc(0))=>{
  const bytes=Buffer.concat([Buffer.from(kind),data])
  return Buffer.concat([u32(data.length),bytes,u32(crc32(bytes))])
}
const png=(width=64,height=32,extra=[])=>Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])])),
  ...extra,chunk('IDAT',deflateSync(Buffer.alloc((64*3+1)*32))),chunk('IEND')])
const bytes=png()

const root=await mkdtemp(join(tmpdir(),'ascend-pixel-'))
const file=join(root,'confidential.png')
const samples=[]
const service=createServer(async(req,res)=>{
  const chunks=[]
  for await(const chunk of req)chunks.push(chunk)
  const body=JSON.parse(Buffer.concat(chunks))
  samples.push([req.url,req.headers.authorization,body])
  const message={role:'assistant',content:'example answer'}
  const image=Array.isArray(body.messages[1].content)
  const timings={prompt_n:80,predicted_n:8,image_n:image?32:0,image_width:64,image_height:32}
  if(mode==='size')timings.image_width=1024
  if(mode==='uniform')timings.image_uniform=true
  if(mode==='cache')timings.cache_n=1
  if(mode==='tools')message.tool_calls=[{name:'list_files'}]
  if(mode==='redirect')return res.writeHead(307,{location:'/sneak'}).end('{}')
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
    choices:[{finish_reason:mode==='limit'?'length':'stop',message}],
    usage:{prompt_tokens:80,completion_tokens:8},timings}))
})
service.listen(0,'127.0.0.1')
await once(service,'listening')
const endpoint='http://127.0.0.1:'+service.address().port
const active={tuning:{vision:true},model:'sample',context:8192,pid:456,endpoint}
const model=member({id:'local',active,sessionId:'chat'})
const row={name:'browser',enabled:true,transport:'stdio',args:['--isolated']}
const question='Read this page screenshot.'
let enc,image,mode
try{
  await writeFile(file,bytes)
  const input=await pickPicture(active,[file])
  enc=input.url.split(',')[1]
  image=takePicture(active,input)
  assert.deepEqual(image,bytes)
  assert.deepEqual(Object.keys(input),['pid','url'])
  await assert.rejects(pickPicture(active,[file,file]))
  await assert.rejects(pickPicture({...active,tuning:{}},[file]))
  for(const [a,p,q]of [[{...active,pid:457},input],[active,input,'queued'],[null,input],
    [active,{...input,url:'https://example.invalid/image.png'}],[active,{...input,url:input.url+'a'}],
    [active,{...input,url:input.url.replace('png','jpeg')}]]){
    assert.throws(()=>takePicture(a,p,q))
  }
  const handler=async(options={},match)=>{
    const events=[],calls=[]
    const previous=samples.length
    const built={...model,...options.model}
    const client={
      listTools:async()=>({tools:[
        {name:'browser_take_screenshot',inputSchema:{type:'object',properties:{
          type:{enum:['png']},scale:{enum:['css']}},required:['scale'],additionalProperties:false}},
        {name:'browser_snapshot',inputSchema:{type:'object',properties:{}}}]}),
      callTool:async({name,arguments:args})=>{
        calls.push(name)
        if(name==='browser_snapshot')return {content:[{type:'text',text:mode==='path'?
          '### Snapshot r2\n[File](private.yml)':
          '### Page\nprivate url\n### Snapshot r9\n\x60\x60\x60yaml\n- heading "Information Desk"\n\x60\x60\x60'}]}
        assert.deepEqual(args,{type:'png',scale:'css'})
        if(mode==='error'||(mode==='retry'&&calls.length===3))return {isError:true,content:[
          {type:'text',text:mode==='retry'?'Protocol error (Page.captureScreenshot): Unable to capture screenshot':'Declined'}]}
        const picture={type:'image',data:mode==='invalid'?enc+' ':enc,mimeType:'image/png'}
        return {content:[{type:'text',text:'private-path.png'},picture,...(mode==='duplicate'?[picture]:[])]}
      },
    }
    const browserSession=async()=>{
      calls.push('lease')
      return {client,release:async()=>{calls.push('release')}}
    }
    const ask=async()=>{calls.push('ask');return mode!=='deny'}
    const poison='secret-from-another-turn'
    const runner=openUnified({runtime:root,pool:[built,{id:'cloud',model:'cloud',local:false,connect:()=>{throw Error('unexpected')}}],
      question,servers:[row],budget:1,workspace:root,browserSession,policy:'auto',access:'default',ask,
      autoMemory:true,memories:[{text:poison}],instructions:poison,seed:poison,
      history:[{role:'user',text:poison},{role:'assistant',text:poison}],notify:e=>events.push(e),...options})
    let status
    try{
      if(mode==='cancel')await runner.cancel()
      if(match)await assert.rejects(runner.run(question),match)
      else status=(await runner.run(question)).status
      assert.ok(events.some(e=>e.flow?.privateContext))
      const text=JSON.stringify(events)
      assert.ok(!text.includes(enc)&&!text.includes('private-path')&&!text.includes(poison))
      assert.ok(!events.some(e=>e.type==='agent:change'))
      const delta=events.filter(e=>e.type==='agent:delta').map(e=>e.delta).join('')
      if(match)assert.equal(delta,'')
      if(samples.length>previous){
        assert.equal(samples.length,previous+1)
        const [url,auth,body]=samples.at(-1)
        assert.equal(url,'/v1/chat/completions')
        assert.equal(auth,undefined)
        assert.deepEqual(Object.keys(body).sort(),['max_tokens','messages','model','stream','temperature'])
        assert.equal(body.messages.length,2)
        assert.doesNotMatch(JSON.stringify(body),/private-path|private url|secret-from-another-turn/)
        if(built.vision)assert.equal(body.messages[1].content[0].image_url.url,input.url)
        else assert.match(body.messages[1].content,/Information Desk/)
      }
      return {status,delta,calls,spent:samples.length-previous}
    }finally{await runner.close()}
  }
  assert.deepEqual((await handler({image,offline:true,policy:'chat',access:'read'})).calls,[])
  assert.deepEqual((await handler()).calls,['ask','lease','browser_take_screenshot','release'])
  assert.deepEqual((await handler({access:'full'})).calls,['lease','browser_take_screenshot','release'])
  assert.match((await handler({model:{vision:false}})).delta,/Text-only[\s\S]*example answer/)
  mode='path'
  assert.equal((await handler({model:{vision:false}})).spent,0)
  mode='uniform'
  const flat=await handler()
  assert.equal(flat.status,'partial')
  assert.doesNotMatch(flat.delta,/example answer/)
  mode='limit'
  assert.equal((await handler()).status,'partial')
  for(const x of ['tools','size','cache','redirect','invalid','duplicate','error']){
    mode=x
    const result=await handler({},/./)
    assert.equal(result.calls.at(-1),'release')
    assert.equal(result.spent,['invalid','duplicate','error'].includes(x)?0:1)
  }
  mode='retry'
  assert.deepEqual((await handler()).calls,['ask','lease','browser_take_screenshot','browser_take_screenshot','release'])
  mode='deny'
  assert.deepEqual((await handler({},/拒绝/)).calls,['ask'])
  mode='cancel'
  assert.deepEqual((await handler({},/abort/i)).calls,[])
  mode='none'
  for(const opts of [{offline:true},{access:'read'},{policy:'chat'},{servers:[]},
    {image,model:{vision:false}},{image,model:{tokenizer:'http://localhost:1234'}},
    {image,model:{account:true}},{image,model:{local:false,builtin:false}}]){
    const rejected=await handler(opts,/./)
    assert.deepEqual(rejected.calls,[])
    assert.equal(rejected.spent,0)
  }
  assert.ok(historyFor([{role:'user'},{role:'assistant',localOnly:true}],true).every(x=>x.localOnly))
  console.log('PASS private, isolated visual turn, prompt limits, capture approval and strict fallback')
}finally{
  service.closeAllConnections()
  service.close()
  await rm(root,{recursive:true,force:true})
}
