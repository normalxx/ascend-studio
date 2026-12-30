import {mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'

export function buildCheck(directory=resolve('runtime/ascend')){
  if(process.platform!=='win32')return
  mkdirSync(directory,{recursive:true})
  const compiler=join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe')
  execFileSync(compiler,['/nologo','/optimize+','/platform:x64','/codepage:65001',
    '/out:'+join(directory,'ascend-job.exe'),resolve('src/platform/windows/check-job.cs')],
    {stdio:'inherit',windowsHide:true})
}
