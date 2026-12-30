import { platform } from '../../platform/index.mjs'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import {inspectImage} from '../../models/image-input.mjs'
import { ownedProcess,stopTree } from '../../core/process.mjs'
import { runtimeEnv } from './adapters.mjs'

const clientNames = Object.freeze({
  'account-cloud': 'Codex',
  'account-buddy': 'WorkBuddy Code',
  'account-dsh': 'DeepSeek Harness',
})
// Resolve known clients from the user's installation. Never use a project-local
// program, a shell shim or a user-supplied command line as the transport.
const picked = new Map()
export function setClientFile(id, file) {
  if (!Object.hasOwn(clientNames,id)) throw Error('不支持的客户端。')
  const names = {
    'account-cloud': /[/\\]codex\.(exe|js)$/i,
    'account-buddy': /[/\\](codebuddy\.exe|bin[/\\]codebuddy)$/i,
    'account-dsh': /[/\\](dsh\.exe|dsh[/\\]lib[/\\]bin\.js)$/i,
  }
  if (file && (typeof file !== 'string' || !/^[a-z]:[/\\]/i.test(file) || !names[id].test(file)))
    throw Error('请选择对应客户端的 CLI 文件。')
  if (file) picked.set(id,file)
  else picked.delete(id)
  checks.delete(id)
  scan = null
}
export function clientProgram(runtime,id) {
  const name = clientNames[id]
  if (typeof name !== 'string') throw Error('不支持的客户端。')
  const cli = id === 'account-cloud' ? 'codex' : id === 'account-buddy' ? 'codebuddy' : 'dsh'
  const script = id === 'account-buddy' ? '@tencent-ai/codebuddy-code/bin/codebuddy'
      : id === 'account-dsh' ? '@deepseek-ai/dsh/lib/bin.js' : '@openai/codex/bin/codex.js'
  if (picked.has(id)) return platform.clientProgram(runtime, cli, script, {
    ['ASCEND_' + cli.toUpperCase() + '_PATH']: picked.get(id),
  })
  return platform.clientProgram(runtime, cli, script)
}
let scan
export function clients(runtime, refresh = false) {
  // Snapshots can be broadcast once per token. Never rescan PATH at that rate.
  if (!refresh && scan?.runtime === runtime && Date.now() < scan.expires) return scan.rows
  const rows = Object.entries(clientNames).map(([id,label])=>({
    id, label, model:label, protocol:'account',local:false,
    ...clientStatus(runtime,id),custom:picked.has(id),
  }))
  scan = { runtime, rows, expires: Date.now() + 10000 }
  return rows
}
function clientStatus(runtime,id) {
  const program=clientProgram(runtime,id)
  return {installed:!!program,health:checkFor(id,program)}
}
export function accountLane(id='account-cloud') {
  if (!Object.hasOwn(clientNames,id)) throw Error('不支持的客户端。')
  return {id,local:false,account:true,model:clientNames[id],protocol:'account',
    context:32768,max:4096,preference:'code'}
}
function clientEnvironment(runtime,id,prefix,probe=false) {
  const env = runtimeEnv(runtime)
  for (const key of Object.keys(env))
    if (/^(CODEX_|OPENAI_|OTEL_|RUST_LOG|NODE_OPTIONS|NODE_PATH|GITHUB_|GH_|NPM_TOKEN|AWS_|AZURE_|CI_JOB_TOKEN|GIT_)/i.test(key) || /(?:_TOKEN|_PASSWORD|_SECRET)$/i.test(key)) delete env[key]
  // WorkBuddy Desktop ships only the light bundle. Its launcher can answer
  // --version without loading it, but print mode otherwise tries missing files.
  if (id === 'account-buddy' && prefix.length &&
      existsSync(join(dirname(prefix[0]), '../dist/codebuddy-lite-wb.mjs')))
    env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = '1'
  if (id==='account-dsh') {
    if(process.env.DSH_HOME) env.DSH_HOME=process.env.DSH_HOME
    if(!probe && process.env.DEEPSEEK_API_KEY) env.DEEPSEEK_API_KEY=process.env.DEEPSEEK_API_KEY
  }
  if (id==='account-cloud' && process.env.CODEX_HOME) env.CODEX_HOME=process.env.CODEX_HOME
  env.NO_UPDATE_NOTIFIER='1'
  return env
}

const checks=new Map()
const required={
  'account-cloud':['--ephemeral','--ignore-user-config','--skip-git-repo-check','--sandbox','--json','--disable'],
  'account-buddy':['--input-format','--output-format','--tools','--strict-mcp-config','--no-session-persistence','--max-turns'],
  'account-dsh':['--profile','--permission-mode','--approval-policy'],
}
export function clientIssue(text) {
  if (/quota|rate.limit|usage.limit|insufficient.balance|credits.exhausted|\b429\b|额度不足/i.test(text)) return 'quota'
  if (/\b401\b|not (?:logged|signed) in|please (?:login|log in|sign in)|authentication (?:required|failed)|unauthori[sz]ed|未登录/i.test(text)) return 'login'
  if (/unexpected argument|unknown (?:option|flag)|unrecognized (?:argument|option)|unsupported (?:flag|option)/i.test(text)) return 'incompatible'
  if (/timed? ?out|timeout|ETIMEDOUT/i.test(text)) return 'timeout'
  return 'failed'
}
function checkFor(id,program) {
  const check=checks.get(id)
  if (program && check?.file===JSON.stringify(program) && Date.now()-check.info.at<600000) return check.info
}
async function inspect(runtime,id,program,cwd,timeout) {
  const [file,...prefix]=program
  const env=clientEnvironment(runtime,id,prefix,true)
  const launch=async(args)=>{
    const job=ownedProcess(file,[...prefix,...args],{env,cwd,detached:process.platform!=='win32'})
    let output='',closing
    for(const stream of [job.child.stdout,job.child.stderr])
      stream.setEncoding('utf8').on('data',c=>{output=(output+c).slice(-65536)})
    const timer=setTimeout(()=>{closing=stopTree(job.child)},timeout)
    const status=await job.finished
    clearTimeout(timer)
    if (closing) {await closing; throw Error('timeout')}
    return {output,ok:status.code===0}
  }
  const info={at:Date.now(),source:picked.has(id)?'custom':
    env.CODEBUDDY_FORCE_LITE_WB_BUNDLE==='1'?'desktop':prefix.length?'script':'native',
    account:'unknown',status:'failed'}
  try {
    const v=await launch(['--version'])
    info.version=v.output.match(/\b\d+\.\d+(?:\.\d+)?(?:-[-a-z\d._]{1,30})?\b/i)?.[0]
    if (!v.ok || !info.version) return info
    const h=await launch([...(id==='account-cloud'?['exec']:[]),'--help'])
    if (!h.ok) return {...info,status:clientIssue(h.output)}
    const flags=new Set(h.output.match(/--[a-z]+(?:-[a-z]+)*/g))
    info.status=required[id].every(opt=>flags.has(opt))?'compatible':'incompatible'
    if (info.status==='compatible' && id==='account-cloud') {
      // This command only queries the installed CLI. Never relay its raw output.
      const result=await launch(['login','status'])
      if (result.ok && /\b(?:logged|signed) in\b/i.test(result.output) && !/not (?:logged|signed)/i.test(result.output))
        info.account='signed-in'
      else if (clientIssue(result.output)==='login') info.account='login'
    }
  } catch (e) {info.status=clientIssue(e.message)}
  return info
}
export async function checkClients(runtime,directory,timeout=10000) {
  const parent=join(directory,'cloud-tmp')
  await mkdir(parent,{recursive:true})
  await Promise.all(Object.keys(clientNames).map(async id=>{
    const program=clientProgram(runtime,id)
    checks.delete(id)
    if (!program) return
    const cwd=await mkdtemp(join(parent,'probe-'))
    try {
      const info=await inspect(runtime,id,program,cwd,timeout)
      checks.set(id,{file:JSON.stringify(program),info})
    } finally {await rm(cwd,{recursive:true,force:true,maxRetries:3})}
  }))
  return clients(runtime,true)
}

function failedClient(id,text) {
  const reason={login:'请先在客户端登录。',quota:'额度不足或请求过于频繁。',
    incompatible:'当前客户端不支持所需的参数，请检查版本。',timeout:'客户端请求超时。',
    failed:'请求失败，请检查连接、登录与模型配置。'}
  return Error(clientNames[id]+' · '+reason[clientIssue(text)])
}
export async function cloudText({
  runtime,
  image,
  id='account-cloud',
  directory,
  signal,
  system,
  input,
  report,
  beforeSend,
  firstMs=180000,idleMs=90000,totalMs=900000,
}) {
  signal.throwIfAborted()
  if(image&&id!=='account-cloud')throw Error('该客户端不支持图片。')
  const photo=image?inspectImage(image):null
  const program = clientProgram(runtime,id)
  if (!program) throw Error(clientNames[id] + ' · 未找到命令行客户端，请先安装并登录。')
  const health=checkFor(id,program)
  if (health?.status==='incompatible') throw failedClient(id,'unknown option')
  const [file,...prefix] = program
  const payload = (photo?'Answer using the attached image. ':'Text generation only. ')+
    'No tools, external access, or file operations. Use only the provided material. Return the requested content directly.\n' +
    system + '\n\n' + input
  await beforeSend?.(payload,signal)
  signal.throwIfAborted()
  const parent = join(directory, 'cloud-tmp')
  await mkdir(parent, { recursive: true })
  const cwd = await mkdtemp(join(parent, 'text-'))
  const env=clientEnvironment(runtime,id,prefix)
  const args = id==='account-buddy'
    ? ['-p','--output-format','text','--input-format','text','--tools','','--strict-mcp-config','--no-session-persistence','--max-turns','1']
    : id==='account-dsh'
    ? ['--profile','headless','--permission-mode','read-only','--approval-policy','never','-']
    : [
    'exec',
    '--ephemeral',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '--json',
    '--color',
    'never',
    '-c',
    'model_reasoning_effort="low"',
    '-c',
    'web_search="disabled"',
    '-c',
    'project_doc_max_bytes=0',
  ]
  for (const f of [
    'apps',
    'shell_tool',
    'unified_exec',
    'plugins',
    'memories',
    'multi_agent',
  ])
    if (id==='account-cloud') args.push('--disable', f)
  let job
  try {
    if(photo){
      const name='attachment.'+photo.kind
      await writeFile(join(cwd,name),image,{flag:'wx',mode:0o600})
      args.push('--image',name,'--')
    }
    if(id==='account-cloud') args.push('-')
    signal.throwIfAborted()
    job = ownedProcess(file, [...prefix,...args], {
      cwd,env,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe'],
    })
  } catch (error) {
    await rm(cwd,{recursive:true,force:true})
    throw error
  }
  let result='', errors='', expired, closing, overflow=false, received=false, idle
  let pending='',unexpected=false
  const stop=()=>{closing??=stopTree(job.child)}
  // React on the first complete event. Never wait for turn.completed before
  // noticing that a text-only client has started a tool operation.
  function inspectLine(line) {
    if (!line.trim()) return
    let event
    try { event=JSON.parse(line) } catch { return }
    if (/^item\.(started|updated|completed)$/.test(event?.type) &&
        ['command_execution','file_change','mcp_tool_call','web_search','collab_tool_call','dynamic_tool_call']
          .includes(event.item?.type)) {
      unexpected=true
      stop()
    }
  }
  const timeout=reason=>{expired=reason;stop()}
  const total=setTimeout(()=>timeout('客户端请求总时长已达上限。'),totalMs)
  const first=setTimeout(()=>timeout('等待客户端首个响应超时。'),firstMs)
  const progress=()=>{
    if (received) {idle.refresh();return}
    received=true
    clearTimeout(first)
    report({type:'agent:notice',text:'客户端正在处理，可随时停止。'})
    idle=setTimeout(()=>timeout('客户端输出已中断。'),idleMs)
  }
  signal.addEventListener('abort', stop, { once: true })
  try {
    job.child.stdin.on('error', () => {})
    job.child.stdin.end(payload)
    job.child.stdout.setEncoding('utf8').on('data', (c) => {
      progress()
      if (result.length+c.length>2e6) {overflow=true;stop();return}
      result+=c
      if (id==='account-cloud') {
        const events=(pending+c).split('\n')
        pending=events.pop()
        for (const line of events) inspectLine(line)
      }
    })
    job.child.stderr.setEncoding('utf8').on('data', (c) => {
      if (received && c.trim()) idle.refresh()
      errors = (errors + c).slice(-3000)
    })
    const status = await job.finished
    signal.throwIfAborted()
    if (pending) inspectLine(pending)
    if (unexpected) throw Error('云协作返回了额外操作，已丢弃。')
    if (expired) throw Error(clientNames[id]+' · '+expired)
    if (overflow) throw Error('客户端输出超出安全上限，已停止。')
    if (id!=='account-cloud') {
      if (status.code !== 0 || !result.trim() || result.length>2e6)
        throw failedClient(id,errors+' '+result.slice(-2000))
      report({type:'agent:cache',status:'unsupported'})
      return result.trim()
    }
    let answer = '',
      ok = false,
      error = ''
    for (const line of result.split('\n')) {
      let e
      try {
        e = JSON.parse(line)
        if (!e || typeof e!=='object') continue
      } catch {
        continue
      }
      if (e.type === 'item.completed' && e.item?.type === 'agent_message')
        answer = typeof e.item.text==='string' ? e.item.text : ''
      if (e.type === 'turn.completed') {
        ok = true
        const hits=e.usage?.cached_input_tokens
        report(Number.isSafeInteger(hits) && hits>=0 && hits<=e.usage.input_tokens ?
          {type:'agent:cache',status:hits?'hit':'miss',matched_tokens:hits,prompt_tokens:e.usage.input_tokens} :
          {type:'agent:cache',status:'unknown'})
        report({
          type: 'agent:usage',
          input: e.usage?.input_tokens,
          output: e.usage?.output_tokens,
          cached: e.usage?.cached_input_tokens,
        })
      }
      if (e.type === 'turn.failed') error = e.error?.message ?? 'failed'
    }
    if (status.code !== 0 || !ok || error || !answer.trim()) throw failedClient(id,errors+' '+error)
    return answer.trim()
  } finally {
    signal.removeEventListener('abort', stop)
    clearTimeout(first)
    clearTimeout(idle)
    clearTimeout(total)
    if (closing) await closing
    report({type:'agent:notice',text:''})
    await rm(cwd,{recursive:true,force:true,maxRetries:3}).catch(()=>{
      report({type:'agent:notice',text:'客户端临时文件清理失败。'})
    })
  }
}
