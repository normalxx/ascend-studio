import { platform } from '../../src/platform/index.mjs'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'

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
