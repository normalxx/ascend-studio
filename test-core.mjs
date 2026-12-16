import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AscendCore, readModelProfile, verifyCore } from './engine.mjs'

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
  await assert.rejects(readModelProfile(part(2)),/第一片/)
  const p = await readModelProfile(part(1))
  assert.equal(p.family,'qwen4')
  assert.equal(p.size,header.length*2)
  await appendFile(part(2),'different')
  assert.notEqual(p.identity,(await readModelProfile(part(1))).identity)
  const props = {engine:'infflow', model_alias:'ascend-local',
    execution_path:'infflow-native-qwen4',capabilities:{text_generation:true}}
  verifyCore(props,'cuda','qwen4')
  assert.throws(()=>verifyCore({...props,engine:'other'},'cuda','qwen4'))
  assert.throws(()=>verifyCore({...props,execution_path:undefined},'cuda','qwen4'))
  assert.throws(()=>verifyCore(props,'vulkan','qwen4'))
  verifyCore({...props,execution_path:'infflow-ggml',expert_route:'03'},'vulkan','qwen4')
  const core = new AscendCore(dir,dir,()=>{})
  core.devices = async () => ['cuda','vulkan'].map(backend=>({backend,names:['device']}))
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
  await writeFile(part(2),'invalid')
  await assert.rejects(core.switchModel(prior,'auto',4096,prior), /GGUF/)
  assert.deepEqual(attempts,[])
  console.log('PASS GGUF shards, identities, core verification, fallback and restore')
} finally {await rm(dir,{recursive:true,force:true})}

import { upsertMemory, recall, fitHistory } from './context.mjs'
const memory = []
upsertMemory(memory,{workspace:dir,text:'报表使用中文标题',shared:false})
upsertMemory(memory,{workspace:dir,text:'报表输出为 CSV',shared:true})
assert.equal(recall(memory, dir, '报表').length,2)
assert.equal(recall(memory, dir, '报表',true).length,1)
const messages = Array.from({length:60},(_,i)=>({role:i%2?'assistant':'user',state:'completed',text:'记录'+i+'x'.repeat(190)}))
const fit = fitHistory(messages,'重要约定',960)
assert.ok(fit.older > 0)
console.log('PASS private memory and context trimming')
