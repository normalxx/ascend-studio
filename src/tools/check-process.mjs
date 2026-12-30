import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {delimiter,dirname,isAbsolute,join,relative,sep} from 'node:path'
import {realpath,stat} from 'node:fs/promises'
import {platform} from '../platform/index.mjs'
import {ownedProcess} from '../core/process.mjs'
import {maskSecrets} from '../core/privacy.mjs'

const windows=process.platform==='win32'
const within=(base,file)=>{
  const p=relative(base,file)
  return !isAbsolute(p)&&p!=='..'&&!p.startsWith('..'+sep)
}
const executable=async(path,workspace)=>{
  const actual=await realpath(path)
  if(workspace&&within(workspace,actual))throw Error('Project executables are not trusted launchers.')
  const s=await stat(actual,{bigint:true})
  if(!s.isFile()||(!windows&&!(s.mode&0o111n)))throw Error('Invalid launcher.')
  return {path:actual,id:[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':')}
}

export function scriptEnvironment(runtime,source=process.env){
  const env={CI:'1',NO_COLOR:'1',NPM_CONFIG_AUDIT:'false',NPM_CONFIG_FUND:'false',
    NPM_CONFIG_UPDATE_NOTIFIER:'false',NPM_CONFIG_OFFLINE:'true',GOPROXY:'off',GOTOOLCHAIN:'local',
    CARGO_NET_OFFLINE:'true',DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_NOLOGO:'1',DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE:'1',
    PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1',PYTHONDONTWRITEBYTECODE:'1',PYTHONUTF8:'1'}
  for(const key of Object.keys(source))
    if(/^(systemroot|windir|comspec|pathext|temp|tmp|tmpdir|home|userprofile|appdata|localappdata|lang|lc_all)$/i.test(key))
      env[key]=source[key]
  const paths=(source.PATH??source.Path??'').split(delimiter).filter(p=>
    isAbsolute(p)&&!/^[/\\]{2}/.test(p)&&!p.includes('"')&&(!windows||/^[A-Za-z]:[\\/]/.test(p)))
  env.PATH=[dirname(platform.nodePath(runtime)),...paths].join(delimiter)
  return env
}

export async function checkProgram(runtime,cwd,tool,source=process.env){
  const env=scriptEnvironment(runtime,source)
  const helper=windows?await executable(join(runtime,'ascend/ascend-job.exe')):null
  let app,npm
  if(tool==='node'||tool==='npm'){
    app=await executable(platform.nodePath(runtime))
    if(tool==='npm'){
      const cli=join(platform.npmRoot(runtime),'bin/npm-cli.js')
      const s=await stat(cli,{bigint:true})
      if(!s.isFile())throw Error('npm is not installed.')
      npm={path:cli,id:[s.dev,s.ino,s.size,s.ctimeNs,s.mtimeNs].join(':')}
    }
  }else if(tool==='python'){
    // Keep a venv's own invocation path even when its base binary is a symlink.
    const path=platform.pythonPath(runtime)
    app={...await executable(path),path}
  }else if(['go','cargo','dotnet','pytest','ctest','cmake'].includes(tool)){
    const dirs=[]
    for(const entry of env.PATH.split(delimiter)){
      const dir=await realpath(entry).catch(()=>null)
      if(!dir||within(cwd,dir)||/^[/\\]{2}/.test(dir))continue
      dirs.push(dir)
      if(!app)app=await executable(join(dir,platform.executable(tool)),cwd).catch(()=>null)
    }
    env.PATH=dirs.join(delimiter)
  }
  if(!app)throw Error('Project check runtime unavailable.')
  return {helper,app,npm,env}
}

export function cleanOutput(s){
  return maskSecrets(s.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g,'')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r\n?/g,'\n')
    .replace(/[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim())
}

// No shell and no user-controlled stdin. On Windows the pipe belongs only
// to the owner of the job. Closing it cancels even grandchildren that have
// stopped sharing stdout. POSIX uses a dedicated process group.
export async function runCheck({program,cwd,plan,signal,timeout,onProgress}){
  signal.throwIfAborted()
  const {helper,app,npm,env}=program
  // Never reuse a stale pyc after a same-length change in the same second.
  // -B prevents creating bytecode in the workspace or at the fresh prefix.
  const args=npm?[npm.path,...plan.args]:plan.tool==='python'?
    ['-X','pycache_prefix='+join(tmpdir(),'studio-'+randomUUID()),...plan.args]:plan.args
  const start=Date.now()
  const job=helper
    ?ownedProcess(helper.path,[cwd,app.path,...args],{cwd:dirname(helper.path),env,stdio:'pipe'})
    :ownedProcess(app.path,args,{cwd,env,detached:true})
  const child=job.child
  let output='',bytes=0,truncated=false,expired=false,stopping=false,force
  function endGroup(){
    if(!child.pid)return
    try{process.kill(-child.pid,'SIGKILL')}catch{}
  }
  if(!helper)child.once('exit',endGroup)
  else child.stdin.on('error',()=>{})
  function stop(){
    if(stopping)return
    stopping=true
    if(helper){
      child.stdin.end()
      force=setTimeout(()=>child.kill(),3500)
      force.unref()
    }else endGroup()
  }
  signal.addEventListener('abort',stop,{once:true})
  if(signal.aborted)stop()
  const timer=setTimeout(()=>{expired=true;stop()},timeout)
  const report=setInterval(()=>onProgress?.({bytes,ms:Date.now()-start}),1000)
  const collect=s=>{
    bytes+=Buffer.byteLength(s)
    output+=s
    if(output.length>65536){
      output=output.slice(-49152)
      truncated=true
    }
  }
  for(const stream of [child.stdout,child.stderr])stream.setEncoding('utf8').on('data',collect)
  try{
    const status=await job.finished
    // Drop a possibly truncated first line before masking credentials.
    if(truncated)output=output.includes('\n')?output.slice(output.indexOf('\n')+1):''
    const safe=cleanOutput(output)
    return {exit:status.code??null,ms:Date.now()-start,expired,bytes,cancelled:signal.aborted,
      truncated:truncated||safe.length>16000,output:safe.slice(-16000)}
  }finally{
    clearInterval(report)
    clearTimeout(timer)
    clearTimeout(force)
    signal.removeEventListener('abort',stop)
  }
}
