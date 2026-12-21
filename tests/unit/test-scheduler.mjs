import { platform } from '../../src/platform/index.mjs'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'

import {failureEvidence} from '../../src/agents/collaboration/integration.mjs'
import {pathToFileURL} from 'node:url'

const sandbox=join(tmpdir(),'failedcase')
const fail=failureEvidence('not ok 1 - accepts omitted values\r\n  location: '+sandbox+'/sum.test.mjs:4:1\n'+
  '  error: incorrect default\n  expected: 1\n  actual: 0\n  stack: |\n  at '+pathToFileURL(sandbox).href+
  '/sum.mjs\n  ...\n'+('ok 2 - passed\n'.repeat(1300)),sandbox)
assert.match(fail,/omitted values[\s\S]*incorrect default[\s\S]*actual: 0/)
assert.ok(!fail.includes(sandbox) && !fail.includes('passed'))
const escaped=sandbox.replaceAll('\\','\\\\')
assert.ok(!failureEvidence('not ok 3 - name\n  location: '+escaped+'/check.mjs\n  actual: 1\n',sandbox).includes(escaped))
const pythonFailure=failureEvidence('FAIL: test_result\n----------\nTraceback (most recent call last):\nAssertionError: 0 != 1\nRan 12 tests in 0.02s',sandbox)
assert.match(pythonFailure,/test_result[\s\S]*AssertionError: 0 != 1/)
assert.equal(failureEvidence('SyntaxError: unexpected end',sandbox),'SyntaxError: unexpected end')

const venv = platform.pythonPath('runtime')
const python = existsSync(venv) ? venv : platform.pythonName
const tasks = [
  {id:'csv', path:'import.py', goal:'parse inventory CSV', deps:[]},
  {id:'db', path:'db.py', goal:'create stock table', deps:[]},
  {id:'run', path:'report.py', goal:'import records and show low stock', deps:['csv','db']},
]
function schedule(tasks) {
  const input = JSON.stringify({
    op:'schedule', tasks, stats:join(tmpdir(),randomUUID()+'.json'),
    models:[{id:'a',key:'first',local:true},{id:'b',key:'second',local:false}]
  })
  const p = spawnSync(python,['-I','-B','src/agents/collaboration/collab.py'],{input,encoding:'utf8'})
  assert.equal(p.status,0,p.stderr)
  return JSON.parse(p.stdout)
}
const reply = schedule(tasks)
assert.ok(!reply.error,reply.error)
assert.deepEqual(reply.value.waves.map(w=>w.sort()),[['csv','db'],['run']])
assert.ok(reply.value.pairs['a+b'])
const cyclic = structuredClone(tasks)
cyclic[0].deps = ['run']
assert.ok(schedule(cyclic).error)
console.log('PASS independent tasks, dependent merge and cyclic task rejection')
