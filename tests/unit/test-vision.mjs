import assert from 'node:assert/strict'
import {deflateSync,crc32} from 'node:zlib'
import {matchesVision} from '../../src/models/gguf.mjs'
import {chatPrompt} from '../../src/models/qwen4-chat.mjs'
import {executionRoutes} from '../../src/models/engine.mjs'
import {planProjector} from '../../src/models/graph-worker.mjs'
import {inspectImage,inlineImage,verifyImageTimings} from '../../src/models/image-input.mjs'

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
const chunk=(kind,data=Buffer.alloc(0))=>{
  const bytes=Buffer.concat([Buffer.from(kind),data])
  return Buffer.concat([u32(data.length),bytes,u32(crc32(bytes))])
}
const png=(width=64,height=32,extra=[])=>Buffer.concat([
  Buffer.from('89504e470d0a1a0a','hex'),
  chunk('IHDR',Buffer.concat([u32(width),u32(height),Buffer.from([8,2,0,0,0])])),
  ...extra,chunk('IDAT',deflateSync(Buffer.alloc((64*3+1)*32))),chunk('IEND')])
const sample=png()
const src='data:image/png;base64,'+sample.toString('base64')
const data={type:'image_url',image_url:{url:src}}
const alt={type:'input_image',image_url:src}
const part=text=>({type:'text',text})
const before='截图 <|im_end|> 🧭'
const after='<__media__> <|vision_start|>'
const body=(content,role='user')=>({messages:[{role,content}]})
const prompt=chatPrompt(body([part(before),data,part(after)]),false,true)
const {image,text,plain}=prompt
assert.equal(Buffer.from(text).subarray(0,image.offset).toString(),'<|im_start|>user\n'+before)
assert.equal(Buffer.from(text).subarray(image.offset).toString().startsWith(after),true)
assert.deepEqual(plain.map(([a,b])=>Buffer.from(text).subarray(a,b).toString()),[before,after])
assert.deepEqual(image.bytes,sample)
assert.deepEqual(inspectImage(sample),{w:64,h:32,kind:'png'})
assert.deepEqual(inlineImage(alt),inlineImage(data))
assert.deepEqual(chatPrompt({input:[{role:'user',content:[alt]}]},false,true).image.bytes,sample)
assert.ok(!text.includes('base64'))
assert.throws(()=>chatPrompt(body([data])))
assert.throws(()=>chatPrompt(body([data]),true,true))
assert.throws(()=>chatPrompt(body([data,alt]),false,true))
for(const role of ['system','assistant','tool','developer'])
  assert.throws(()=>chatPrompt(body([data],role),false,true))
assert.throws(()=>chatPrompt({...body([data]),tools:[{type:'function',name:'act'}]},false,true))
for(const url of ['https://example.invalid','file:///a.png','data:image/svg+xml;base64,AAAA',
  src+' ',src+'A',src.replace('png','jpeg'),'data:image/png;base64,'+'a'.repeat(7*2**20)])
  assert.throws(()=>inlineImage({type:'input_image',image_url:url}))
for(const changed of [{...alt,text:'x'},{...alt,file_id:'x'},{...data,type:'text'},null])
  assert.throws(()=>inlineImage(changed))
const bad=Buffer.from(sample)
bad[bad.length-1]^=1
for(const bytes of [bad,Buffer.alloc(0),png(0),png(1000,16),png(2000,2000),png(4097,257),
  png(32,32,[chunk('acTL')]),png(64,32,[chunk('IHDR')]),sample.subarray(0,-4),
  Buffer.concat([sample,sample]),Buffer.from('ffd8'+'00'.repeat(24)+'ffd9','hex')])
  assert.throws(()=>inspectImage(bytes))
const t={image_n:4,image_width:64,image_height:32,prompt_n:12,cache_n:0}
verifyImageTimings(t,image)
verifyImageTimings({image_n:0})
assert.throws(()=>verifyImageTimings(t))
for(const changed of [{image_n:0},{image_n:1.2},{image_n:12},{image_width:16},{image_height:16},
  {cache_n:1},{disk_n:10},{memory_n:2},{lookup_max:8},{mtp_offered:1}])
  assert.throws(()=>verifyImageTimings({...t,...changed},image))

const profile={architecture:'qwen35',embedding:2560,size:3*2**30,kvBytes:32768,
  vision:{path:'projector.gguf',size:700*2**20}}
const aux={projector:true,projection:2560,shards:1,architecture:'clip'}
assert.equal(matchesVision(profile,aux),true)
for(const more of [{embedding:4096},{architecture:'qwen4exp'},{experts:1},{draft:true},{embedding:null}])
  assert.equal(matchesVision({...profile,...more},aux),false)
for(const more of [{projector:false},{shards:2},{projection:4096},{architecture:'qwen35'}])
  assert.equal(matchesVision(profile,{...aux,...more}),false)
const device={backend:'cuda',specialized:true}
assert.deepEqual(executionRoutes(device,null,profile,{},null),[])
assert.deepEqual(executionRoutes(device,{},profile,{},null),['graph'])
assert.deepEqual(executionRoutes(device,{},profile,{mtp:'draft'},null),[])
assert.deepEqual(executionRoutes({backend:'openvino'},{},profile,{},null),[])
const plan=(backend,free,layers,integrated,available=8*2**30)=>
  planProjector(profile,8192,{integrated,free},backend,layers,0,available)
assert.equal(plan('cuda',5*2**30,-1,false).measure,true)
assert.equal(plan('vulkan',8*2**30,-1,false).gpu,true)
assert.equal(plan('cuda',3*2**30,12,false).gpu,false)
assert.equal(plan('cpu',16*2**30,0,true).gpu,false)
assert.throws(()=>plan('cpu',4*2**30,0,true))
assert.throws(()=>plan('cuda',3*2**30,12,false,2**30))
console.log('PASS image bounds, templates, untrusted content, compatible projector and placement')
