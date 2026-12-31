import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { member, openUnified } from '../../src/agents/unified.mjs'
const runtime = resolve('runtime'),
  workspace = resolve('.test-output/v8/continue-' + Date.now())
await mkdir(workspace, { recursive: true })
let toolEvents = []
let replies = [],
  calls = [],
  history = [],
  approvals = 0,
  allowWeather = false
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const b of req) raw += b
  if (req.url !== '/v1/chat/completions') {
    res.writeHead(404)
    res.end()
    return
  }
  calls.push(JSON.parse(raw))
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const [part, reason] = replies.shift() || ['unexpected', 'stop']
  const send = (delta, finish_reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'cmpl-1',
          object: 'chat.completion.chunk',
          model: 'local',
          created: 1,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n',
    )
  if (typeof part === 'string') {
    send({ role: 'assistant', content: part.slice(0, 5) })
    send({ content: part.slice(5) })
  } else send(part)
  send({}, reason)
  res.end('data: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const active = {
  model: 'dummy',
  endpoint: 'http://127.0.0.1:' + server.address().port,
  identity: 'fixture',
  context: 8192,
  kvRoot: workspace,
}
const run = async (q, queue, policy = 'chat', budget = 7, local = true, limits = {}, servers = []) => {
  calls = []
  toolEvents = []
  replies = queue
  const message = { role: 'assistant', state: 'running', text: '' }
  const profile = {
    base: active.endpoint + '/v1',
    local: true,
    protocol: 'chat',
    model: 'local',
    context: 8192,
    max: 2048,
    ...limits,
  }
  const client = openUnified({
    runtime,
    directory: workspace,
    workspace,
    policy,
    budget,
    servers,
    history,
    autoMemory: false,
    useMemory: false,
    pool: [
      member(
        local
          ? { id: 'local', active, limits, sessionId: 'case' }
          : { id: 'profile', key: '', profile },
      ),
    ],
    ask: async () => {
      approvals++
      return allowWeather
    },
    notify: (e) => {
      if (e.type === 'agent:tool') toolEvents.push(e)
      if (e.type === 'agent:delta') message.text += e.delta
      if (e.type === 'agent:resume') message.resumeText = true
    },
  })
  try {
    message.state = (await client.run(q)).status
  } catch (e) {
    message.state = 'failed'
    message.error = e.message
  } finally {
    await client.close()
  }
  history.push({ role: 'user', text: q }, message)
  return message
}
try {
  active.context = 66661
  for (const [limits, expected] of [[{},22220],[{explicitMax:true,max:65536},65536]]) {
    const result = await run('short check', [['ok','stop']], 'chat', 1, true, limits)
    assert.equal(result.state, 'completed', result.error)
    assert.equal(calls[0].max_tokens,expected)
    history = []
  }
  active.context = 8192
  for (const local of [true,false]) {
    const saved = await run('写作请求', [['已完成的开头','length']], 'chat', 6, local,
      {explicitMax:true,max:5120,autoContinue:false})
    assert.equal(calls.length,1)
    assert.equal(calls[0].max_tokens,5120)
    assert.equal(saved.resumeText,true)
    saved.state='paused'
    const continued=await run('继续',[['，后文。','stop']], 'chat', 6, local)
    assert.equal(continued.state,'completed')
    assert.ok(JSON.stringify(calls[0]).includes('已完成的开头'))
    history=[]
  }
  const prefix = '正文第一句。abcdefghijklmno'
  const r = await run('山间记事', [
    [prefix, 'length'],
    ['abcdefghijklmno，正文第二句。', 'stop'],
  ])
  assert.equal(r.text, prefix + '，正文第二句。')
  assert.equal(r.state, 'completed')
  assert.equal(calls.length, 2)
  assert(
    JSON.stringify(calls[1]).includes('山间记事') &&
      JSON.stringify(calls[1]).includes(prefix),
  )
  history = []
  const l = await run('续写前的请求', [
    ['头部' + '甲'.repeat(1500), 'length'],
    ['中间段', 'length'],
    ['尾部第三段', 'length'],
  ])
  assert.equal(calls.length, 3)
  assert.equal(l.resumeText, true)
  assert(!JSON.stringify(calls[1]).includes('头部'))
  const done = await run('继续', [['，结束。', 'stop']])
  assert.equal(done.state, 'completed')
  const body = JSON.stringify(calls[0])
  assert(body.includes('尾部第三段') && body.includes('续写前的请求'))
  history = []
  const one = await run('写文章', [['只看一次', 'length']], 'chat', 1)
  assert.equal(one.resumeText, true)
  assert.equal(calls.length, 1)
  one.localOnly = true
  await run('继续', [['done', 'stop']])
  assert(!JSON.stringify(calls[0]).includes('只看一次'))
  history = []
  for (const mode of ['chat', 'auto', 'plan', 'build']) {
    history = []
    const api = await run('回答', [['external', 'length'], ['external text', 'stop']], mode, 6, false)
    assert.equal(calls.length, 2, mode + ' ' + api.error)
    assert.equal(api.text,'external text')
    assert.equal(api.state,'completed')
    assert(!calls[1].tools?.length)
  }
  history = []
  await run(
    '请写入文件',
    [
      [
        {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'write_file', arguments: '{"path":"a.txt"' },
            },
          ],
        },
        'length',
      ],
    ],
    'build',
  )
  assert.equal(calls.length, 1)
  assert.equal(approvals, 0)
  history = []
  const batch = '<tool_call><function=list_files></function></tool_call><tool_call><function=write_file>'
  for(const partial of [batch,'<function_calls><invoke name="list_files"></invoke><invoke name="write_file">']){
    history=[]
    await run('请列出文件并写入文件', [[partial,'length'],['do not resume','stop']], 'build')
    assert.equal(calls.length,1)
  }
  assert.equal(calls.length,1)
  assert.equal(approvals,0)
  history = []
  for (const [start,end] of [[1,-1],[0,3],[2,1]]) {
    history = []
    const turn = await run('检查 docs',[[
      {role:'assistant',tool_calls:[
        {index:0,id:'a',type:'function',function:{name:'list_files',arguments:'{}'}},
        {index:1,id:'b',type:'function',function:{name:'read_file',
          arguments:JSON.stringify({path:'docs/sample.txt',start,end})}},
      ]},'tool_calls',
    ]], 'plan',3,false)
    assert.equal(turn.state,'failed')
    assert.match(turn.error,/本批次未执行/)
    assert.deepEqual(toolEvents,[])
    assert.equal(calls.length,1)
  }
  console.log('PASS structured API rejects invalid batches before workspace access')
  history = []
  const browser = [{name:'browser', enabled:true}]
  const weatherCall = {role:'assistant',tool_calls:[{
    index:0, id:'weather1', type:'function',
    function:{name:'get_weather',arguments:JSON.stringify({city:'上海'})},
  }]}
  await run('今天天气',[['请问哪个城市？','stop']], 'auto', 3, true, {}, browser)
  assert.deepEqual(calls[0].tools.map(t=>t.function.name),['get_weather'])
  const weather = await run('上海',[[weatherCall,'tool_calls'],['未授权联网。','stop']], 'auto', 3, true, {}, browser)
  assert.equal(weather.state,'partial',weather.error)
  assert.equal(approvals,1)
  assert.equal(calls.length,1)
  assert.match(weather.text,/取消联网/)
  for (const reason of ['stop','length']) {
    const simulated = await run('深圳今天天气', [['[Tool result] 31.2 C',reason]],'auto',3,true,{},browser)
    assert.equal(calls.length,1)
    assert.doesNotMatch(simulated.text,/31\.2|Tool result/)
    assert.equal(approvals,1)
  }
  for (const [mode,servers] of [['chat',browser],['auto',[]],['auto',[{name:'browser',enabled:false}]]]) {
    history=[]
    await run('上海天气',[['未启用联网。','stop']],mode,2,true,{},servers)
    assert.ok(!calls[0]?.tools?.length)
  }
  assert.equal(approvals,1)
  const originalFetch = globalThis.fetch
  try {
    history = []
    active.context = 66661
    allowWeather = true
    globalThis.fetch = (url,opts) => {
      if (url?.hostname === 'geocoding-api.open-meteo.com')
        return Response.json({results:[{name:'上海',latitude:31,longitude:121}]})
      if (url?.hostname === 'api.open-meteo.com')
        return Response.json({
          timezone:'Asia/Shanghai',current:{time:'2026-04-04T12:00',temperature_2m:17.2},
          daily:{time:['2026-04-04'],temperature_2m_max:[20]},
        })
      return originalFetch(url,opts)
    }
    const answer = await run('上海天气', [[weatherCall,'tool_calls'],['17.2°C','stop']],
      'auto',3,true,{explicitMax:true,max:65536},browser)
    assert.equal(answer.state,'completed',answer.error)
    assert.equal(answer.text,'17.2°C')
    assert.equal(approvals,2)
    assert.equal(calls.length,2)
    assert.ok(!calls[1].tools?.length)
    assert.equal(calls[1].messages.at(-1).role,'tool')
    assert.equal(calls[1].messages.at(-1).tool_call_id,'weather1')
    assert.match(calls[1].messages.at(-1).content,/17\.2/)
    assert.ok(calls[1].max_tokens>16384)
  } finally {
    globalThis.fetch = originalFetch
  }
  console.log('PASS weather follow-up, scoped tools, refusal and browser opt-out')
  history=[]
  approvals=0
  allowWeather=false
  const extra=[{name:'thirdparty',transport:'stdio',command:process.execPath,
    args:['-e','throw Error("must not start")'],enabled:true}]
  const blocked=await run('用 thirdparty 工具检查网页',[['完成','stop']],'research',2,true,{},extra)
  assert.equal(approvals,1)
  assert.match(toolEvents.find(e=>e.name==='thirdparty').message,/未启动/)
  assert.equal(blocked.state,'partial')
  assert.ok(!calls[0].tools?.some(t=>t.function.name.includes('thirdparty')))
  console.log('PASS third-party MCP refusal prevents startup and false completion')
  console.log(
    'PASS length continuation, overlap, tail, manual resume, privacy, budget, API and partial tool',
  )
} finally {
  server.closeAllConnections()
  server.close()
}
