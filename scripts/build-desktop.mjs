import {buildCheck} from './build-check.mjs'
import { mkdirSync, existsSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

if (process.platform !== 'win32') throw new Error('Requires Windows and .NET Framework 4.8')
const framework = join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319')
const speechTest=process.argv[2]==='--test-voice'
const target = resolve(speechTest?'runtime/ascend/ascend-voice-test.exe':process.argv[2] || 'runtime/ascend/ascend-desktop.exe')
mkdirSync(dirname(target),{recursive:true})
if(!speechTest)buildCheck(dirname(target))
const sdk=join(process.env['ProgramFiles(x86)']||'C:/Program Files (x86)','Windows Kits/10/UnionMetadata')
const metadata=process.env.ASCEND_WINDOWS_METADATA || (existsSync(sdk) &&
  readdirSync(sdk).filter(v=>/^10\.\d+\.\d+\.\d+$/.test(v))
    .sort((a,b)=>b.localeCompare(a,'en',{numeric:true})).map(v=>join(sdk,v,'Windows.winmd')).find(existsSync))
if (!metadata || !existsSync(metadata)) throw Error('Install the Windows 10/11 SDK or set ASCEND_WINDOWS_METADATA to Windows.winmd')
const refs = ['System.Security','System.Web.Extensions','System.Drawing','System.Windows.Forms','WPF/System.Speech',
  'System.Runtime','System.Runtime.InteropServices.WindowsRuntime','System.Runtime.WindowsRuntime','WPF/UIAutomationClient','WPF/UIAutomationTypes','WPF/WindowsBase']
execFileSync(join(framework,'csc.exe'),['/nologo','/optimize+','/platform:x64','/codepage:65001',
  '/out:'+target,...(speechTest?['/main:VoiceTest',resolve('tests/hardware/voice.cs')]:[]),...refs.map(x=>'/reference:'+join(framework,x+'.dll')),'/reference:'+metadata,
  resolve('src/platform/windows/session-key.cs'),resolve('src/platform/windows/desktop.cs'),resolve('src/platform/windows/vision.cs'),resolve('src/platform/windows/objects.cs')],
  {stdio:'inherit',windowsHide:true})
