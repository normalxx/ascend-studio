import assert from 'node:assert/strict'
import { filePrompt } from '../../src/core/file-references.mjs'
import { editQueue } from '../../src/agents/followups.mjs'
import { TextAttachments } from '../../src/desktop/text-attachments.mjs'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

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

const workspace = await mkdtemp(join(tmpdir(), 'studio-attachments-'))
try {
  const owner = {id:'one',workspace}
  const attachments = new TextAttachments()
  const path = join(workspace,'large.txt')
  const data = 'a'.repeat(8191) + '📎测试'.repeat(12000)
  await writeFile(path,data)
  const first = await attachments.workspace(owner,'large.txt')
  const parts = [first.text]
  for (let page=2; page<=first.pages; page++)
    parts.push((await attachments.page(owner,first.token,page)).text)
  assert.equal(parts.join(''),data)
  assert.equal((await attachments.workspace(owner,'large.txt',true)).text,data)
  await assert.rejects(attachments.workspace(owner,'../private.txt'))
  await assert.rejects(attachments.page({...owner,id:'other'},first.token,1))
  await assert.rejects(attachments.page(owner,first.token,0))
  await writeFile(path,'changed')
  await assert.rejects(attachments.page(owner,first.token,1))
  await writeFile(path,Buffer.from([0,1,2]))
  await assert.rejects(attachments.pick(owner,path),/UTF-8/)

  const limit = 100 * 1024 * 1024
  const handle = await open(path,'w')
  try {
    const block = Buffer.alloc(1024 * 1024,0x61)
    for(let i=0;i<100;i++)await handle.writeFile(block)
  } finally { await handle.close() }
  const atLimit = await attachments.pick(owner,path)
  assert.equal(atLimit.size,limit)
  assert.equal(atLimit.text.length,8192)
  assert.ok(JSON.stringify(atLimit).length < 9000 && !JSON.stringify(atLimit).includes(workspace))
  const last = await attachments.page(owner,atLimit.token,atLimit.pages)
  assert.equal(last.text,'a'.repeat(8192))
  assert.equal((await attachments.workspace(owner,'large.txt')).size,limit)
  await writeFile(path,'b',{flag:'a'})
  await assert.rejects(attachments.pick(owner,path),/100 MB/)
  await assert.rejects(attachments.workspace(owner,'large.txt'),/100 MB/)
  console.log('PASS UTF-8 page boundaries, session isolation, 100 MiB accepted, one extra byte refused')
} finally { await rm(workspace,{recursive:true,force:true}) }
