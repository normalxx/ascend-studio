import assert from 'node:assert/strict'
import {fileReads,inspectRead} from '../../src/core/file-reads.mjs'
import {estimate} from '../../src/core/context.mjs'
import {validReadRange} from '../../src/tools/arguments.mjs'

const path='src/notes 1.txt'
function collect(source,range={},budget=160) {
  const reads=fileReads(),parts=[]
  let args={path,...range}
  for(let i=0;i<48;i++){
    const {text,chunk,reference:r}=reads.read(args,source,budget)
    assert.ok(estimate(JSON.stringify(text))<=budget)
    assert.equal(r.start,source.slice(0,r.from).split('\n').length)
    assert.equal(r.last,r.start+source.slice(r.from,r.to).replace(/\n$/,'').split('\n').length-1)
    assert.equal(r.continued,i>0)
    assert.equal(r.total,source.split('\n').length)
    const page=source.slice(r.from,r.to)
    assert.ok(page.isWellFormed())
    assert.ok(text.endsWith(page))
    assert.equal(page.endsWith('\r')&&source[r.to]==='\n',false)
    parts.push(page)
    if(!r.partial){
      assert.equal(chunk,page)
      return parts.join('')
    }
    assert.ok(page.length)
    assert.match(text,/^\[Partial\..*cursor=\d+ only\..*\]\n/)
    const cursor=Number(text.match(/cursor=(\d+)/)[1])
    assert.equal(cursor,i+1)
    assert.deepEqual(reads.read(args,source,budget),{text,chunk,reference:r})
    args={path,cursor}
  }
  assert.fail('No progress within turn')
}
for(const line of ['ASCII source','🌐 数据行🌙📌','a'.repeat(1600),'\\ "\t\t'.repeat(20)]){
  const source=(line+'\r\n').repeat(line.length>500?3:16)+'finish🌐\n'
  assert.equal(collect(source),source)
  assert.equal(collect(source,{start:2,end:2}),line)
}
for(const sample of ['','\n','a\n\n\nb','\r\n'.repeat(56),'a'.repeat(477)+'\r\nZ','文📎'.repeat(431)])
  assert.equal(collect(sample),sample)
assert.equal(collect('α\nβ\nγ\nδ\n',{start:2,end:3}),'β\nγ')
assert.equal(collect('1\n2\n3',{start:2,end:700}),'2\n3')
const reads=fileReads(),source='visible\n'+'📎'.repeat(400)
const {reference:r}=reads.read({path},source,160)
assert.ok(r.partial)
assert.deepEqual(inspectRead(source,r),{text:source,from:0,to:8})
assert.deepEqual(inspectRead('new',r),{changed:true})
assert.throws(()=>inspectRead(source,{...r,to:9999}),/范围/)
assert.ok(reads.accepts({path,cursor:1}))
assert.ok(!fileReads().accepts({path,cursor:1}))
assert.ok(!reads.accepts({path:'other',cursor:1}))
assert.throws(()=>reads.read({path,cursor:1},source+'!',160),/已变化/)
assert.throws(()=>reads.read({path,start:3},source,160),/起始行/)
assert.ok(reads.accepts({path,start:1,cursor:1}))
assert.ok(!reads.accepts({path,start:2,cursor:1}))
assert.ok(!reads.accepts({path,end:9,cursor:1}))
const bounded=fileReads()
bounded.read({path,start:1,end:2},source,160)
assert.ok(bounded.accepts({path,cursor:1,start:1,end:2}))
assert.ok(!bounded.accepts({path,cursor:1,start:1,end:3}))
assert.ok(!bounded.accepts({path,cursor:1,start:2,end:2}))
for(const args of [{start:0,cursor:1},{end:-1,cursor:1},...[0,49,-1,2.5,'1',null].map(cursor=>({cursor}))]){
  assert.equal(validReadRange(args),false)
  assert.throws(()=>reads.read({path,...args},source,160),/范围/)
}
const masked='email = tester@example.org\nselected\nlast'
const ref=reads.read({path,start:2,end:2},masked,160).reference
const shown=inspectRead(masked,ref)
assert.equal(shown.text.slice(shown.from,shown.to),'selected')
assert.ok(!shown.text.includes('@'))
const spans='password='+'A'.repeat(800)
assert.deepEqual(inspectRead(spans,reads.read({path},spans,160).reference),{redacted:true})
console.log('PASS lossless UTF-8 read pages, CRLF, dense Unicode, article bounds, stale source and redaction')
