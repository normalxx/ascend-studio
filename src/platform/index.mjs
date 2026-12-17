import * as windows from './windows/index.mjs'

// Only register platforms with a working runtime. Do not silently select
// Windows executables when this source tree is opened on another OS.
export function platformFor(os, arch) {
  if (os === 'win32' && arch === 'x64') return windows
  throw new Error('Unsupported platform: ' + os + '/' + arch + '. Use Windows x64.')
}

export const platform = platformFor(process.platform, process.arch)
