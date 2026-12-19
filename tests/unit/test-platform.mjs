import assert from 'node:assert/strict'
import { join } from 'node:path'
import { platform, platformFor } from '../../src/platform/index.mjs'

const runtime = 'runtime'
const windows = platformFor('win32', 'x64')
const mac = platformFor('darwin', 'arm64')
assert.equal(platform, process.platform === 'darwin' ? mac : windows)
assert.throws(() => platformFor('darwin', 'x64'), /Unsupported platform/)
assert.equal(mac.defaultBrowser, 'chrome')
assert.equal(mac.nodePath(runtime), join(runtime, 'node/bin/node'))
assert.equal(mac.pythonPath(runtime), join(runtime, 'python/bin/python'))
assert.equal(mac.managedInference,true)
assert.deepEqual(mac.backends,['metal'])
assert.deepEqual((await mac.devices(join(runtime,'missing-runtime'))).map(d=>[d.backend,d.installed,d.names]),
  [['metal',false,[]]])
assert.notEqual(mac.modelPathKey('A.gguf'), mac.modelPathKey('a.gguf'))
assert.equal(mac.dataDirectory('dev', {isPackaged:false}), join('dev', 'Ascend-data'))
assert.equal(mac.dataDirectory('app', {isPackaged:true, getPath:()=> 'support'}), join('support','Ascend Studio'))
assert.equal(windows.managedInference, true)
assert.throws(() => platformFor('win32', 'arm64'), /Unsupported platform/)
assert.deepEqual(windows.backends, ['cuda', 'vulkan'])
for (const backend of windows.backends) {
  assert.equal(windows.serverPath(runtime, backend), join(runtime, 'ascend', backend, 'ascend-server.exe'))
}
assert.throws(() => windows.serverPath(runtime, '../other'), /Unsupported GPU backend/)
assert.equal(windows.nodePath(runtime), join(runtime, 'node', 'node.exe'))
assert.equal(windows.pythonPath(runtime), join(runtime, 'python', 'Scripts', 'python.exe'))
assert.equal(windows.modelPathKey('C:/Foo/Model.gguf'), windows.modelPathKey('c:\\foo\\model.gguf'))
assert.equal(windows.isAgentPath('relative.exe'), false)
assert.equal(windows.isAgentPath('C:/bin/tool.cmd'), false)
assert.equal(windows.isAgentPath('C:/bin/tool.exe'), true)
assert.equal(windows.clientProgram(runtime, 'demo', 'demo.js', {PATH: '.'}), null)
console.log('PASS platform selection, backend paths and executable boundaries')
