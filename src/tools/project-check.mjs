import {randomUUID} from 'node:crypto'
import {join,dirname,delimiter} from 'node:path'
import {readFile,realpath,stat} from 'node:fs/promises'
import {existsSync} from 'node:fs'
import {platform} from '../platform/index.mjs'
import {ownedProcess,stopTree} from '../core/process.mjs'
import {projectPath} from '../core/project.mjs'
import {maskSecrets} from '../core/privacy.mjs'
import {projectCheck} from '../core/intent.mjs'

export function scriptEnvironment(runtime,source=process.env) {
  const env={CI:'1',NO_COLOR:'1',NPM_CONFIG_AUDIT:'false',NPM_CONFIG_FUND:'false',
    NPM_CONFIG_UPDATE_NOTIFIER:'false',NPM_CONFIG_OFFLINE:'true'}
  // Avoid forwarding Studio settings, provider credentials and npm hooks.
  for (const key of Object.keys(source))
    if (/^(systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|lang|lc_all)$/i.test(key))
      env[key]=source[key]
  env.PATH=[dirname(platform.nodePath(runtime)),source.PATH||source.Path].filter(Boolean).join(delimiter)
  return env
}
export function projectCheckRun({question,workspace,runtime,ask,notify,policy,access,offline,timeout=300000}) {
  const controller=new AbortController()
  const {signal}=controller
  let job,closing
  const flow={kind:'project',phase:'direct',permissions:'build',models:[],tasks:[],warnings:[],privateContext:true}
  const publish=()=>notify({type:'agent:flow',flow:structuredClone(flow)})
  const end=(text,status='partial')=>{
    signal.throwIfAborted()
    notify({type:'agent:delta',delta:text})
    flow.phase=status
    publish()
    return {status}
  }
  async function run() {
    publish()
    const name=projectCheck(question)
    if (!name || offline || access==='read' || !['build','auto'].includes(policy))
      return end('当前任务权限不允许运行项目脚本。')
    const file=await projectPath(workspace,'package.json')
    const cwd=await realpath(workspace)
    const get=async()=>{
      if (file!==await projectPath(workspace,'package.json') || cwd!==await realpath(workspace) ||
          (await stat(file)).size>512*1024) throw Error('目录发生变化或项目清单过大。')
      return readFile(file,'utf8')
    }
    const raw=await get()
    const {scripts}=JSON.parse(raw)
    if (!scripts || typeof scripts[name]!=='string' || !scripts[name].trim())
      return end('项目没有配置 '+name+' 脚本。')
    const hooks=['pre'+name,name,'post'+name].filter(k=>typeof scripts[k]==='string')
      .map(k=>k+'  '+scripts[k]).join('\n')
    if (hooks.length>8000) return end('脚本内容过长，无法完整审批。')
    const args=name==='test'?['test']:['run',name]
    const command='npm '+args.join(' ')
    const program=platform.nodePath(runtime)
    const npm=join(platform.npmRoot(runtime),'bin/npm-cli.js')
    if (!existsSync(npm) || !existsSync(program)) return end('未安装 Node.js 或 npm 运行时。')
    if (access!=='full' && !(await ask({title:'运行项目脚本 · '+command,
      detail:[cwd,maskSecrets(hooks),'将以当前用户身份执行项目代码，可能写入、联网或启动子进程。请确认信任项目。'].join('\n')})))
      return end('已拒绝，未运行项目脚本。')
    if (raw!==await get()) return end('项目脚本在审批后发生变化，未运行。')
    signal.throwIfAborted()
    const start=Date.now()
    const event={type:'agent:tool',id:randomUUID(),name:'npm',args:command}
    notify({...event,status:'running'})
    job=ownedProcess(program,[npm,...args],{cwd,env:scriptEnvironment(runtime),detached:process.platform!=='win32'})
    let output='',expired=false
    const timer=setTimeout(()=>{expired=true;closing=stopTree(job.child)},timeout)
    const collect=s=>{output=(output+s).slice(-16000)}
    for(const stream of [job.child.stdout,job.child.stderr]) stream.setEncoding('utf8').on('data',collect)
    const status=await job.finished
    clearTimeout(timer)
    await closing
    signal.throwIfAborted()
    const ok=!expired && status.code===0
    const clean=maskSecrets(output.replace(/\x1b\[[\d;]*m/g,'').trim())
    const result=expired?'已超时':status.code==null?'无法启动或已中止':'退出码 '+status.code
    flow.command={command,exit:status.code,ms:Date.now()-start,expired}
    notify({...event,status:ok?'completed':'failed',message:clean})
    // Code fences prevent untrusted project output from turning into clickable actions.
    const ticks=String.fromCharCode(96).repeat(3)
    const excerpt=clean.slice(-4000).replace(/\x60/g,'ˋ')
    return end('**'+command+'** · '+result+' · '+(flow.command.ms/1000).toFixed(1)+' s'+
      (excerpt?'\n\n'+ticks+'text\n'+excerpt+'\n'+ticks:''),ok?'completed':'partial')
  }
  async function close() {
    controller.abort()
    if (job) {
      closing??=stopTree(job.child)
      await closing
      await job.finished
    }
  }
  return {run,cancel:close,close}
}
