// Data-only order fixture shared by loopback and real-model checks.
export const paths=['src/items.mjs','src/order.mjs']
export const specs=['test/items.test.mjs','test/order.test.mjs']
export const question='修复 src/items.mjs 和 src/order.mjs，运行 test/items.test.mjs 和 test/order.test.mjs。每行仅对未退货件数计费。订单先扣减抵扣金，结果最低为零，再加一次配送费。'
export const english='Fix src/items.mjs and src/order.mjs, then run test/items.test.mjs and test/order.test.mjs. Bill only the remaining units after returns. Subtract the credit, clamp to zero, then add shipping once.'
export const source=[
  'export function subtotal(items) {\n  return items.reduce((sum, row) => sum + row.price * row.qty, 0)\n}\n',
  "import { subtotal } from './items.mjs'\nexport function due(items, credit, shipping) {\n  return Math.max(0, subtotal(items) + credit) + shipping\n}\n",
]

const rows=[
  [[{price:720,qty:3,returned:2}],120,70],
  [[{price:150,qty:1,returned:1},{price:240,qty:2,returned:1}],300,45],
  [[{price:88,qty:1,returned:0}],33,0],
  [[{price:15,qty:3,returned:1}],0,0],
  [[],0,140],
]
const total=items=>items.map(({price,qty,returned})=>(qty-returned)*price).reduce((a,b)=>a+b,0)
const amount=(items,credit,shipping)=>shipping+Math.max(total(items)-credit,0)
export const tests=['subtotal','due'].map((name,i)=>
  "import assert from 'node:assert/strict'\nimport {"+name+"} from '../"+paths[i]+"'\n"+
  rows.map(args=>'assert.equal('+name+'('+args.slice(0,i?3:1).map(x=>JSON.stringify(x)).join(',')+
    '),'+(i?amount:total)(...args)+')').join('\n')+'\n')
export const unseen=Array.from({length:60},(_,i)=>{
  const args=[[{price:131+3*i,qty:11,returned:i%12},{price:411-i,qty:3,returned:i%4}],i*47,91+i]
  return {origin:paths[1],name:'due',args,expected:amount(...args),line:i+1}
})
