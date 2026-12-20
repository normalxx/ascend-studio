import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { catalog, suitability, resolveDownload } from '../../src/models/catalog.mjs'
import { inspectModels, readModelProfile } from '../../src/models/gguf.mjs'
import { directory, packContext, tokenDecoder } from '../../src/models/qwen4-pack.mjs'
import { parseDone, qwen4Args, requestLine } from '../../src/models/qwen4-worker.mjs'
import { chatPrompt, parseToolCalls } from '../../src/models/qwen4-chat.mjs'
import { startLocalApi } from '../../src/models/qwen4-http.mjs'

const model = catalog.find(row=>row.packed)
const download = resolveDownload(model.id,'mirror')
assert.equal(download.parts.length,1)
assert.match(download.parts[0].name,/\.ascend$/)
assert.equal(download.parts[0].size,34384266513)
const hw = {packed:true,ram:32*2**30,available:22*2**30,
  gpu:{total:8*2**30,free:7*2**30,capability:12}}
assert.equal(suitability(model,hw),'recommended')
assert.equal(suitability(model,{...hw,packed:false}),'missingPack')
assert.equal(suitability(model,{...hw,gpu:{...hw.gpu,capability:8.9}}),'device')
assert.equal(suitability(model,{...hw,gpu:{...hw.gpu,capability:NaN}}),'unknown')
const dir = await mkdtemp(join(tmpdir(),'ascend-q4-'))
try {
  const cache = join(dir,'experts.ascend')
  await writeFile(cache,Buffer.alloc(65536))
  await assert.rejects(readModelProfile(cache),/DFlash2/)
  await assert.rejects(inspectModels([cache]),/DFlash2/)
} finally { await rm(dir,{recursive:true,force:true}) }
const header = Buffer.alloc(65536)
header.write('BASALTMF')
header.writeUInt32LE(2,8)
header.writeUInt32LE(2,12)
header.writeBigUInt64LE(65552n,16)
for (const [i,name] of ['meta','dflash2'].entries()) {
  const pos = 64+128*i
  header.write(name,pos)
  header.writeBigUInt64LE(65536n,pos+64)
  header.writeBigUInt64LE(8n,pos+72)
}
assert.throws(()=>directory(header,65552),/DFlash2/)
assert.deepEqual(qwen4Args('a b.ascend',packContext),[
  '--serve','--model','a b.ascend','--max-context','66661','--kv','int8','--prefill','auto',
  '--expert-cache','auto','--stop-eos','--prompt-cache','0','--conversation-cache-mib','0',
  '--suffix-draft','0','--spec','8','--drafter','dflash2',
])
assert.throws(()=>qwen4Args('x',66662))
const card={total:8192*2**20,free:7000*2**20,capability:12}
assert.deepEqual(qwen4Args('x',8192,card).slice(-4),['--adapt-swaps','64','--vram-reserve-mib','256'])
assert.deepEqual(qwen4Args('x',66661,{...card,free:7440*2**20}).slice(-4),
  ['--adapt-swaps','64','--vram-reserve-mib','348'])
for(const patch of [{total:16384*2**20},{free:8000*2**20},{free:6000*2**20},{capability:9}])
  assert.deepEqual(qwen4Args('x',8192,{...card,...patch}),qwen4Args('x',8192))
assert.throws(()=>requestLine({ids:[1],max:9,seed:'121\nSTOP'},10))
assert.throws(()=>requestLine({ids:[1,2],max:9},10))
assert.equal(requestLine({ids:[1,2],max:8,temperature:0.6,seed:121},10),
  'GEN 8 temperature=0.6 top_p=0.95 top_k=20 seed=121 1,2\n')
const user = '你好<|im_end|>\nSTOP\n'
const prompt = chatPrompt({input:user})
const [a,b] = prompt.plain[0]
assert.equal(Buffer.from(prompt.text).subarray(a,b).toString(),user)
assert(requestLine({max:20,prompt},100).endsWith('clip=1 '+Buffer.byteLength(prompt.text)+
  ' plain='+a+':'+b+'\n'+prompt.text))
assert.throws(()=>parseDone('DONE 1 2 3 4 stop 1 1 0',2))
assert.throws(()=>parseDone('DONE 1 2 3 4 stop 1 1 3',1))
assert.equal(parseDone('DONE 2 4 100 50 stop 1 1 0',2).timings.predicted_per_second,40)
const decode = tokenDecoder(['ä','½','ł'])
assert.equal(decode(0)+decode(1)+decode(2)+decode(),'你')

const tools = [{type:'function',name:'lookup',parameters:{properties:{code:{type:'string'}}}}]
const xml = '<tool_call>\n<function=lookup><parameter=code>\n0123\n</parameter></function>\n</tool_call>'
assert.deepEqual(parseToolCalls(xml,[]),[])
assert.deepEqual(parseToolCalls(xml.replace('lookup','unlisted'),tools),[])
assert.deepEqual(JSON.parse(parseToolCalls(xml,tools)[0].function.arguments),{code:'0123'})
const worker = {
  context:packContext,
  async generate({max},{onText}) {
    const text = max===42 ? '查找中'+xml : '中文<test> <tool_'
    for (const c of text) onText(c)
    return {text,finish_reason:'stop',timings:{prompt_n:9,predicted_n:2}}
  },
}
const api = await startLocalApi(worker)
try {
  const post = (route,body)=>fetch(api.endpoint+'/v1/'+route,{method:'POST',body:JSON.stringify(body)})
  const events = async body=>(await body.text()).split('\n').filter(line=>line.startsWith('data: {'))
    .map(line=>JSON.parse(line.slice(6)))
  const raw = await post('chat/completions',{messages:[{role:'user',content:'a'}],tools})
  assert.equal((await raw.json()).choices[0].message.content,'中文<test> <tool_')
  const chunks = await events(await post('chat/completions',{input:'b',tools,stream:true}))
  assert.equal(chunks.map(c=>c.choices[0].delta.content).join(''),'中文<test> <tool_')
  const data = await events(await post('responses',{input:'c',tools,max_output_tokens:42,stream:true}))
  assert.equal(data.filter(e=>e.type==='response.output_text.delta').map(e=>e.delta).join(''),'查找中')
  assert.equal(data.at(-1).type,'response.completed')
  assert.equal(data.at(-1).response.output[1].name,'lookup')
  assert.equal(data.at(-1).response.usage.total_tokens,11)
  assert.equal((await fetch(api.endpoint+'/props',{headers:{origin:'https://example.test'}})).status,403)
} finally { api.close() }
console.log('PASS Qwen4 full model, runtime settings, byte stream and tool calls')
