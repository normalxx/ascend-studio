import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'

const directory = new URL('../runtime/semantic/', import.meta.url)
const rows = readFileSync(new URL('SHA256SUMS', directory), 'utf8').trim().split(/\r?\n/)
assert.equal(rows.length,4)
for (const row of rows) {
  const [,sha,file] = row.match(/^([a-f0-9]{64})  ([\w.-]+)$/)
  const data = readFileSync(new URL('model/'+file,directory))
  assert.equal(createHash('sha256').update(data).digest('hex'),sha,file)
}
console.log('PASS all four semantic model files')
