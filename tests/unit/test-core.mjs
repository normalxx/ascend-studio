import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, appendFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { ownedProcess } from '../../src/core/process.mjs'
import { platformFor } from '../../src/platform/index.mjs'
import { inspectMtp, prepareMtp } from '../../src/models/mtp.mjs'
import { modelLimits, outputBudget } from '../../src/models/model-settings.mjs'
import { AscendCore, verifyCore } from '../../src/models/engine.mjs'
import { inspectModels, readModelProfile, reconcileModels } from '../../src/models/gguf.mjs'

const dir = await mkdtemp(join(tmpdir(), 'ascend-core-'))
const part = n => join(dir, 'model-0000' + n + '-of-00002.gguf')
const le = (n, size=4) => {const b = Buffer.alloc(size); b.writeUInt32LE(n); return b}
const str = s => Buffer.concat([le(Buffer.byteLength(s),8),Buffer.from(s)])
const pair = (key,v) => typeof v === 'string'
  ? [str(key),le(8),str(v)] : [str(key),le(4),le(v)]
const header = Buffer.concat([
  Buffer.from('GGUF'),le(3),le(0,8),le(6,8),
  ...pair('general.architecture','qwen4exp'),
  str('general.tags'),le(9),le(8),le(1,8),str('demo'),
  ...pair('qwen4exp.block_count',41),
  ...pair('qwen4exp.embedding_length',2048),
  ...pair('qwen4exp.expert_count',256),
  ...pair('tokenizer.ggml.pre','qwen4'),
])
try {
  await writeFile(part(1), header)
  await assert.rejects(readModelProfile(part(1)),/2\/2/)
  await writeFile(part(2), header)
  // Windows may expose TEMP via an 8.3 alias. The loader returns a canonical path.
  assert.equal((await readModelProfile(part(2))).path, await realpath(part(1)))
  const p = await readModelProfile(part(1))
  assert.equal(p.family,'qwen4')
  assert.equal(p.size,header.length*2)
  const draft = join(dir,'draft.gguf')
  const draftHeader = Buffer.concat([header,...pair('qwen4exp.nextn_predict_layers',1)])
  draftHeader.writeUInt32LE(32,8)
  draftHeader.writeUInt32LE(7,16)
  await writeFile(draft,draftHeader)
  assert.equal((await inspectMtp(draft)).draft,true)
  const windows = platformFor('win32','x64')
  const converter = windows.mtpConverter(dir)
  await mkdir(dirname(converter),{recursive:true})
  await writeFile(converter,'fixture')
  const lifecycle = new AscendCore(dir,dir,()=>{})
  lifecycle.resolveCoreHost = backend => windows.serverPath(dir,backend)
  lifecycle.cudaInfo = async()=>({capability:12})
  lifecycle.devices = async()=>[{backend:'cuda',names:['fixture']}]
  const ready = Promise.withResolvers()
  let child, runs = 0, mode = 'slow'
  const launch = (_,args)=>{
    runs++
    const job = ownedProcess(process.execPath,[join(import.meta.dirname,'fixtures','mtp-worker.mjs'),args[1],mode])
    child = job.child
    child.stdout.once('data',()=>ready.resolve())
    return job
  }
  lifecycle.prepareDraft = options=>prepareMtp({...options,launch,converter:windows.mtpConverter})
  const startup = lifecycle.start({path:part(1),mtp:draft},'cuda')
  const aborted = assert.rejects(startup,{name:'AbortError'})
  await Promise.race([ready.promise,startup])
  await lifecycle.close()
  assert(child.exitCode != null || child.signalCode != null)
  assert.deepEqual(await readdir(join(dir,'cache/qwen4-mtp')),[])
  await aborted
  mode = 'build'
  const prepare = ()=>prepareMtp({path:draft,runtime:dir,state:dir,signal:new AbortController().signal,launch,converter:windows.mtpConverter})
  const cache = await prepare()
  await writeFile(join(cache,'dense.txt'),'corrupted contents')
  assert.equal(await prepare(),cache)
  assert.equal(await readFile(join(cache,'dense.txt'),'utf8'),'draft')
  assert.equal(await prepare(),cache)
  assert.equal(runs,3)
  console.log('PASS MTP termination, cleanup, cache rebuild and reuse')
  await assert.rejects(inspectMtp(part(1)),/MTP/)
  assert.equal((await inspectModels([part(1),draft])).found.length,1)
  await assert.rejects(inspectModels([draft]),/MTP/)
  await assert.rejects(new AscendCore(dir,dir,()=>{}).start({path:draft}),/主模型/)
  for (const [i,tensors] of [[1,96],[2,384]]) {
    const shard = Buffer.from(draftHeader)
    shard.writeUInt32LE(tensors,8)
    await writeFile(part(i),shard)
  }
  assert.equal((await readModelProfile(part(2))).draft,false)
  await assert.rejects(inspectMtp(part(1)),/MTP/)
  const group = await inspectModels([part(2),part(1),part(2)])
  assert.equal(group.found.length,1)
  assert.equal(group.found[0].label,'model')
  assert.equal(group.found[0].shards,2)
  const old = {models:[1,2].map(id=>({id,path:part(id),label:'model-0000'+id+'-of-00002.gguf'})),
    selectedModel:2,defaultLocalId:2,sessions:[{localId:2,messages:[{resumeLocalId:2}]}]}
  await reconcileModels(old)
  assert.equal(old.models.length,1)
  assert.equal(old.models[0].label,'model')
  assert.equal(old.selectedModel,1)
  assert.equal(old.defaultLocalId,1)
  assert.equal(old.sessions[0].localId,1)
  assert.equal(old.sessions[0].messages[0].resumeLocalId,1)
  await appendFile(part(2),'different')
  assert.notEqual(p.identity,(await readModelProfile(part(1))).identity)
  const props = {engine:'ascend', model_alias:'ascend-local',
    execution_path:'ascend-native-qwen4',capabilities:{text_generation:true}}
  verifyCore(props,'cuda','qwen4')
  assert.throws(()=>verifyCore({...props,engine:'other'},'cuda','qwen4'))
  assert.throws(()=>verifyCore({...props,execution_path:undefined},'cuda','qwen4'))
  assert.throws(()=>verifyCore(props,'vulkan','qwen4'))
  verifyCore({...props,execution_path:'ascend-ggml',expert_route:'03'},'vulkan','qwen4')
  const core = new AscendCore(dir,dir,()=>{})
  core.devices = async () => ['cuda','vulkan'].map(backend=>({backend,names:['device']}))
  // Mock the driver's live counters as well as device enumeration. The
  // host may be running a real CUDA workload during this fallback test.
  const cudaInfo=free=>async()=>({capability:12,total:8*2**30,free})
  core.cudaInfo=cudaInfo(7*2**30)
  const attempts = []
  core.startCoreBackend = async (backend,model) => {
    attempts.push([backend,model.label])
    if (backend === 'cuda' || model.label === 'bad') throw Error('refused')
    return core.active={backend,context:4096}
  }
  const prior={label:'ok',path:part(1)}
  await core.start(prior)
  assert.deepEqual(attempts.splice(0),[['cuda','ok'],['vulkan','ok']])
  await assert.rejects(core.switchModel({...prior,label:'bad'},'cuda',4096,prior), /已恢复/)
  assert.deepEqual(attempts.splice(0),[['cuda','bad'],['vulkan','ok']])
  if(process.platform==='win32'){
    core.cudaInfo=cudaInfo(512*2**20)
    await assert.rejects(core.start(prior,'cuda',4096),/显存不足/)
    assert.deepEqual(attempts,[])
    await core.start(prior)
    assert.deepEqual(attempts.splice(0),[['vulkan','ok']])
  }
  await writeFile(part(2),'invalid')
  await assert.rejects(core.switchModel(prior,'auto',4096,prior), /GGUF/)
  assert.deepEqual(attempts,[])
  console.log('PASS GGUF shards, identities, core verification, fallback and restore')
} finally {await rm(dir,{recursive:true,force:true})}

import { upsertMemory, recall, fitHistory } from '../../src/core/context.mjs'
const memory = []
upsertMemory(memory,{workspace:dir,text:'报表使用中文标题',shared:false})
upsertMemory(memory,{workspace:dir,text:'报表输出为 CSV',shared:true})
assert.equal(recall(memory, dir, '报表').length,2)
assert.equal(recall(memory, dir, '报表',true).length,1)
const messages = Array.from({length:60},(_,i)=>({role:i%2?'assistant':'user',state:'completed',text:'记录'+i+'x'.repeat(190)}))
const fit = fitHistory(messages,'重要约定',960)
assert.ok(fit.older > 0)
console.log('PASS private memory and context trimming')

for (const max of [0,-1,31,32.1,NaN,4096,8192]) {
  assert.throws(()=>modelLimits({context:4096,max},true))
}
assert.throws(()=>modelLimits({context:16384,max:128},true,8192))
const limits = modelLimits({context:8192,max:3072},true)
const m = {...limits,builtin:true}
assert.equal(outputBudget(m,'final','chat',{length:'long'}),3072)
assert.equal(outputBudget(m,'final','chat',{length:'short'}),512)
assert.equal(outputBudget(m,'page','build',{},4096),3072)
assert.equal(outputBudget(m,'memory','chat',{}),480)
assert.equal(modelLimits({context:8192,max:null},true).explicitMax,false)
const large = {...modelLimits({context:66661},true), builtin:true}
assert.equal(large.max,22220)
assert.equal(outputBudget(large,'page','chat'),22220)
assert.equal(outputBudget({...large,explicitMax:true,max:65536},'page','chat'),65536)
assert.equal(outputBudget(large,'page','chat',{},480),480)
assert.equal(outputBudget(large,'final','chat',{length:'long'}),33330)
assert.equal(modelLimits({context:131072},true).max,32768)
assert.equal(modelLimits({context:131072,max:98304},true).max,98304)
assert.equal(modelLimits({context:131072},false).max,4096)
console.log('PASS output limits and model settings')
