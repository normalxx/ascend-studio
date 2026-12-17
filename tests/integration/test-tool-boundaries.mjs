import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { startLocalApi } from '../../src/models/qwen4-http.mjs'
import { member, openUnified } from '../../src/agents/unified.mjs'

const workspace = await mkdtemp(join(tmpdir(), 'ascend-tool-boundary-'))
const runtime = resolve('runtime')
const list = '<tool_call><function=list_files><parameter=path>docs</parameter></function></tool_call>'
const read = (start,end) =>
  '<tool_call><function=read_file><parameter=path>docs/sample.txt</parameter>' +
  '<parameter=start>'+start+'</parameter><parameter=end>'+end+'</parameter></function></tool_call>'
const examples = ['> 工具调用示例（不要执行）\n'+list, '示例：\n\n  \t'+list]
let prompts, first
const api = await startLocalApi({
  context: 8192,
  async generate({prompt},{onText}) {
    prompts.push(prompt.text)
    const text = prompts.length === 1 ? first : 'done'
    for (let i=0; i<text.length; i+=3) onText(text.slice(i,i+3))
    return {text,finish_reason:'stop',timings:{prompt_n:10,predicted_n:4}}
  },
})
const active = {...api, context:8192, model:'test', identity:'test', kvCapability:false}
async function turn(output, question, policy='plan', servers=[], history=[]) {
  first = output
  prompts = []
  const events = []
  const client = openUnified({
    runtime, directory:workspace, workspace, policy, budget:4, servers, history,
    autoMemory:false, useMemory:false,
    pool:[member({id:'local', active, sessionId:'boundary'})],
    ask:async()=>assert.fail('unexpected approval'),
    notify:e=>events.push(e),
  })
  try {
    assert.equal((await client.run(question)).status,'completed')
    return {
      text:events.filter(e=>e.type==='agent:delta').map(e=>e.delta).join(''),
      tools:events.filter(e=>e.type==='agent:tool'),
    }
  } finally { await client.close() }
}
try {
  await mkdir(join(workspace,'docs'))
  await writeFile(join(workspace,'docs/sample.txt'),'first-secret\nsecond-secret\nthird-secret\nlast-secret')
  for (const sample of [...examples,read(1,-1),read(0,3),read(4,2),list+read(1,0)]) {
    const result=await turn(sample,'请检查 docs 目录。')
    assert.equal(prompts.length,1,'must never send a second prompt for '+sample)
    assert.equal(result.text,sample)
    assert.deepEqual(result.tools,[])
  }
  for (const sample of [...examples,list]) {
    const result=await turn(sample,'请解释工具调用的格式，不要执行。')
    assert.equal(prompts.length,1)
    assert.equal(result.text,sample)
    assert.deepEqual(result.tools,[])
    assert.ok(!prompts[0].includes('<tools>'))
  }
  for (const output of [list, list+read(4,4)]) {
    const result=await turn(output,'列出 docs 内容并按需读取。')
    assert.equal(prompts.length,2)
    assert.match(prompts[1],/sample\.txt/)
    const names=result.tools.filter(e=>e.status==='completed').map(e=>e.name)
    assert.deepEqual(names,output===list ? ['list_files'] : ['list_files','read_file'])
    if(output!==list) {
      assert.match(prompts[1],/last-secret/)
      assert.doesNotMatch(prompts[1],/first-secret|third-secret/)
    }
  }
  console.log('PASS Markdown examples, no-execution intent, line ranges and atomic tool batches')
  const prior=[{role:'user',text:'今天天气'},{role:'assistant',text:'请告诉我想查询的城市，例如“上海”。'}]
  for (const enabled of [false,true]) {
    for (const [q,answer,history] of [
      ['天气预报用英语怎么说？','weather forecast',[]],
      ['算了谢谢','不客气。',prior],
      ['讲个笑话','好的。',prior],
    ]) {
      const result=await turn(answer,q,'auto',[{name:'browser',enabled}],history)
      assert.equal(result.text,answer)
      assert.equal(prompts.length,1)
      assert.deepEqual(result.tools,[])
      assert.ok(!prompts[0].includes('get_weather'))
    }
  }
  console.log('PASS weather translation, cancellation and topic change with browser on/off')
} finally {
  api.close()
  await rm(workspace,{recursive:true,force:true})
}
