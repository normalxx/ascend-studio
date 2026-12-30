// Use only with a loopback model that is already running. The real Studio
// UI drives live requests, builds offline, approves a batch and repairs it.
import {createRequire} from 'node:module'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {setTimeout as pause} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'

const [base,model,exe]=process.argv.slice(2)
assert.match(base??'',/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/v1)?$/)
assert.ok(model)
const state=await mkdtemp(join(tmpdir(),'ascend-react-local-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}={...process.env,ASCEND_STUDIO_STATE:state}
const proof=process.env.ASCEND_TEST_EVIDENCE
const prompt='创建一个 React TypeScript 项目，做一个中文的咖啡店收银台，紧凑清爽。初始小计 68 元，每份甜点 12 元。显示格式为“小计 68 元”。三个按钮文字分别为“加甜点”“移除甜点”“清空”，清空后恢复初始小计，不能小于初始小计。用一个组件和内联样式。'
const checks='点击“加甜点”后显示“小计 80 元”，点击“加甜点”后显示“小计 92 元”，点击“移除甜点”后显示“小计 80 元”，点击“清空”后显示“小计 68 元”。请离线预览验证。'
let desktop,w
try{
  desktop=await _electron.launch({executablePath:resolve(exe??createRequire(import.meta.url)('electron')),
    args:exe?[]:[resolve('.')],env,timeout:45000})
  w=await desktop.firstWindow()
  w.setDefaultTimeout(18000)
  const errors=[]
  w.on('pageerror',e=>errors.push(e.message))
  const $=s=>w.locator(s)
  const invoke=(op,arg)=>w.evaluate(([k,v])=>window.studio.invoke(k,v),[op,arg])
  await $('#create-session').click()
  const session=async()=>(await invoke('state')).sessions[0]
  for(let i=0;i<80&&!await session();i++)await pause(100)
  const {workspace,id}=await session()
  const file=join(workspace,'src/App.tsx')
  assert.deepEqual(await readdir(workspace),[])
  await invoke('modifySession',{id,roster:[],autoMemory:false,useMemory:false,policy:'auto',budget:8})
  const provider=await invoke('saveApi',{base,protocol:'chat',auth:'none',model,label:'Local model',forChat:true})
  await invoke('selectModel',{id,provider})
  const report=msg=>JSON.stringify({state:msg.state,kind:msg.flow?.kind,
    generated:msg.flow?.tasks?.length,rounds:msg.flow?.pages?.[0]?.rounds?.map(r=>({
      hash:r.sha256?.slice(0,12),ok:r.ok,checks:r.checks.length,actions:r.trace.length,error:r.error,
    })),usage:msg.usage,changes:msg.changes?.length})
  async function go(text,old){
    const start=performance.now()
    const before=(await session()).messages.length
    await $('#prompt').fill(text+checks)
    await $('#prompt').press('Enter')
    for(;;){
      if(await $('#pending-approvals .primary').isVisible())break
      const {messages}=await session()
      const last=messages.at(-1)
      if(messages.length>before&&last?.role==='assistant'&&last.state!=='running')
        throw Error(report(last)+' '+String(last.content).slice(-800))
      if(performance.now()-start>230000)throw Error('Approval timed out')
      await pause(160)
    }
    assert.match(await $('#pending-approvals').innerText(),/App\.tsx/)
    if(old)assert.equal(await readFile(file,'utf8'),old)
    else assert.deepEqual(await readdir(workspace),[])
    await $('#pending-approvals .primary').click()
    let result
    for(let i=0;i<240;i++){
      result=(await session()).messages.at(-1)
      if(result?.role==='assistant'&&result.state!=='running')break
      await pause(80)
    }
    console.log('Checked',Math.round(performance.now()-start),'ms',report(result))
    assert.equal(result.state,'completed')
    assert.equal(result.flow.kind,'react')
    const rounds=result.flow.pages[0].rounds
    assert.ok(rounds.at(-1).ok)
    assert.equal(rounds.at(-1).trace.length,4)
    if(old)assert.equal(rounds[0].ok,false)
    assert.equal(result.changes.length,old?1:6)
    const app=await readFile(file,'utf8')
    assert.ok(app.includes('加甜点'))
    await $('.delivery-card .page-card:not(.file-card)').last().click()
    const preview=w.frameLocator('#preview-slot iframe')
    async function check(sum){
      await preview.getByText('小计 '+sum+' 元',{exact:true}).first().waitFor()
    }
    await check(68)
    if(proof)await w.screenshot({path:join(proof,old?'fixed.png':'created.png')})
    for(const [name,sum] of [['移除甜点',68],['加甜点',80],['加甜点',92],['加甜点',104],['移除甜点',92],['清空',68]]){
      await preview.getByRole('button',{name,exact:true}).click()
      await check(sum)
    }
    await w.keyboard.press('Escape')
    assert.equal(errors.length,0,errors.join('\n'))
    return app
  }
  const app=await go(prompt)
  const broken=app.replaceAll('加甜点','按钮名丢失')
  assert.notEqual(app,broken)
  await writeFile(file,broken)
  await go('修复 src/App.tsx 中收银台的按钮名称，保留样式和现有逻辑。',broken)
  if(proof){
    for(const f of ['src/App.tsx','src/main.tsx','package.json','tsconfig.json','vite.config.mjs','index.html'])
      await writeFile(join(proof,f),await readFile(join(workspace,f)),{flag:'wx'})
  }
  console.log('PASS local TSX creation, user approval, interactive checks, isolated repair and holdouts')
} catch(error){
  if(w)console.error((await w.locator('body').innerText({timeout:1800}).catch(()=>'' )).slice(-920))
  throw error
} finally {
  await desktop?.close()
  await rm(state,{recursive:true,force:true,maxRetries:5})
}
