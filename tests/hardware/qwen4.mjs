// Opt-in test against a separately installed matching Windows CUDA runtime.
// Use a dedicated persistent state folder. The test retains reusable caches.
import assert from 'node:assert/strict'
import { readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { AscendCore } from '../../src/models/engine.mjs'
import { readModelProfile } from '../../src/models/gguf.mjs'

const {ASCEND_TEST_QWEN4: modelPath, ASCEND_TEST_MTP: draftPath,
  ASCEND_TEST_CACHE: cachePath} = process.env
assert(modelPath && draftPath && cachePath, 'Set ASCEND_TEST_QWEN4, ASCEND_TEST_MTP and ASCEND_TEST_CACHE')
const state = resolve(cachePath)
const model = await readModelProfile(modelPath)
assert.equal(model.family, 'qwen4')
assert(!model.draft)
const inputs = [model.path, draftPath]
async function stamps(paths) {
  return Promise.all(paths.map(async path => {
    const {size, ino, mtimeNs} = await stat(path, {bigint:true})
    return {path, size, ino, mtimeNs}
  }))
}
const before = await stamps(inputs)
let cached
for (let pass = 1; pass <= 2; pass++) {
  const core = new AscendCore(resolve(process.env.ASCEND_TEST_RUNTIME || 'runtime'), state, () => {})
  try {
    const active = await core.start({...model, mtp:draftPath}, 'cuda', 8192)
    assert(active.mtp)
    const response = await fetch(active.endpoint + '/v1/chat/completions', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({model:'ascend-local', temperature:0, max_tokens:384,
        messages:[{role:'user',content:'Explain how a database uses a B-tree. Give one example in about 100 words.'}]}),
      signal:AbortSignal.timeout(180000),
    })
    assert(response.ok)
    const {choices,timings} = await response.json()
    assert(choices[0].message.content.trim().length > 20)
    assert(timings.draft_offered > 0 && timings.draft_accepted > 0)
    console.log({pass, generated:timings.predicted_n, decode:timings.predicted_per_second,
      offered:timings.draft_offered, accepted:timings.draft_accepted})
  } finally { await core.close() }

  const root = join(state,'cache')
  const files = await readdir(root,{recursive:true})
  assert(!files.some(p=>p.endsWith('.basalt')))
  const paths = files.filter(p=>p.endsWith('experts.ascend')).sort()
  for (const subdir of ['qwen4-nvfp4','qwen4-mtp'])
    assert(paths.some(p=>p.startsWith(subdir)), 'Missing cache in '+subdir)
  const current = await stamps(paths.map(p=>join(root,p)))
  if (cached) assert.deepEqual(current,cached,'A restart rewrote an expert cache')
  cached = current
}
assert.deepEqual(await stamps(inputs),before)
console.log('PASS Qwen4 MTP, draft acceptance and persistent expert files across restarts')
