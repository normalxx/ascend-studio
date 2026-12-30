import assert from 'node:assert/strict'
import {toolLabel,failedChecks} from '../../src/ui/tool-label.mjs'
const first={name:'run_tests',stage:'before',checks:{passed:1,total:3}}
assert.equal(toolLabel(first,false),'复现问题 · 1/3 通过')
assert.equal(toolLabel(first,true),'Check original · 1/3 passed')
assert.equal(failedChecks(first),true)
assert.equal(toolLabel({...first,stage:'saved',checks:{passed:3,total:3}},true),'Retest saved file · 3/3 passed')
assert.equal(toolLabel({...first,stage:'constructor'},true),'run_tests')
assert.equal(toolLabel({name:'run_tests'},false),'run_tests')
assert.equal(toolLabel({name:'read_file'},false),'read_file')
assert.equal(toolLabel(undefined,false),undefined)
assert.equal(toolLabel({...first,checks:{passed:4,total:3}},true),'Check original')
console.log('PASS native local check labels and count validation')
