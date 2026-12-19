import {existsSync} from 'node:fs'
import {win32} from 'node:path'
import {spawn} from 'node:child_process'

// Launch Chrome directly. Never attach to a personal browser debugging port,
// copy its profile, or route credentials through a shell.
export function chromeCommand(href,os=process.platform,env=process.env,exists=existsSync) {
  const url=new URL(href)
  if (url.origin!=='https://github.com' || url.username || url.password)
    throw Error('仅支持 GitHub HTTPS 地址。')
  if (os==='darwin') return ['/usr/bin/open','-a','Google Chrome',url.href]
  if (os==='win32') {
    const path=[env.ProgramW6432,env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA]
      .filter(p=>p && win32.isAbsolute(p))
      .map(p=>win32.join(p,'Google','Chrome','Application','chrome.exe')).find(exists)
    if (path) return [path,url.href]
  }
  throw Error('未检测到 Google Chrome。请安装 Chrome 或复制 GitHub 链接。')
}
export function openChrome(href) {
  const [file,...args]=chromeCommand(href)
  return new Promise((resolve,reject)=>{
    const processMac=process.platform==='darwin'
    const child=spawn(file,args,{detached:!processMac,stdio:'ignore',shell:false})
    const fail=()=>reject(Error('无法启动 Google Chrome，请检查浏览器安装。'))
    child.once('error',fail)
    if (processMac) child.once('exit',code=>code===0?resolve():fail())
    else child.once('spawn',()=>{child.unref();resolve()})
  })
}
