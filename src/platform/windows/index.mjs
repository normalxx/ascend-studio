import { isAbsolute, join } from 'node:path'
import { existsSync } from 'node:fs'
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

// Only explicit paths, system PATH entries and known runtime/npm locations.
// No shell evaluation or working-directory lookup.
export function clientProgram(runtime, cli, script, env = process.env) {
  const dirs = (env.PATH || '').split(';').filter(p => isAbsolute(p))
  const candidates = [
    env['ASCEND_' + cli.toUpperCase() + '_PATH'],
    ...dirs.map(p => join(p, executable(cli))),
    env.APPDATA && join(env.APPDATA, 'npm/node_modules', script),
    cli === 'codex' && join(runtime, 'codex/bin/codex.exe'),
    cli === 'dsh' && join(runtime, 'dsh/node_modules', script),
  ]
  const file = candidates.find(f => f && isAbsolute(f) && existsSync(f) && !/\.(cmd|ps1|bat)$/i.test(f))
  if (!file) return null
  return /\.exe$/i.test(file) ? [file] : [nodePath(runtime), file]
}

export const mtpConverter = runtime => join(runtime,'ascend','cuda','engines','infflow','ascend-mtp.exe')
export const qwen4Host = runtime => join(runtime,'ascend','cuda','qwen4','ascend-qwen4.exe')
