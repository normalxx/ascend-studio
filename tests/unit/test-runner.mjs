import assert from 'node:assert/strict'
import {optionsFor} from '../../src/agents/runner-options.mjs'
import {terminal} from '../../src/agents/runner-io.mjs'

const local=['--workspace','.','--gguf','model.gguf','--prompt','hello']

const checkOnly=['--workspace','.','--allow-checks','--access','ask','--stdio']
assert.equal(optionsFor(checkOnly).checks,true)
assert.equal(optionsFor(local).checks,false)
assert.equal(optionsFor([...local,'--allow-checks','--access','ask']).checks,true)
for(const flags of [['--backend','cuda'],['--api','http://127.0.0.1:9000','--model','api'],
  ['--gguf','model.gguf','--session','work'],['--allow-remote'],['--steps','4'],
  ['--mode','research'],['--protocol','chat'],['--key-env','TOKEN'],['--gguf','']])
  assert.throws(()=>optionsFor([...checkOnly,...flags]))
for(const access of ['read','workspace'])
  assert.throws(()=>optionsFor(checkOnly.map(x=>x==='ask'?access:x)))

const api=['--workspace','.','--api','http://127.0.0.1:11223','--model','abc','--stdio']
assert.equal(optionsFor(local).access,'read')
assert.equal(optionsFor(api).remote,false)
assert.equal(optionsFor([...local,'--context','131072','--max-output','65536']).max,65536)
assert.equal(optionsFor([...api,'--steps','48']).budget,48)
for(const flags of [
  ['--access','execute'],['--mode','skip'],['--prompt','duplicate'],['--stdio'],
  ['--context','1024'],['--max-output','8192'],['--steps','49'],['--max-output','1e4'],
  ['--api','https://invalid.test'],['--key-env','X'],['--allow-remote'],
  ['--device','CUDA0'],['--backend','cuda','--device',' '],['--backend','../backend'],['--timeout','-1'],['--access','ask','--access','workspace'],
])assert.throws(()=>optionsFor([...local,...flags]))
for(const flags of [
  ['--gguf','file'],['--backend','cpu'],['--device','CPU'],['--key-env','BAD-NAME'],
  ['--json'],['--prompt','a'],['--undo','fake'],['--secret','dummy'],
])assert.throws(()=>optionsFor([...api,...flags]))
assert.throws(()=>optionsFor(['--workspace','.','--undo','f'.repeat(36)]))
assert.equal(terminal('ok\x1b[2J\rbar\u202efoo\u2066\u0000'),'okbarfoo')
assert.throws(()=>optionsFor(['--secret','private-value']),e=>!e.message.includes('private-value'))
console.log('PASS runner modes, mutually exclusive providers, input bounds and terminal controls')
