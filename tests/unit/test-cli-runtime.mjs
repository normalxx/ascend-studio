import assert from 'node:assert/strict'
import {resolve} from 'node:path'
import {cliRuntime} from '../../src/platform/cli-runtime.mjs'
import {platform} from '../../src/platform/index.mjs'

for(const dir of ['resources','Resources']){
  const root=resolve('Ascend Studio',dir,'app')
  const runtime=resolve(root,'../runtime')
  const packaged=platform.nodePath(runtime)
  assert.equal(cliRuntime(root,packaged),runtime)
  assert.equal(cliRuntime(root,platform.nodePath(resolve('untrusted'))),resolve(root,'runtime'))
  assert.equal(cliRuntime(resolve(root,'../src'),packaged),resolve(root,'../src/runtime'))
}
assert.equal(cliRuntime(resolve('source'),process.execPath),resolve('source/runtime'))
console.log('PASS source and bundled CLI runtime resolution')
