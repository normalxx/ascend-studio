import assert from 'node:assert/strict'
import { filePrompt } from '../../src/core/file-references.mjs'
import { editQueue } from '../../src/agents/followups.mjs'

const files = [{name:'folder/a.txt',text:'first\nline two'},{name:'b.md',text:'# second'}]
assert.equal(filePrompt('  plain  '), 'plain')
assert.match(filePrompt('',files), /<folder\/a.txt>\nfirst\nline two.*<b.md>\n# second/s)
assert.throws(() => filePrompt('x', [{name:'a',text:42}]))
assert.throws(() => filePrompt('x', [{name:'a\nb',text:'x'}]))
assert.throws(() => filePrompt('x'.repeat(199990), files))

const session = {}
const active = {session,message:{id:'first'}}
const add = (text,files) => editQueue(session,{action:'add',turn:'first',text,files},active)
add('question',files)
const key = session.queue[0].id
editQueue(session,{action:'edit',key,text:'edited'},active)
assert.match(filePrompt(session.queue[0].text,session.queue[0].files),/^edited.*first.*second/s)
assert.throws(() => add('x'.repeat(199990)),/队列已满/)
assert.throws(() => editQueue(session,{action:'edit',key,text:'x'.repeat(199990)},active))
assert.equal(session.queue[0].text,'edited')
add('',files)
assert.deepEqual(session.queue[1].files,files)
assert.throws(() => add('  ',[]))
console.log('PASS file snapshots, queue edits and combined prompt limits')
