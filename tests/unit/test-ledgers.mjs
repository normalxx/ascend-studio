import assert from 'node:assert/strict'
import {ledgerTable,reconcile} from '../../src/core/ledger.mjs'
import {ledgerRequest,ledgerCSV} from '../../src/agents/ledger-task.mjs'
import {toolsFor} from '../../src/agents/unified.mjs'
import {zh,en,left,right,inputs,outputs,columns,expected} from '../fixtures/ledgers.mjs'

const sample=(a=left,b=right,c=columns)=>reconcile([ledgerTable(inputs[0],a),ledgerTable(inputs[1],b)],c)
const result=sample()
assert.deepEqual(result.counts,expected)
assert.equal(result.groups,10)
assert.equal(result.exceptions,7)
assert.equal(result.currency,'CNY')
assert.deepEqual(result.sources.map(s=>s.rows),[10,7])
assert.deepEqual(result.sources.map(s=>s.total),['1304.96','1312.21'])
assert.equal(result.knownDelta,'-7.25')
assert.equal(result.pairedDelta,'-0.01')
assert.equal(result.unpairedKnownDelta,'-7.24')
assert.equal(result.sources[0].invalidAmounts,1)
assert.equal(result.sources[0].invalidKeys,2)
assert.deepEqual(result.details[1].left.lines,[4])
assert.deepEqual(result.details[3].left.lines,[6,7])
assert.equal(result.details[3].status,'duplicate')
assert.equal(result.details[3].delta,null)
assert.deepEqual(result.details[5].left.badAmounts,[9])
assert.equal(result.details[5].right.knownTotal,'2.00')
assert.equal(result.details.at(-1).id,'007')
const text=ledgerCSV(result)
const saved=ledgerTable('results.csv',text)
assert.equal(saved.rows.length,result.groups)
assert.equal(saved.rows[0].cells[0],'ID 001')
assert.doesNotMatch(text,/ignore|=2\+3|=1\+1|line one/)
assert.equal(saved.rows[2].cells[9],'-0.01')
for(const input of [
  'a,a\n1,2','a,Ａ\n1,2','a, A\n1,2','a,\n1,2','a,b\n1,2,3','a,b\n1',
  'a,b\n"1,2','a,b\n"1"2,3','a,b\n1"2,3','a,b\n1,\u0000','a,b\n'+'1,2\n'.repeat(20001),
])assert.throws(()=>ledgerTable('a.csv',input))
for(const key of ['=1','@A','-3','+4','＝1','－2','＋2','＠cmd','\t=2','\ufeff+2','\u200f=1',' 123','123 '])
  assert.equal(sample(left.replace('001,',key+',' )).sources[0].invalidKeys,3,key)
for(const value of ['','1.001','1e6','1+2','=0','0x99','NULL','"1,00.00"','-','Infinity'])
  assert.equal(sample(left.replace('0.30',value)).sources[0].invalidAmounts,2)
assert.throws(()=>sample(left,right.replace('CNY','EUR')),/currency/)
assert.throws(()=>sample(left.replace('ccy','any')),/currency/)
assert.throws(()=>sample(left,right,[...columns.slice(0,3),'unknown']))
assert.throws(()=>sample(left,right,['amount','amount',...columns.slice(2)]))
const exact=sample('id,sum\n01,9999999999999999999999.99\n1,0.01','id\tsum\n1\t0.01\n01\t9999999999999999999999.98',
  ['id','sum','id','sum'])
assert.equal(exact.sources[0].total,'10000000000000000000000.00')
assert.equal(exact.knownDelta,'0.01')
assert.equal(exact.counts.duplicate,0)
for(const q of [zh,en,'不要联网，'+zh,'Without network access, '+en]){
  assert.deepEqual(ledgerRequest(q),{inputs,outputs})
  assert.equal(toolsFor(q),'build')
}
assert.deepEqual(ledgerRequest('请把“销售记录.csv”和“收款记录.tsv”对账，保存为“差异.csv”'),
  {inputs:['销售记录.csv','收款记录.tsv'],outputs:['差异.csv']})
for(const q of [
  'Reconcile orders.csv with ../unsafe.tsv','Reconcile orders.csv with /tmp/p.tsv',
  'Reconcile a.csv and https://host/file.tsv','Reconcile a.csv and b.csv and c.csv',
  'Reconcile a.csv and A.CSV','Reconcile a.csv and payments.csv.exe','Reconcile a.csv and b.csv, export a.csv',
  'Reconcile a.csv and b.csv, export things.csv and extra.csv',
])assert.equal(ledgerRequest(q),undefined,q)
for(const q of ['怎么对账 a.csv 和 b.csv','不要对账 a.csv 和 b.csv',
  'Explain how to reconcile a.csv with b.csv','Do not reconcile a.csv and b.csv']){
  assert.equal(ledgerRequest(q),undefined)
  assert.equal(toolsFor(q),'chat')
}
for(const q of ['Reconcile a.csv and b.csv. Do not export result.csv','对账 a.csv 和 b.csv，不要保存到 result.csv']){
  assert.deepEqual(ledgerRequest(q),{inputs:['a.csv','b.csv'],outputs:[]})
  assert.equal(toolsFor(q),'plan')
}
console.log('PASS exact totals, exceptions, quoted lines, hostile cells, unit mismatch, explicit target scope')
