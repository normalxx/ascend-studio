import { isAbsolute, join } from 'node:path'
import {
  accessSync, closeSync, constants, existsSync, openSync, readSync, realpathSync, statSync,
} from 'node:fs'

import {probeGraph} from '../graph.mjs'

export const managedInference = true
export const windowsIntegrations = false
export const defaultBrowser = 'chrome'
export const pythonName = 'python3.12'
export const nodePath = runtime => join(runtime, 'node/bin/node')
export const npmRoot = runtime => join(runtime, 'node/lib/node_modules/npm')
export const pythonPath = runtime => join(runtime, 'python/bin/python')
export const executable = name => name
export const modelPathKey = path => path
export const backends = Object.freeze(['metal'])
export async function devices(runtime) {
  const probe = await probeGraph(runtime,'metal')
  return [{backend:'metal',...probe,names:probe.adapters.map(d=>d.description)}]
}
export const dataDirectory = (home, app) => app.isPackaged
  ? join(app.getPath('appData'), 'Ascend Studio')
  : join(home, 'Ascend-data')

// Use the native frame so traffic lights never overlap the sidebar.
export const windowOptions = () => ({ titleBarStyle: 'default' })
export function setTitleOverlay() {}

export function clientProgram(runtime, cli, script, env = process.env) {
  const custom = env['ASCEND_' + cli.toUpperCase() + '_PATH']
  const dirs = new Set([...(env.PATH || '').split(':'), '/opt/homebrew/bin', '/usr/local/bin'])
  const programs = [...dirs].filter(p => isAbsolute(p) && !p.split('/').includes('node_modules'))
    .map(p => join(p, cli))
  return macClient(runtime, custom ? [custom] : programs)
}

// macOS clients can be native binaries or npm symlinks. Don't invoke shell shims.
function macClient(runtime, candidates) {
  const node = nodePath(runtime)
  for (const path of candidates) {
    if (!path || !isAbsolute(path) || !existsSync(path)) continue
    let fd
    try {
      const file = realpathSync(path)
      if (!statSync(file).isFile()) continue
      if (/\.[cm]?js$/i.test(file)) return [node, file]
      accessSync(file, constants.X_OK)
      fd = openSync(file, 'r')
      const header = Buffer.alloc(128)
      readSync(fd, header)
      if (/^#!\s*(?:\/usr\/bin\/env\s+node|\/\S*\/node)\s/.test(header.toString()))
        return [node, file]
      // 64-bit Mach-O or universal executable.
      if ([0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(header.readUInt32BE())) return [file]
    } catch {
      // Skip broken links and inaccessible clients.
    } finally {
      if (fd !== undefined) closeSync(fd)
    }
  }
  return null
}
