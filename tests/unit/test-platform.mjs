import assert from 'node:assert/strict'
import { join } from 'node:path'
import { platform, platformFor } from '../../src/platform/index.mjs'

const runtime = 'runtime'
const windows = platformFor('win32', 'x64')
assert.equal(platform, windows)
assert.throws(() => platformFor('darwin', 'arm64'), /Unsupported platform/)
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
