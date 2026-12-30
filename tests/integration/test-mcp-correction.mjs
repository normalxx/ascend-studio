import {openStudio} from '../../src/agents/studio-agent.mjs'
import {startLocalApi} from '../../src/models/qwen4-http.mjs'
import {unknownToolName} from '../../src/models/qwen4-chat.mjs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'
const tools=['browser_snapshot','browser_click'].map(name=>({name,description:name,
  inputSchema:{type:'object',properties:{target:{type:'string'}},additionalProperties:false}}))
const call=name=>'<tool_call><function='+name+'><parameter=target>e7</parameter></function></tool_call>'
const unknown=call('click')
assert.equal(unknownToolName(unknown,tools),'click')
for(const sample of ['    '+unknown,'> '+unknown,'```\n'+unknown+'\n```',unknown+unknown,
    unknown.replace('</parameter>',''),unknown.replace('</function>','<parameter=target>e8</parameter></function>'),
    '举例 '+unknown,call('browser_click'),unknown.slice(0,-1)])
  assert.equal(unknownToolName(sample,tools),undefined)

async function turn(outputs,deny=false){
  const prompts=[],events=[],approvals=[],dispatched=[]
  const client={getServerCapabilities:()=>({tools:{}}),listTools:async()=>({tools}),close:()=>{},
    callTool:async({name,arguments:args})=>{
      dispatched.push([name,args.target])
      return {content:[{type:'text',text:'ok'}]}
    }}
  const api=await startLocalApi({context:8192,async count(){return 512},
    async generate({prompt},{onText}){
      const text=outputs[prompts.length]
      prompts.push(prompt.text)
      assert.ok(text)
      for(const ch of text)onText(ch)
      return {text,finish_reason:'stop',timings:{prompt_n:512,predicted_n:2}}
    }})
  const session=await openStudio({runtime:resolve('runtime'),workspace:resolve('.'),mode:'research',
    endpoint:api.endpoint+'/v1',tokenizer:api.endpoint,context:8192,servers:[{name:'browser',enabled:true}],
    browserSession:async()=>({client}),budget:5,notify:e=>events.push(e),
    ask:({title})=>{approvals.push(title);return !(deny && title.endsWith('browser_click'))}})
  let error,outcome
  try{outcome=await session.run('Read the page and click the button.')}catch(e){error=e}
  finally{await session.close();api.close()}
  const text=events.filter(e=>e.type==='agent:delta').map(e=>e.delta).join('')
  return {prompts,approvals,dispatched,text,error,outcome,events}
}
const snap=call('browser_snapshot'),click=call('browser_click')
const repaired=await turn([snap,unknown,click,'saved'])
assert.ifError(repaired.error)
assert.equal(repaired.text.trim(),'saved')
assert.deepEqual(repaired.approvals,['MCP · browser / browser_snapshot','MCP · browser / browser_click'])
assert.deepEqual(repaired.dispatched,[['browser_snapshot','e7'],['browser_click','e7']])
assert.match(repaired.prompts[2],/Nothing was executed/)
const denied=await turn([snap,click,unknown],true)
assert.ifError(denied.error)
assert.deepEqual(denied.outcome,{status:'partial',declined:true})
assert.equal(denied.prompts.length,2)
assert.deepEqual(denied.approvals,['MCP · browser / browser_snapshot','MCP · browser / browser_click'])
assert.deepEqual(denied.dispatched,[['browser_snapshot','e7']])
assert.equal(denied.events.filter(e=>e.type==='agent:tool').at(-1).status,'declined')
assert.doesNotMatch(denied.text,/tool_call/)
for(const sequence of [[unknown],[snap,unknown,unknown]]){
  const result=await turn(sequence)
  assert.match(result.error?.message,/未提供的工具/)
  assert.equal(result.prompts.length,sequence.length)
  assert.ok(!result.dispatched.some(([name])=>name.includes('click')))
  assert.doesNotMatch(result.text,/tool_call/)
}
const example='Example only\n```xml\n'+unknown+'\n```'
const prose=await turn([snap,example])
assert.ifError(prose.error)
assert.equal(prose.text,example)
assert.equal(prose.prompts.length,2)
console.log('PASS unknown function correction, no alias execution, new approval, denial, single retry and Markdown')
