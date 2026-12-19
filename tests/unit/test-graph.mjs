import assert from 'node:assert/strict'
import {graphPath,graphAdapters,planLayers} from '../../src/platform/graph.mjs'
import {validateGraph} from '../../src/models/graph-worker.mjs'
import {chatPrompt} from '../../src/models/qwen4-chat.mjs'

const GiB = 2**30
const gpu = {name:'Vulkan1',description:'Discrete',total:8*GiB,free:6*GiB}
const igpu = {...gpu,name:'Vulkan0',description:'Integrated',integrated:true,free:7*GiB}
const mac = {...igpu,name:'MTL0',description:'Apple',total:24*GiB,free:16*GiB}
const probe = {type:'devices',protocol:1,backend:'vulkan',
  devices:[igpu,mac,{...gpu,name:'CPU'},gpu,{...gpu,free:-1}]}
assert.deepEqual(graphAdapters(probe,'vulkan'),[gpu,igpu])
assert.deepEqual(graphAdapters(probe,'metal'),[])
assert.deepEqual(graphAdapters({...probe,backend:'metal'},'metal'),[mac])
assert.deepEqual(graphAdapters({...probe,protocol:0},'vulkan'),[])
assert.match(graphPath('runtime','metal'),/ascend-graph$/)
assert.match(graphPath('runtime','vulkan'),/ascend-graph\.exe$/)
assert.throws(()=>graphPath('runtime','../metal'))
assert.equal(planLayers({size:4*GiB},gpu,4096,'vulkan'),-1)
const count = planLayers({size:10*GiB,blocks:32},gpu,4096,'vulkan')
assert.ok(count>0 && count<32)
assert.throws(()=>planLayers({size:80*GiB,blocks:80},mac,4096,'metal'))
assert.throws(()=>planLayers({size:10*GiB},gpu,4096,'vulkan'))
assert.throws(()=>planLayers({size:1},null,4096,'vulkan'))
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
console.log('PASS Vulkan and Metal discovery, placement, handshake and literal control spans')
