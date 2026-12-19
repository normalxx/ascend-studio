// Explicit smoke test against one public PR. Never runs as part of offline CI.
import {createRequire} from 'node:module'
import {resolve,join} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'
const state=await mkdtemp(join(tmpdir(),'ascend-github-ui-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}={...process.env,ASCEND_STUDIO_STATE:state}
const app=await _electron.launch({executablePath:resolve(process.argv[2] || createRequire(import.meta.url)('electron')),
  args:process.argv[2]?[]:[resolve('.')],env,timeout:45000})
try {
  const w=await app.firstWindow()
  w.setDefaultTimeout(28000)
  const $=s=>w.locator(s)
  const read=()=>w.evaluate(()=>window.studio.invoke('state'))
  await $('#create-session').click()
  await w.waitForFunction(async()=> (await window.studio.invoke('state')).sessions.length===1)
  const send=async q=>{
    await $('#prompt').fill(q)
    assert.ok(await $('#send').isEnabled())
    await $('#prompt').press('Enter')
    await $('#pending-approvals .primary').waitFor()
  }
  const done=async()=>{
    let current=await read()
    const end=Date.now()+26000
    while(current.running && Date.now()<end) {
      await w.waitForTimeout(120)
      current=await read()
    }
    assert.ok(!current.running)
    assert.ok(!current.engine)
    const answer=current.sessions[0].messages.at(-1)
    assert.equal(answer.model,'GitHub')
    assert.equal(answer.localOnly,true)
    assert.ok(!answer.requests)
    return answer
  }
  const fly='https://github.com/normalxx/ascend-studio/tree/fly'
  await send('['+fly+']('+fly+')\ngithub用google浏览器')
  const pending=await $('#pending-approvals').innerText()
  assert.ok(pending.includes('Google Chrome') && pending.includes(fly))
  await $('#pending-approvals .secondary').first().click()
  const noLaunch=await done()
  assert.equal(noLaunch.state,'partial')
  assert.equal(noLaunch.tools.length,0)
  console.log('PASS Markdown link, Chrome approval, declined before launch')
  const num=process.env.ASCEND_TEST_PR || '5'
  assert.match(num,/^[1-9]\d{0,8}$/)
  const pr='https://github.com/normalxx/ascend-studio/pull/'+num
  const q='查看 '+pr
  await send(q)
  await $('#pending-approvals .secondary').first().click()
  const denied=await done()
  assert.equal(denied.state,'partial')
  assert.equal(denied.tools.length,0)
  await send(q)
  await $('#pending-approvals .primary').click()
  const first=await done()
  console.log(first.state,first.text,first.error,first.flow?.warnings)
  assert.match(first.flow.source?.head || '',/^[0-9a-f]{40}$/)
  assert.equal(first.state,'completed')
  await send('继续看 CI')
  await $('#pending-approvals .primary').click()
  const second=await done()
  assert.equal(second.flow.source.url,pr+'/checks')
  assert.equal(second.state,'completed')
  if (process.env.ASCEND_TEST_CAPTURES) await w.screenshot({path:join(process.env.ASCEND_TEST_CAPTURES,'github-read.png')})
  await send('查看 https://github.com/normalxx/ascend-studio/tree/fly 的 README')
  await $('#pending-approvals .primary').click()
  const document=await done()
  assert.match(document.flow.source?.head || '',/^[0-9a-f]{40}$/)
  assert.ok(document.text.includes('/blob/'+document.flow.source.head+'/README.md'))
  assert.match(document.text,/Ascend Studio/)
  console.log('PASS Electron, no model, deny, real PR, CI and README pinned to',document.flow.source.head)
} finally {
  await app.close()
  await rm(state,{recursive:true,force:true,maxRetries:3})
}
