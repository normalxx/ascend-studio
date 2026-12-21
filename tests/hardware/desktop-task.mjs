// Run on an isolated Windows test desktop. Refuse to use existing windows.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {openBridge} from '../../src/tools/desktop.mjs'
import {DesktopTask} from '../../src/tools/desktop-task.mjs'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'

const runtime=resolve(process.env.ASCEND_RUNTIME_ROOT||'runtime')
const system=join(process.env.SystemRoot,'System32')
function ps(code) {
  return execFileSync(join(system,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',code],{encoding:'utf8'}).trim()
}
const check=name=>ps("Get-Process "+name+" -ErrorAction SilentlyContinue | Where-Object SessionId -eq (Get-Process -Id $PID).SessionId | ForEach-Object Id; exit 0")
if(check('CalculatorApp,Calculator,Notepad')) throw Error('Close Calculator and Notepad first')
const state=await mkdtemp(join(tmpdir(),'ascend-handoff-'))
const core=new AscendCore(runtime,state,()=>{})
const bridge=openBridge(join(runtime,'ascend','ascend-desktop.exe'),()=>{})
const task=new DesktopTask(bridge,()=>{})
let calc
try {
  const active=await core.start(await readModelProfile(process.env.ASCEND_TEST_NVFP4),'cuda',8192)
  task.catalog=await bridge.call('catalog')
  const request='用计算器算出38乘以24，把计算器显示的结果写进空白记事本。'
  let step=await task.start(request,active,'default')
  console.log('Route',JSON.stringify(step.summary))
  assert.deepEqual(step.summary.map(x=>x.op),['do','write'])
  const approve=()=>task.approve({ticket:step.ticket},active,'default')
  assert.equal(step.op,'launch')
  assert.equal(step.app,'calc')
  step=await approve()
  calc=check('CalculatorApp,Calculator')
  console.log('Controls',step.actions?.map(a=>a.name))
  assert.deepEqual(step.actions.map(a=>a.name),['三','八','乘以','二','四','等于'])
  step=await approve()
  console.log('Read back',task.result)
  assert.equal(task.result,'912')
  assert.equal(step.op,'launch')
  assert.equal(step.app,'note')
  assert.equal(step.goal,'912')
  step=await approve()
  assert.equal(step.op,'write')
  assert.equal(step.goal,'912')
  assert.match(step.title,/^(无标题|Untitled)/i)
  step=await approve()
  assert(step.done)
  console.log('PASS actual Calculator to blank Notepad, verified by Windows ValuePattern')
} finally {
  task.close()
  await core.close()
  await rm(state,{recursive:true,force:true,maxRetries:4})
  if(calc && /^\d+$/.test(calc) && calc===check('CalculatorApp,Calculator'))ps('(Get-Process -Id '+calc+').CloseMainWindow() | Out-Null')
}
