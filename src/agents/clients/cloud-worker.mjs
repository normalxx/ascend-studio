import { platform } from '../../platform/index.mjs'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { ownedProcess } from '../../core/process.mjs'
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
    installed:Boolean(clientProgram(runtime,id)), custom:picked.has(id),
  }))
  scan = { runtime, rows, expires: Date.now() + 10000 }
  return rows
}
export function accountLane(id='account-cloud') {
  if (!Object.hasOwn(clientNames,id)) throw Error('不支持的客户端。')
  return {id,local:false,account:true,model:clientNames[id],protocol:'account',
    context:32768,max:4096,preference:'code'}
}
export async function cloudText({
  runtime,
  id='account-cloud',
  directory,
  signal,
  system,
  input,
  report,
}) {
  signal.throwIfAborted()
  const program = clientProgram(runtime,id)
  if (!program) throw Error(clientNames[id] + ' · 未找到命令行客户端，请先安装并登录。')
  const [file,...prefix] = program
  const parent = join(directory, 'cloud-tmp')
  await mkdir(parent, { recursive: true })
  const cwd = await mkdtemp(join(parent, 'text-'))
  const env = runtimeEnv(runtime)
  for (const key of Object.keys(env))
    if (/^CODEX_|^OPENAI_|^OTEL_|^RUST_LOG/i.test(key)) delete env[key]
  // WorkBuddy Desktop ships only the light bundle. Its launcher can answer
  // --version without loading it, but print mode otherwise tries missing files.
  if (id === 'account-buddy' && prefix.length &&
      existsSync(join(dirname(prefix[0]), '../dist/codebuddy-lite-wb.mjs')))
    env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = '1'
  if (id==='account-dsh') {
    if(process.env.DSH_HOME) env.DSH_HOME=process.env.DSH_HOME
    if(process.env.DEEPSEEK_API_KEY) env.DEEPSEEK_API_KEY=process.env.DEEPSEEK_API_KEY
  }
  if (id==='account-cloud' && process.env.CODEX_HOME) env.CODEX_HOME=process.env.CODEX_HOME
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
  if(id==='account-cloud') args.push('-')
  const job = ownedProcess(file, [...prefix,...args], {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let result = '',
    errors = '',
    expired = false
  const stop = () => job.child.kill()
  const timer = setTimeout(() => {
    expired = true
    stop()
  }, 180000)
  signal.addEventListener('abort', stop, { once: true })
  try {
    job.child.stdin.on('error', () => {})
    job.child.stdin.end(
      'Text generation only. No tools, external access, or file operations. Use only the provided material. Return the requested content directly.\n' +
        system +
        '\n\n' +
        input,
    )
    job.child.stdout.setEncoding('utf8').on('data', (c) => {
      result += c
      if (result.length > 2e6) stop()
    })
    job.child.stderr.setEncoding('utf8').on('data', (c) => {
      errors = (errors + c).slice(-3000)
    })
    const status = await job.finished
    signal.throwIfAborted()
    if (expired) throw Error(clientNames[id]+' · 客户端请求超时。')
    if (id!=='account-cloud') {
      if (status.code !== 0 || !result.trim() || result.length>2e6)
        throw Error(clientNames[id]+' · 请检查客户端版本、登录和模型配置。')
      return result.trim()
    }
    let answer = '',
      ok = false,
      error = ''
    for (const line of result.split('\n')) {
      let e
      try {
        e = JSON.parse(line)
      } catch {
        continue
      }
      if (e.type === 'item.completed' && e.item?.type === 'agent_message')
        answer = e.item.text
      if (
        e.type === 'item.completed' &&
        [
          'command_execution',
          'file_change',
          'mcp_tool_call',
          'web_search',
          'collab_tool_call',
        ].includes(e.item?.type)
      )
        throw Error('云协作返回了额外操作，已丢弃。')
      if (e.type === 'turn.completed') {
        ok = true
        report({
          type: 'agent:usage',
          input: e.usage?.input_tokens,
          output: e.usage?.output_tokens,
          cached: e.usage?.cached_input_tokens,
        })
      }
      if (e.type === 'turn.failed') error = e.error?.message ?? 'failed'
    }
    if (status.code !== 0 || !ok || !answer.trim()) {
      const issue = expired
        ? '超时'
        : /401|login|authentic|sign.in/i.test(errors + error)
          ? '需要登录 Codex'
          : /quota|rate limit|usage limit/i.test(error)
            ? '可用额度不足'
            : '请求失败，请检查连接与登录状态'
      throw Error('Codex 云端 · ' + issue)
    }
    return answer.trim()
  } finally {
    signal.removeEventListener('abort', stop)
    clearTimeout(timer)
    await rm(cwd, { recursive: true, force: true }).catch(() => {})
  }
}
