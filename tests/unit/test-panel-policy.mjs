import assert from 'node:assert/strict'
import {canUseMcp,runPanelTool,contactSummary} from '../../src/tools/mcp.mjs'

const read={access:'read'}
for (const method of ['mcpContent','mcpInspect','mcpTest','mcpLogin']) {
  for (const name of ['browser','thirdparty','studio_local'])
    assert.equal(canUseMcp({offline:true},method,{name,builtinOnly:true}),false)
}
assert.equal(canUseMcp(read,'mcpTest',{builtinOnly:true,name:'browser'}),false)
assert.equal(canUseMcp(read,'mcpInspect',{builtinOnly:true}),true)
assert.equal(canUseMcp(read,'mcpTest',{name:'studio_local'}),true)
assert.equal(canUseMcp(read,'mcpLogin',{name:'studio_local'}),false)
assert.doesNotMatch(contactSummary({name:'test',transport:'streamable-http',url:'https://example.org/secret?q=private'}),/secret|private/)
let executions=0
const row={name:'read_file',inputSchema:{type:'object',required:['path'],
  properties:{path:{type:'string'},end:{type:'integer',minimum:1}},additionalProperties:false}}
const fake={listTools:async()=>({tools:[row]}),callTool:async()=>++executions}
for(const args of [{},{path:'docs',end:-1},{path:'x',unknown:8}])
  await assert.rejects(runPanelTool(fake,{},'read_file',args))
assert.equal(executions,0)
assert.equal(await runPanelTool(fake,{},'read_file',{path:'docs',end:3}),1)
await assert.rejects(runPanelTool({...fake,listTools:async()=>({tools:[row,row]})},{},'read_file',{path:'doc'}))
assert.equal(executions,1)
console.log('PASS panel permissions and live schema check before dispatch')
