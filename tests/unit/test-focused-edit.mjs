import assert from 'node:assert/strict'
import {editTarget,focusedEdit} from '../../src/core/focused-edit.mjs'

const specific='修复 src/invoice.mjs 的 amount 函数，直接修改这一处，保留其余内容。重新读取核对结果。'
assert.equal(editTarget(specific),'src/invoice.mjs')
assert.equal(editTarget(specific.replace('修复 ', '修复')),'src/invoice.mjs')
assert.equal(editTarget('Fix only this file, src/orders.test.ts. Leave the rest unchanged.'),'src/orders.test.ts')
assert.equal(editTarget('Patch the total in bills.py with one exact replacement.'),'bills.py')
for(const q of ['只读。'+specific,'不要调用工具。'+specific,specific+'再修复 src/tax.js。',
  specific+'之后运行测试',specific+'然后新建文件','Review one file in bills.py',
  'Edit only this file ../secret.py','Fix only this file /home/util.rs',
  'Fix only this file Z:\\data\\orders.py','Fix only this file https://invalid.test/path/a.ts',
  'Fix only this file .env','Fix only this file demo.html','Fix only this file app.js and run git status',
  'Fix only this file app.js and edit other.js','Only explain how to fix only this file app.js'])
  assert.equal(editTarget(q),undefined,q)

const events=[],path='x.js'
const edit=focusedEdit(path,false,e=>events.push(e))
const named=(name,target=path)=>({name,arguments:{path:target}})
const write=named('replace_text')
assert.throws(()=>edit.validate([write]))
assert.throws(()=>edit.validate([named('read_file'),named('read_file','y.js')]))
edit.inspect('initial')
assert.throws(()=>edit.validate([write,write]))
assert.throws(()=>edit.validate([write,named('read_file')]))
assert.throws(()=>edit.validate([named('write_file')]))
edit.validate([write])
assert.throws(()=>edit.check('changed'))
edit.check('initial')
edit.lock()
assert.throws(()=>edit.validate([write]))
await assert.rejects(edit.verify({id:'change'},'new',async()=>'external'))
assert.equal(edit.complete,false)
assert.equal(events.at(-1).status,'failed')
console.log('PASS one-file scope, atomic batches, stale input, duplicate edits and failed readback')
