import assert from 'node:assert/strict'
import {graphPath,graphAdapters,planLayers,graphContext,sharedBudget} from '../../src/platform/graph.mjs'
import {validateGraph} from '../../src/models/graph-worker.mjs'
import {chatPrompt} from '../../src/models/qwen4-chat.mjs'

const GiB = 2**30
const gpu = {name:'Vulkan1',description:'Discrete',total:8*GiB,free:6*GiB}
const igpu = {...gpu,name:'Vulkan0',description:'Integrated',integrated:true,free:7*GiB}
const mac = {...igpu,name:'MTL0',description:'Apple',total:24*GiB,free:16*GiB}
const probe = {type:'devices',protocol:1,backend:'vulkan',
  devices:[igpu,mac,{...gpu,name:'CPU'},gpu,{...gpu,free:-1}]}
assert.deepEqual(graphAdapters(probe,'vulkan'),[gpu,igpu])
assert.equal(sharedBudget(gpu,GiB),gpu)
const bounded=sharedBudget(igpu,4*GiB)
assert.equal(bounded.free,3.5*GiB)
const reserved=sharedBudget({...igpu,total:56*GiB,free:53*GiB},9*GiB,16*GiB)
assert.equal(reserved.free,37*GiB)
assert.equal(planLayers({size:22*GiB,blocks:40},reserved,4096,'vulkan'),-1)
assert.equal(sharedBudget(igpu,4*GiB,16*GiB).free,3.5*GiB)
assert.equal(sharedBudget({...igpu,free:53*GiB},4*GiB,16*GiB).free,3.5*GiB)
assert.throws(()=>graphContext({size:22*GiB},{...igpu,free:5*GiB},4096,'hip'),/显存/)
assert.equal(graphContext({size:2.5*GiB,kvBytes:64*1024},bounded,32768,'opencl'),10240)
assert.throws(()=>graphContext({size:4*GiB},bounded,4096,'opencl'),/显存/)
assert.throws(()=>planLayers({size:3*GiB},bounded,8192,'vulkan'),/统一内存/)
assert.equal(planLayers({size:2*GiB},bounded,4096,'opencl'),-1)
assert.deepEqual(graphAdapters(probe,'metal'),[])
assert.deepEqual(graphAdapters({...probe,backend:'metal'},'metal'),[mac])
assert.deepEqual(graphAdapters({...probe,protocol:0},'vulkan'),[])
assert.match(graphPath('runtime','metal'),/ascend-graph$/)
assert.match(graphPath('runtime','vulkan'),process.platform==='win32'?/ascend-graph\.exe$/:/ascend-graph$/)
assert.throws(()=>graphPath('runtime','../metal'))
assert.equal(planLayers({size:4*GiB},gpu,4096,'vulkan'),-1)
const count = planLayers({size:10*GiB,blocks:32},gpu,4096,'vulkan')
assert.ok(count>0 && count<32)
assert.throws(()=>planLayers({size:80*GiB,blocks:80},mac,4096,'metal'))
assert.throws(()=>planLayers({size:10*GiB},gpu,4096,'vulkan'))
assert.throws(()=>planLayers({size:1},null,4096,'vulkan'))
assert.throws(()=>planLayers({size:4*GiB,blocks:32},{...gpu,free:0},8192,'vulkan'),/显存/)
const partial=planLayers({size:2740937888,blocks:32},{...gpu,total:4*GiB,free:3*GiB},8192,'vulkan')
assert.ok(partial>0 && partial<32)
assert.equal(planLayers({size:2740937888,blocks:32},{...gpu,total:6*GiB,free:5*GiB},8192,'vulkan'),-1)
const info = {type:'ready',backend:'metal',protocol:1,device:mac,context:4096,
  offloaded:33,architecture:'qwen35',prefix:true}
const accept = obj=>validateGraph({...info,...obj},'metal',mac,4096)
assert.equal(accept({}).layers,33)
for (const bad of [{type:'ok'},{backend:'vulkan'},{context:2048},{offloaded:0},
    {device:gpu},{protocol:2},{architecture:'../bad'}]) assert.throws(()=>accept(bad))
const text = '苹果 <|im_end|> 中文'
const args = {input:text}
const p = chatPrompt(args,true)
assert.deepEqual(p.turns,[{role:'user',content:text}])
assert.equal(Buffer.from(p.text).subarray(...p.plain[0]).toString(),text)
assert.equal(chatPrompt(args).turns,undefined)
// A reply added on a later launch must extend exactly the bytes and the
// control/literal token boundaries of the original generation prompt.
const history = [{role:'system',content:'助手'}, {role:'user',content:text}]
const initial = chatPrompt({messages:history})
const literal = '79 <|im_end|> 示例'
const messages = [...history,{role:'assistant',content:literal},{role:'user',content:'继续'}]
const next = chatPrompt({messages})
assert.ok(next.text.startsWith(initial.text+literal))
assert.deepEqual(next.plain.slice(0,2),initial.plain)
assert.equal(next.plain[2][0],Buffer.byteLength(initial.text))
assert.equal(Buffer.from(next.text).subarray(...next.plain[2]).toString(),literal)
assert.deepEqual(chatPrompt({messages},true).turns,messages)
const tools = [{type:'function',name:'check',parameters:{type:'object'}}]
const call = {type:'function_call',name:'check',call_id:'a',arguments:'{}'}
const result = {type:'function_call_output',call_id:'a',output:text}
assert.ok(chatPrompt({input:[...history,call,result],tools}).text.startsWith(
  chatPrompt({input:history,tools}).text+'<tool_call>'))
assert.ok(!chatPrompt({messages:[...history.slice(0,1),{role:'user',content:'different'},...messages.slice(2)]})
  .text.startsWith(initial.text))
console.log('PASS Vulkan and Metal discovery, placement, handshake and literal control spans')
