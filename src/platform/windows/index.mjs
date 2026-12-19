import { isAbsolute, join } from 'node:path'
import { existsSync, readdirSync, statSync } from 'node:fs'
export { trackNativeLogs } from './diagnostics.mjs'
export { devices, serverPath, backends, cudaMemory } from './gpu.mjs'

export const managedInference = true
export const windowsIntegrations = true
export const dataDirectory = home => join(home, 'Ascend-data')
export const defaultBrowser = 'msedge'
export const nodeName = 'node.exe'
export const pythonName = 'python'
export const pythonBin = 'Scripts/python.exe'
export const nodePath = runtime => join(runtime, 'node', nodeName)
export const npmRoot = runtime => join(runtime, 'node/node_modules/npm')
export const pythonPath = runtime => {
  const bundled = join(runtime, 'python', 'python.exe')
  return existsSync(bundled) ? bundled : join(runtime, 'python', pythonBin)
}
export const executable = name => name + '.exe'
export const agentFilters = [{ name: 'Agent', extensions: ['exe'] }]
export const isAgentPath = file => typeof file === 'string' && /^[A-Za-z]:[\\/].+\.exe$/i.test(file)

export function setTitleOverlay(window, overlay) {
  window.setTitleBarOverlay(overlay)
}

export const modelPathKey = path => path.replaceAll('/', '\\').toLowerCase()

export function windowOptions(overlay) {
  return { titleBarStyle: 'hidden', titleBarOverlay: overlay }
}

// Enumerate only the vendors' version directories. Ignore updater stubs and
// partially installed releases. A PATH shim must never be passed to a shell.
function versions(root, pattern, recent = false) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(e => e.isDirectory() && pattern.test(e.name))
      .map(e => join(root, e.name))
      .sort((a,b) => recent
        ? (statSync(b,{throwIfNoEntry:false})?.mtimeMs ?? 0) -
          (statSync(a,{throwIfNoEntry:false})?.mtimeMs ?? 0)
        : b.localeCompare(a, 'en', {numeric:true}))
  } catch { return [] }
}

const absolute = path => path && isAbsolute(path) && !/^[/\\]{2}/.test(path)
function program(runtime, file, cli) {
  if (!absolute(file)) return null
  try {
    if (!statSync(file).isFile()) return null
    if (/\.exe$/i.test(file)) return [file]
    if (/\.[cm]?js$/i.test(file) || (cli === 'codebuddy' && /[/\\]bin[/\\]codebuddy$/i.test(file)))
      return [nodePath(runtime), file]
  } catch { /* Missing or inaccessible installation. */ }
  return null
}

export function clientProgram(runtime, cli, script, env = process.env) {
  const custom = env['ASCEND_' + cli.toUpperCase() + '_PATH']
  if (custom) return program(runtime, custom, cli)
  const dirs = (env.PATH ?? env.Path ?? '').split(';')
    .map(p => p.trim().replace(/^"(.*)"$/, '$1'))
    .filter(p => absolute(p) && !p.split(/[\\/]/).some(s => s.toLowerCase() === 'node_modules'))
  const home = env.USERPROFILE, local = env.LOCALAPPDATA
  const inDir = (root,...rest) => absolute(root) && join(root,...rest)
  const prefixes = new Set([
    env.npm_config_prefix, env.NPM_CONFIG_PREFIX, inDir(env.APPDATA,'npm'),
    inDir(home,'.npm-global'), inDir(local,'npm'), ...dirs,
  ].filter(absolute))
  const candidates = [
    ...dirs.map(d => join(d, executable(cli))),
    ...[home && inDir(home,'.local/bin'), inDir(home,'.bun/bin'),
      inDir(home,'scoop/shims'), inDir(local,'Microsoft/WinGet/Links'),
      inDir(local,'pnpm'), cli === 'dsh' && inDir(home,'.dsh/bin')]
      .filter(Boolean).map(d => join(d, executable(cli))),
    ...[...prefixes].map(d => join(d,'node_modules',script)),
  ]
  if (cli === 'codex') {
    if (absolute(local)) {
      const bin = join(local,'OpenAI/Codex/bin')
      candidates.push(join(bin,'codex.exe'),
        ...versions(bin,/^[a-f0-9]{8,64}$/i,true).map(d => join(d,'codex.exe')))
    }
    candidates.push(join(runtime,'codex/bin/codex.exe'))
  } else if (cli === 'codebuddy') {
    for (const base of [inDir(local,'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']].filter(absolute)) {
      const app = join(base,'WorkBuddy')
      const unpacked = 'resources/app.asar.unpacked/cli/bin/codebuddy'
      candidates.push(...versions(join(app,'versions'),/^\d+(\.\d+){1,3}$/)
        .map(d => join(d,unpacked)), join(app,unpacked))
    }
  } else if (cli === 'dsh') candidates.push(join(runtime,'dsh/node_modules',script))
  for (const file of candidates) {
    const result = program(runtime, file, cli)
    if (result) return result
  }
  return null
}

export const mtpConverter = runtime => join(runtime,'ascend','cuda','engines','infflow','ascend-mtp.exe')
export const qwen4Host = runtime => join(runtime,'ascend','cuda','qwen4','ascend-qwen4.exe')
