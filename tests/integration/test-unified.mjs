import {
  member,
  openUnified,
  parsePlan,
  verifier,
  needsTeam,
  toolsFor,
} from '../../src/agents/unified.mjs'
import {
  fitHistory,
  recall,
  upsertMemory,
  trimLoop,
  estimate,
} from '../../src/core/context.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { resolve, join } from 'node:path'
import {mkdtemp,rm,mkdir,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'

const runtime = resolve(process.argv[2] ?? 'runtime'),
  workspace = resolve('.')
assert.equal(toolsFor('生成 贪吃蛇.html'), 'build')
assert.equal(toolsFor('做个网页游戏'), 'build')
assert.notEqual(toolsFor('如何生成贪吃蛇.html'), 'build')
assert.notEqual(toolsFor('生成 HTML 只给代码'), 'build')
const memory = []
upsertMemory(memory, {
  workspace,
  text: '报表单位约定是 RMB-VIOLET',
  pinned: true,
})
upsertMemory(memory, { workspace, text: '报表采用 CSV', shared: true })
upsertMemory(memory, {
  workspace: resolve('other'),
  text: '报表不得引用',
  pinned: true,
})
assert.throws(() =>
  upsertMemory(memory, { workspace, text: 'api_key=12345678' }),
)
assert.equal(recall(memory, workspace, '报表', true).length, 1)
assert.equal(recall(memory, workspace, '报表').length, 2)
const history = Array.from({ length: 18 }, (_, i) => [
  { role: 'user', text: '目标 ' + i + ' ' + '.'.repeat(220) },
  {
    role: 'assistant',
    state: 'completed',
    text: i === 1 ? '重要约定 EARLY-TAG' : '回复' + i + ' ' + '.'.repeat(200),
  },
]).flat()
history.push(
  { role: 'user', text: '不要重放' },
  { role: 'assistant', text: 'failed', state: 'failed' },
)
const fit = fitHistory(history, '重要约定', 960)
assert(
  fit.summary.includes('EARLY-TAG') &&
    fit.retained.length % 2 === 0 &&
    fit.older > 0,
)
assert.equal(fit.retained.at(-1).text, history.at(-3).text)
const messages = [
  { role: 'user', content: 'current' },
  { role: 'assistant', content: 'tool' },
  { role: 'toolResult', content: [{ type: 'text', text: 'abc'.repeat(5000) }] },
]
assert(trimLoop(messages, 500) > 0 && estimate(messages[2].content) < 500)
assert.equal(needsTeam('回复 OK'), false)
const tasks = [
  { id: 'a', title: '证据', goal: 'source-a', role: 'analysis', dependsOn: [] },
  { id: 'b', title: '风险', goal: 'source-b', role: 'review', dependsOn: [] },
  {
    id: 'c',
    title: '交叉验证',
    goal: 'cross-check',
    role: 'review',
    dependsOn: ['a', 'b'],
  },
]
assert.throws(() =>
  parsePlan(
    JSON.stringify({
      tasks: [
        { ...tasks[0], dependsOn: ['b'] },
        { ...tasks[1], dependsOn: ['a'] },
      ],
    }),
  ),
)
let mode = 'normal',
  workers = 0,
  peak = 0,
  calls = [],
  violations = []
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const c of req) raw += c
  const body = JSON.parse(raw),
    sys = body.messages[0].content,
    user = body.messages.at(-1).content
  const phase = sys.includes('Break down')
    ? 'plan'
    : sys.includes('read-only contributor')
      ? 'worker'
      : 'final'
  calls.push({ raw, phase, model: body.model })
  let content
  if (phase === 'plan')
    content =
      mode === 'bad'
        ? 'invalid'
        : JSON.stringify({
            tasks: mode === 'budget' ? tasks.slice(0, 2) : tasks,
          })
  else if (phase === 'worker') {
    const goal = user.split('\n')[1]
    if (body.tools?.some((t) => t.function.name === 'write_file'))
      violations.push('write_file')
    if (
      goal === 'cross-check' &&
      (!user.includes('FACT-A') || !user.includes('FACT-B'))
    )
      violations.push('dependency order')
    workers++
    peak = Math.max(peak, workers)
    if (mode === 'cancel') {
      await once(res, 'close')
      workers--
      return
    }
    await delay(90)
    workers--
    if (
      (mode === 'retry' && body.model === 'beta' && goal === 'source-b') ||
      (mode === 'fail' && goal === 'source-b')
    ) {
      res.writeHead(503).end('temporarily unavailable')
      return
    }
    content =
      goal === 'source-a'
        ? 'FACT-A'
        : goal === 'source-b'
          ? 'FACT-B'
          : 'CHECK-C'
  } else if(sys.includes('Independently review the supplied artifact'))content='ARTIFACT_REVIEW'
  else if(mode.startsWith('page'))content='<!doctype html><html><body>ARTIFACT_MARK</body></html>'
  else if(mode==='project')content='export const label="ARTIFACT_MARK"'
  else content = 'DONE'
  const served=['alias','alias-json','page-alias'].includes(mode)?'shared-engine':body.model
  if(mode==='alias-json'){
    res.writeHead(200,{'content-type':'application/json'})
    res.end(JSON.stringify({model:served,choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}))
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const [delta, finish_reason] of [
    [{ role: 'assistant', content }, null],
    [{}, 'stop'],
  ])
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'cmpl',
          object: 'chat.completion.chunk',
          model: served,
          choices: [{ delta, index: 0, finish_reason }],
        }) +
        '\n\n',
    )
  res.end('data: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const model = (id, preference, local = true, context = 8192) =>
  member({
    id,
    preference,
    profile: {
      model: id,
      base: 'http://127.0.0.1:' + server.address().port + '/v1',
      max: 512,
      context,
      protocol: 'chat',
      local,
    },
    key: '',
  })
const pool = [model('alpha', 'analysis'), model('beta', 'review')]
assert.equal(verifier(pool, 'check build').name, 'OpenCode')
assert.equal(verifier(pool, 'review').name, 'DeepSeek Harness')
assert.equal(verifier([{ protocol: 'responses' }], 'lint').name, 'Codex')
async function scenario(name, opts = {}, text = '并行分析报表并交叉验证') {
  mode = name
  calls = []
  peak = 0
  let flow,
    ctx,
    out = '',
    count = 0
  const client = openUnified({
    runtime,
    directory: workspace,
    pool,
    workspace,
    policy: 'chat',
    budget: 10,
    width: 2,
    servers: [],
    memories: memory,
    ask: async () => false,
    ...opts,
    notify: (e) => {
      if (e.type === 'agent:flow') flow = e.flow
      if (e.type === 'agent:context') ctx = e
      if (e.type === 'agent:delta') out += e.delta
      if (e.type === 'agent:request') count = e.count
    },
  })
  try {
    const result = client.run(text)
    if (name === 'cancel') {
      for (let i = 0; i < 100 && workers < 2; i++) await delay(20)
      assert.equal(workers, 2)
      await client.cancel()
      await assert.rejects(result)
      assert.equal(flow.phase, 'interrupted')
      assert.equal(calls.filter((c) => c.phase === 'final').length, 0)
    } else {
      await result
      assert.equal(out, 'DONE')
      assert.equal(count, calls.length)
      assert(count <= (opts.budget ?? 10))
    }
    console.log(
      'PASS',
      name,
      flow.phase,
      peak,
      count,
      flow.tasks.map((t) => t.model + ' ' + t.status).join(', '),
    )
    return { flow, ctx }
  } finally {
    await client.close()
  }
}
try {
  const { flow } = await scenario('normal', {
    history: [
      { role: 'user', text: 'PAST_QUESTION' },
      { role: 'assistant', text: 'PAST_ANSWER', state: 'completed' },
    ],
  })
  assert(
    !calls.some((c) => c.phase !== 'final' && c.raw.includes('PAST_QUESTION')),
  )
  assert.equal(peak, 2)
  assert.equal(flow.tasks[1].model, 'beta')
  const rendered=JSON.parse(calls.at(-1).raw).messages.map(m=>m.content).join('\n')
  assert.match(rendered,/The user did not supply these drafts/)
  assert.match(rendered,/"source":"assistant","task":"T1"/)
  assert.match(rendered,/"finding":"CHECK-C"/)
  assert(
    calls.at(-1).raw.includes('CHECK-C') &&
      calls
        .filter((c) => c.phase !== 'plan')
        .every((c) => c.raw.includes('RMB-VIOLET')),
  )
  await scenario('serial', { width: 1 })
  assert.equal(peak, 1)
  const retry = await scenario('retry')
  assert.deepEqual(
    retry.flow.tasks[1].attempts.map((a) => a.model),
    ['beta', 'alpha'],
  )
  const partial = await scenario('fail')
  assert.equal(partial.flow.tasks[2].status, 'skipped')
  assert.equal(partial.flow.phase,'partial')
  const invalid = await scenario('bad')
  assert.equal(invalid.flow.plan, 'rules')
  await scenario('budget', { budget: 4 })
  assert.equal(calls.length, 4)
  await scenario('remote', { pool: [pool[0], model('beta', 'review', false)],ask:async()=>true })
  assert(
    calls.every(
      (c) =>
        c.raw.includes('RMB-VIOLET')===(c.phase==='final') &&
        (c.phase === 'plan' || c.raw.includes('CSV')),
    ),
  )
  const revised=[]
  const trimmed=await scenario('trimmed',{pool:[model('alpha','analysis',false),pool[1]],
    seed:'BRANCH_TEXT',history:[{role:'user',text:'PRIOR_QUERY'},
      {role:'assistant',state:'completed',text:'PRIOR_RESULT'}],
    ask:async row=>{
      if (!row.detail.includes('生成回答')) return true
      revised.push(row)
      const choice=['omit-history','omit-memory','omit-drafts'][revised.length-1]
      if (!choice) return true
      assert.ok(row.choices.some(o=>o.id===choice))
      return {choice}
    }})
  assert.equal(revised.length,4)
  assert.ok(revised[0].preview.includes('BRANCH_TEXT') && revised[0].preview.includes('PRIOR_RESULT'))
  assert.ok(revised.slice(1).every(r=>r.reviewed && !/BRANCH_TEXT|PRIOR_/.test(r.preview)))
  assert.ok(revised[1].preview.includes('CSV') && !revised[2].preview.includes('CSV'))
  assert.ok(revised[2].preview.includes('CHECK-C') && !revised[3].preview.includes('CHECK-C'))
  assert.equal(calls.filter(c=>c.phase==='final').length,1)
  assert.ok(!/BRANCH_TEXT|PRIOR_|CSV|FACT-[AB]|CHECK-C/.test(calls.at(-1).raw))
  assert.ok(calls.at(-1).raw.includes('并行分析报表并交叉验证'))
  assert.equal(trimmed.flow.transfers.filter(t=>t.phase==='final').length,1)
  const mixed = [pool[0],model('beta','review',false)]
  const unused=await scenario('unused',{pool:mixed,ask:()=>assert.fail('unused remote asked')},'告诉我报表单位')
  assert.equal(calls.length,1)
  assert.equal(unused.flow.memoryIds.length,2)
  assert.ok(calls[0].raw.includes('RMB-VIOLET') && !calls[0].raw.includes('不得引用'))
  const seen=[]
  await scenario('mixed',{pool:mixed,instructions:'CONSTRAINT',history:[
    {role:'user',text:'OLD_REQUEST'},{role:'assistant',state:'completed',text:'ORDINARY_HISTORY'},
    {role:'user',text:'PRIVATE_QUESTION'},{role:'assistant',state:'completed',text:'PRIVATE_RESULT',privateContext:true}
  ],ask:async r=>{seen.push(r);return true}},'继续并行分析报表并交叉验证')
  assert.ok(seen.length>0 && seen.every(r=>r.preview.includes('CONSTRAINT') &&
    r.preview.includes('ORDINARY_HISTORY') && !/PRIVATE_|RMB-VIOLET/.test(r.preview)))
  assert.ok(calls.filter(c=>c.model==='beta').every(c=>!/PRIVATE_|RMB-VIOLET/.test(c.raw)))
  assert.ok(calls.at(-1).raw.includes('PRIVATE_RESULT'))
  for (const stay of [true,false]) {
    const turns=await scenario('retry',{pool:mixed,
      ask:async r=>r.preview ? true : stay?{choice:'local'}:true})
    const remote=calls.filter(c=>c.model==='beta')
    assert.equal(remote.length,stay?1:2)
    assert.equal(turns.flow.phase,'completed')
    assert.deepEqual(turns.flow.tasks[1].attempts.map(a=>a.model),['beta','alpha'])
  }
  const allLocal=await scenario('all-local',{pool:mixed,ask:async()=>({choice:'local'})})
  assert.equal(calls.some(c=>c.model==='beta'),false)
  assert.equal(allLocal.flow.location,'local')
  const remotePrimary=model('away','analysis',false)
  const switchNow=async()=>({choice:'local'})
  const switched=await scenario('review-after-switch',
    {pool:[remotePrimary,pool[1]],ask:switchNow},'请并行分析并进行独立复核')
  assert.equal(switched.flow.phase,'partial')
  assert(switched.flow.warnings.some(w=>w.includes('独立复核未完成')))
  assert.equal(switched.flow.answeredBy,'beta')
  assert.equal(calls.length,5)
  assert(calls.every(c=>c.model==='beta'))
  const single=await scenario('standby-workers',
    {pool:[remotePrimary],standby:pool[0],ask:switchNow})
  assert.equal(single.flow.phase,'completed')
  assert.equal(single.flow.answeredBy,'alpha')
  assert.equal(calls.filter(c=>c.phase==='worker').length,3)
  assert(calls.every(c=>c.model==='alpha'))
  assert(single.flow.tasks.every(t=>t.status==='completed'&&t.model==='alpha'))
  for (const q of ['请做独立复核','Please provide an independent review']) {
    const two=await scenario('short-independent',{pool},q)
    assert.equal(two.flow.phase,'completed')
    assert.equal(new Set(calls.map(c=>c.model)).size,2)
  }
  for(const name of ['alias','alias-json']){
    const same=await scenario(name,{},'请做独立复核')
    assert.equal(same.flow.phase,'partial')
    assert(same.flow.warnings.includes('独立复核未完成。'))
    assert.equal(same.flow.answeredBy,'shared-engine')
    assert(same.flow.tasks.every(t=>t.model==='shared-engine'))
  }
  const omitted=await scenario('omitted',{pool:[remotePrimary,pool[1]],
    ask:async row=>row.choices?.some(c=>c.id==='omit-drafts')?{choice:'omit-drafts'}:true},
    '请做独立复核')
  assert.equal(omitted.flow.phase,'partial')
  assert(!calls.at(-1).raw.includes('CHECK-C'))

  for(const name of ['page','page-alias','page-denied','page-switch','project']){
    const root=await mkdtemp(join(tmpdir(),'asc-review-'))
    const space=join(root,'work')
    await mkdir(space)
    const project=name==='project'
    mode=name
    calls=[]
    const useRemote=['page-denied','page-switch'].includes(mode)
    let latest,output='',approvals=0
    const c=openUnified({runtime,directory:root,workspace:space,policy:'build',budget:10,servers:[],
      pool:useRemote?[pool[0],remotePrimary]:pool,
      notify:e=>{if(e.flow)latest=e.flow;if(e.delta)output+=e.delta},
      testPreview:async()=>({ok:true,checks:['loaded']}),
      ask:async row=>{
        if(!row.transfer)return true
        approvals++
        assert(row.preview.includes('ARTIFACT_MARK'))
        assert(row.detail.includes('独立复核'))
        return name==='page-switch'?{choice:'local'}:false
      }})
    try{
      const r=await c.run(project?'请并行开发两个模块并独立复核\none.mjs: 写一个常量模块\ntwo.mjs: 写第二个常量模块':
        '请生成 index.html 并进行独立复核')
      const status=(project||name==='page')?'completed':'partial'
      assert.equal(r.status,status)
      assert.equal(latest.phase,status)
      assert.equal(approvals,useRemote?1:0)
      assert(!calls.some(c=>c.model==='away'))
      assert.equal(output.includes('ARTIFACT_REVIEW'),status==='completed')
      if (status==='partial')assert(latest.warnings.includes('独立复核未完成。'))
      else {
        assert.equal(calls.at(-1).model,'beta')
        assert(calls.at(-1).raw.includes('ARTIFACT_MARK'))
        if(project)assert(['one.mjs','two.mjs'].every(s=>calls.at(-1).raw.includes(s)))
      }
      for(const path of project?['one.mjs','two.mjs']:['index.html'])
        assert.match(await readFile(join(space,path),'utf8'),/ARTIFACT_MARK/)
      console.log('PASS independent artifact review',name,status)
    } finally {
      await c.close()
      await rm(root,{recursive:true,force:true,maxRetries:4})
    }
  }
  let missing
  const small=openUnified({pool:mixed,policy:'auto',budget:3,workspace,runtime,ask:()=>assert.fail(),
    notify:e=>{if (e.flow) missing=e.flow}})
  const before=calls.length
  assert.equal((await small.run('请做独立复核')).status,'partial')
  assert.equal(calls.length,before)
  assert.ok(missing.warnings.some(w=>w.includes('独立复核')))
  await small.close()
  const direct = await scenario(
    'short',
    {
      history,
      pool: [model('alpha', 'analysis', true, 2048)],
      useMemory: false,
    },
    '重要约定',
  )
  assert.equal(calls.length, 1)
  assert(
    direct.ctx.older > 0 &&
      calls[0].raw.includes('EARLY-TAG') &&
      !calls[0].raw.includes('RMB-VIOLET') &&
      !calls[0].raw.includes('不要重放'),
  )
  await scenario('cancel')
  assert.deepEqual(violations, [])
} finally {
  server.closeAllConnections()
  server.close()
}
