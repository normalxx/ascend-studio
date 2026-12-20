import {tmpdir} from 'node:os'
import {mkdtemp,rm} from 'node:fs/promises'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {spawn,execFileSync} from 'node:child_process'
import {resolve,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {openBridge,DesktopSession} from '../../src/tools/desktop.mjs'
import assert from 'node:assert/strict'
const runtime=resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime')
const system=join(process.env.SystemRoot,'System32')
const bridge=openBridge(join(runtime,'ascend','ascend-desktop.exe'),()=>{})
const state=await mkdtemp(join(tmpdir(),'ascend-calculator-'))
const core=new AscendCore(runtime,state,()=>{})
let win,pid
function ps(code){return execFileSync(join(system,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8'}).trim()}
const check=()=>ps("Get-Process CalculatorApp,Calculator -ErrorAction SilentlyContinue | Where-Object SessionId -eq (Get-Process -Id $PID).SessionId | ForEach-Object Id; exit 0")
try{
  if(check()) throw Error('Close your own Calculator before running this isolated exercise')
  spawn(join(system,'calc.exe'),[],{stdio:'ignore'}).unref()
  for(let i=0;i<28&&!win;i++){
    await delay(500)
    win=(await bridge.call('windows')).find(w=>/^(CalculatorApp|Calculator)$/i.test(w.app))
  }
  assert(win,'Calculator did not open a Win32/WinUI window')
  pid=check()
  assert(/^\d+$/.test(pid))
  const send=op=>bridge.call(op,{window:win.id})

  const scope=new DesktopSession(bridge,()=>{})
  const active=await core.start(await readModelProfile(process.env.ASCEND_TEST_NVFP4),'cuda',8192)
  const act=(op,params={})=>scope.handle({op,...params},active,'default')
  await act('select',{window:win.id})
  const numbers=scope.frame.nodes.filter(n=>n.button).map(n=>n.name)
  assert(numbers.includes('乘以')&&numbers.includes('等于')&&numbers.includes('七'),'Use a fresh Chinese Windows Calculator in standard mode')
  assert(scope.frame.nodes.some(n=>/显示为\s*0$/.test(n.name)))
  const plan=await act('plan',{task:'请用这个计算器算一下 27 乘以 13。'})
  console.log('Windows Calculator',plan.planMs,plan.actions.map(n=>n.name))
  assert.deepEqual(plan.actions.map(n=>n.name),['二','七','乘以','一','三','等于'])
  const result=await act('execute',{ticket:plan.ticket})
  await delay(500)
  const screen=(await send('read')).find(n=>n.name.match(/显示为\s*351$/))
  assert(screen)
  console.log('PASS real Calculator',win.app,result.count,screen.name)
  assert.equal(result.count,6)
  if(process.env.ASCEND_TEST_OCR==='1'){
    const clear=await act('plan',{vision:true,task:'点击画面上的 CE'})
    assert.equal(clear.actions[0].name,'CE')
    assert.equal(clear.actions[0].kind,'OCR')
    await act('execute',{ticket:clear.ticket})
    await delay(350)
    const output=(await send('read')).find(n=>n.name.startsWith('显示为'))
    console.log('OCR result',output?.name)
    assert.match(output.name,/显示为\s*0$/)
  }
} finally {
  bridge.close()
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:4})
  if(pid && /^\d+$/.test(pid) && pid===check()) ps('(Get-Process -Id '+pid+').CloseMainWindow() | Out-Null')
}