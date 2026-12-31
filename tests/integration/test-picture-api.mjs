import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {png} from '../fixtures/vision-card.mjs'
import {mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {photoTarget,externalPhotoIssue} from '../../src/core/photo-target.mjs'
import {pickPicture,pictureChunk,takePicture} from '../../src/desktop/picture.mjs'
import {analyzePhoto} from '../../src/models/photo-api.mjs'
import {remotePhotoRun,resolvePhoto,photoOptions} from '../../src/desktop/remote-picture.mjs'
const image=png()
const encoded=image.toString('base64')
let calls=0,mode,received
const server=createServer(async(req,res)=>{
  calls++
  let raw=''
  for await(const c of req)raw+=c
  received={path:req.url,headers:req.headers,body:JSON.parse(raw),raw}
  if(mode==='redirect'){res.writeHead(302,{location:'/other'}).end();return}
  res.setHeader('content-type','application/json')
  if(mode==='fail'){res.statusCode=400;res.end(JSON.stringify({error:{message:'echo '+encoded.slice(0,70)}}));return}
  res.end(JSON.stringify({
    chat:{choices:[{message:{content:'pass'}}]},
    responses:{output:[{type:'message',content:[{type:'output_text',text:'pass'}]}]},
    anthropic:{content:[{type:'text',text:'pass'}]},
    gemini:{candidates:[{content:{parts:[{text:'pass'}]}}]},
    ollama:{message:{content:'pass'}},
  }[mode]))
}).listen(0,'127.0.0.1')
await once(server,'listening')
try{
  const base='http://127.0.0.1:'+server.address().port
  const session={id:'s',provider:'my-test'}
  const rows=[{id:'my-test',base,protocol:'chat',model:'vision-trial',auth:'none'}]
  const signal=new AbortController().signal
  for(const [protocol,path] of Object.entries({
    chat:'/chat/completions',responses:'/responses',anthropic:'/messages',gemini:'/models/vision-trial:generateContent',ollama:'/api/chat',
  })){
    mode=protocol
    assert.equal(await analyzePhoto({...rows[0],protocol},'fixture-key',image,'Question 6000','System',signal),'pass')
    assert.equal(received.path,path)
    assert.ok(received.raw.includes(encoded)&&received.raw.includes('Question 6000'))
    assert.ok(!received.raw.includes('fixture-key')&&!received.body.tools)
    assert.ok(JSON.stringify(received.headers).includes('fixture-key'))
    console.log('PASS',protocol,path)
  }
  for(mode of ['redirect','fail']){
    const count=calls
    await assert.rejects(analyzePhoto(rows[0],'fixture-key',image,'Question','System',signal),
      e=>!e.message.includes('fixture-key')&&!e.message.includes(encoded.slice(0,28)))
    assert.equal(calls,count+1)
  }
  const runtime=process.cwd()
  const {key}=photoOptions(session,rows,runtime)[0]
  const resolve=()=>resolvePhoto(session,rows,runtime,key,'请分析图片')
  const denied=remotePhotoRun({image,question:'Question',resolve,notify:()=>{},runtime,ask:async()=>false})
  const before=calls
  assert.equal((await denied.run()).status,'interrupted')
  assert.equal(calls,before)
  assert.deepEqual(photoOptions({...session,offline:true},rows,runtime),[])
  assert.deepEqual(photoOptions({...session,location:'local'},rows,runtime),[])
  assert.throws(()=>resolvePhoto(session,rows,runtime,key,'请仅在本机处理，不要上传'))
  assert.throws(()=>resolvePhoto({...session,offline:true},rows,runtime,key,'Describe'))
  for(const prompt of ["Don't share this image.",'Do not send this photo.','不要发送图片','禁止上传图片','只用本地模型',
    '请识别这张图，不要把这张照片上传到云端。','请勿上传图片，只做文字识别。','请描述图片，请不要将照片发送到云端。',
    '不要将这张截图发给第三方','禁止把我的图片传到服务器','别把它传到云端','请勿联网识别',
    'Describe the picture without uploading it.', 'No uploads please.', 'Don’t send it to a server.',
    'Never share the image.', 'Please do not transmit this screenshot.']) {
    assert.match(externalPhotoIssue(session,prompt),/本轮禁止外发/)
    assert.throws(()=>resolvePhoto(session,rows,runtime,key,prompt),/本轮禁止外发/)
  }
  for(const prompt of ['请上传图片分析，不要修改原图。','请识别图中文字，不要翻译。','Describe it without translating.',
    'Send the uploaded image for analysis.', 'Do not include the upload date.']) {
    assert.equal(externalPhotoIssue(session,prompt),undefined)
    assert.equal(resolvePhoto(session,rows,runtime,key,prompt).key,key)
  }
  assert.match(externalPhotoIssue(session,'Read both.',true),/分开发送/)
  assert.equal(externalPhotoIssue(session,'Describe this image.'),undefined)
  const count=calls
  const job=remotePhotoRun({image,question:'Question',resolve,notify:()=>{},runtime,ask:async()=>{
    rows[0].model='changed'
    return true
  }})
  await assert.rejects(job.run(),/连接已更改/)
  assert.equal(calls,count)
  console.log('PASS redirect refusal, no error echo, offline and changed-destination checks')
}finally{server.closeAllConnections();server.close()}

const directory=await mkdtemp(join(tmpdir(),'picture-route-'))
try{
  const session={id:'chat-1',provider:'account-cloud'}
  const native={pid:15,tuning:{vision:true}}
  assert.equal(photoTarget(session,native,'CPU',true),native)
  const target=photoTarget(session,null,null,true)
  assert.ok(target.requiresExternal)
  const path=join(directory,'large.png')
  const bytes=Buffer.concat([image,Buffer.alloc(6*1024*1024)])
  await writeFile(path,bytes)
  const draft=await pickPicture(target,[path],session.id)
  assert.equal(draft.type,'image/png')
  assert.ok(!draft.url&&!draft.path)
  await assert.rejects(pictureChunk('other',target,draft.token))
  let received=0
  for(;;){
    const packet=await pictureChunk(session.id,target,draft.token)
    assert.ok(packet.bytes.length<=1024*1024)
    received+=packet.bytes.length
    if(packet.done)break
  }
  assert.equal(received,bytes.length)
  await assert.rejects(pictureChunk(session.id,target,draft.token))
  const ready={pid:draft.pid,url:'data:image/png;base64,'+encoded}
  assert.deepEqual(takePicture(target,ready),image)
  assert.throws(()=>takePicture(target,ready,true))
  assert.throws(()=>takePicture(photoTarget({...session,id:'next'},null,'CPU'),ready))
  console.log('PASS native priority, remote-only selection, bounded file reads and draft isolation')
}finally{await rm(directory,{recursive:true,force:true,maxRetries:3})}
