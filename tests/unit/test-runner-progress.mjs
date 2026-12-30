import assert from 'node:assert/strict'
import {runnerProgress} from '../../src/agents/runner-progress.mjs'

const log=[]
const tracker=runnerProgress(event=>log.push(event),'provider')
const {observe,summary}=tracker
const sensitive='never-forward'
observe({type:'agent:plan',steps:[{text:sensitive,status:'completed'},{text:sensitive}]},3)
assert.deepEqual(log.at(-1),{type:'progress',phase:'plan',completed:1,total:2,atMs:3})
for(const t of [4,5,500,1001,1004])observe({type:'agent:delta',delta:sensitive},t)
assert.equal(log.length,3)
assert.ok(!JSON.stringify(log).includes(sensitive))
for(const [input,output] of [[40,20],[33,7],[-1,14],[10,'3'],[0,0]])observe({type:'agent:usage',input,output})
for(const [type,matched_tokens,prompt_tokens] of [
  ['agent:cache',0,40],['agent:cache',20,33],['agent:cache',4,2],['agent:cache',0,undefined],
  ['kv:memory',15,40],['kv:read',10,33],
])observe({type,matched_tokens,prompt_tokens})
assert.deepEqual(summary(),{promptTokens:73,matchedTokens:20,cacheReports:2,
  usage:{input:73,output:27,reports:2}})
const check=(stage,passed=3,status='completed')=>observe({type:'agent:tool',name:'run_tests',stage,
  status,args:sensitive,checks:{passed,total:5},discardedCandidate:true})
assert.equal(check('invented'),undefined)
assert.deepEqual(check('before'),{stage:'before',checks:{passed:3,total:5}})
assert.deepEqual(check('candidate',7),{stage:'candidate'})
assert.deepEqual(check('candidate',0,'failed'),{stage:'candidate',discarded:true})
check('candidate',5)
assert.equal(summary().assertions.stage,'before')
assert.deepEqual(check('before',2,'failed'),{stage:'before',checks:{passed:2,total:5}})
assert.deepEqual(check('saved',4,'failed'),{stage:'saved',checks:{passed:4,total:5}})
assert.deepEqual(summary().assertions,{stage:'before',passed:2,total:5})
check('saved',5)
assert.deepEqual(summary().assertions,{stage:'saved',passed:5,total:5})
assert.ok(!JSON.stringify(summary()).includes(sensitive))
console.log('PASS editor progress, partial cache reporting, private test inputs and durable verification stage')
