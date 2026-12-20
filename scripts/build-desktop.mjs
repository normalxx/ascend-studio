import { mkdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'

if (process.platform !== 'win32') throw new Error('Requires Windows and .NET Framework 4.8')
const framework = join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319')
const target = resolve(process.argv[2] || 'runtime/ascend/ascend-desktop.exe')
mkdirSync(dirname(target),{recursive:true})
const refs = ['System.Web.Extensions','System.Drawing','System.Windows.Forms','WPF/System.Speech',
  'WPF/UIAutomationClient','WPF/UIAutomationTypes','WPF/WindowsBase']
execFileSync(join(framework,'csc.exe'),['/nologo','/optimize+','/platform:x64','/codepage:65001',
  '/out:'+target,...refs.map(x=>'/reference:'+join(framework,x+'.dll')),resolve('src/platform/windows/desktop.cs')],
  {stdio:'inherit',windowsHide:true})
