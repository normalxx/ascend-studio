import assert from 'node:assert/strict'
import {spawn,execFileSync} from 'node:child_process'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {tmpdir} from 'node:os'
import {_electron} from '../../runtime/browser/node_modules/playwright/index.mjs'
const state=await mkdtemp(join(tmpdir(),'ascend-keys-'))
const {ELECTRON_RUN_AS_NODE,ASCEND_RUNTIME_ROOT,...env}={...process.env,ASCEND_STUDIO_STATE:state}
let app,form
try {
  const csc=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  const exe=join(state,'WindowFixture.exe')
  execFileSync(csc,['/nologo','/codepage:65001','/target:winexe','/r:System.Drawing.dll',
    '/r:System.Windows.Forms.dll','/out:'+exe,resolve('tests/hardware/desktop-fixture.cs')])
  // Empty state, no model. The production shortcut must show help without accessing the microphone.
  app=await _electron.launch({executablePath:resolve(process.argv[2]),args:[],env,timeout:35000})
  const w=await app.firstWindow()
  w.setDefaultTimeout(10000)
  const registered=()=>app.evaluate(({globalShortcut})=>globalShortcut.isRegistered('Control+Alt+Space'))
  await w.locator('#voice-open').waitFor()
  assert(await registered(),'Shortcut conflict. Exit other Studio instances before this test.')
  await w.evaluate(()=>{window.events=[];window.studio.onEvent(e=>{if(e.type==='voice:state')window.events.push(e.state)})})
  const enable=enabled=>w.evaluate(value=>window.studio.invoke('enableVoiceKey',{enabled:value}),enabled)
  await enable(false)
  assert.equal(await registered(),false)
  await enable(true)
  assert(await registered())
  console.log('PASS release and reacquire shortcut')
  await w.locator('#create-session').click()
  await w.locator('#quick-model').waitFor()
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].minimize())
  await w.waitForTimeout(450)
  form=spawn(exe,[],{windowsHide:false})
  await w.waitForTimeout(1200)
  // Only send the registered chord, and only if our own disposable fixture is foreground.
  const key=()=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'Add-Type -AssemblyName System.Windows.Forms; Add-Type -Name FocusCheck -Namespace Test -MemberDefinition \'[System.Runtime.InteropServices.DllImport("user32.dll")]public static extern System.IntPtr GetForegroundWindow();\';'+
    '$f=(Get-Process -Id '+form.pid+').MainWindowHandle; if(!$f -or [Test.FocusCheck]::GetForegroundWindow() -ne $f){throw "Fixture lost focus"};[System.Windows.Forms.SendKeys]::SendWait("^% ")'
  ],{windowsHide:true,encoding:'utf8'})
  key()
  await w.waitForFunction(()=>window.events.includes('inactive'),null,{timeout:8000,polling:100})
  assert.equal(app.windows().length,1)
  console.log('PASS global shortcut with no model, no dictation window, no microphone')
  await w.waitForFunction(()=>window.events.includes('stopped'),null,{timeout:9000,polling:100})
} finally {
  form?.kill()
  await app?.close()
  await rm(state,{recursive:true,force:true,maxRetries:4})
}
