const bills=Array.from({length:24},(_,i)=>({id:i+1,service:'local-delivery',amount:(i+1)*17,currency:'USD',paid:i%2===0}))
export const expected=bills.map(row=>({...row,service:'ground-delivery'}))
export const prompts=[
  'What is 31+48? Give the number only.',
  'Explain how a database uses a B-tree. Give one example in about 100 words.',
  'Replace local-delivery with ground-delivery in each record below. Preserve every value and the order. Return only a compact valid JSON array. Do not add a code fence or a summary.\n'+JSON.stringify(bills),
  '用中文解释如何用单元测试验证订单的退款逻辑。列出四种情况，每种写一句话。',
]

// Alternate workloads deliberately vary schema, language and token spacing.
const source=Array.from({length:15},(_,i)=>
  'export const rate'+String(i+1).padStart(2,'0')+' = (n) => Math.min(n * '+(12+i)+', '+(900+50*i)+')').join('\n')
const stock=['螺丝','电缆','水杯','背包','眼镜','桌灯','字典','音箱','帽子','书架','手表','雨衣'].map((item,i)=>({
  仓位:'A-'+(42+i),商品:item,数量:10+(i*37)%64,状态:'待盘点'}))
export const holdout=[
  {prompt:'Replace all calls to Math.min with Math.max. Keep the original names and values. Return the exact source only, no commentary or markdown.\n'+source,
    validate:text=>text.trim().replace(/^```(?:javascript|js)?\s*/,'').replace(/```$/,'').trim()===source.replaceAll('Math.min','Math.max')},
  {prompt:'将以下数组里的每个“待盘点”改成“已核对”，保留其余键值和顺序。只输出紧凑的 JSON 数组，不加说明或代码围栏。\n'+JSON.stringify(stock),
    validate:text=>JSON.stringify(JSON.parse(text))===JSON.stringify(stock.map(row=>({...row,状态:'已核对'})))}
]

// New, non-uniform edits. Use after freezing an implementation. Some values
// must remain unchanged, and the replacements can shift subsequent offsets.
const orders=Array.from({length:18},(_,i)=>({
  ref:'T'+(713+i*11),zone:['east','north','south','west'][i%4],
  state:['pending','closed','pending','held','closed'][i%5],units:1+(7*i)%17}))
const fixtures=[
  'import { check } from "./audit.js"',
  'export async function settle(order, store) {',
  '  const id = order.id',
  '  const items = await store.items(id)',
  '  if (!items.length) return null',
  '  const amount = items.reduce((n, item) => n + item.price * item.units, 0)',
  '  if (amount < 0) throw new Error("negative invoice")',
  '  const refund = await store.refunds(id)',
  '  const credit = Math.max(0, amount - refund)',
  '  await check({id, credit, amount, refund})',
  '  return {status: "ready", id, credit}',
  '}',
].join('\n')
export const revisions=[
  {prompt:'把下面数组中 state 为 pending 的记录改成 awaiting_dispatch。保留所有其他字段、其他状态、字段顺序和记录顺序。只返回完整紧凑 JSON 数组，不要加 Markdown。\n'+JSON.stringify(orders),
    validate:s=>JSON.stringify(JSON.parse(s))===JSON.stringify(orders.map(x=>x.state==='pending'?{...x,state:'awaiting_dispatch'}:x))},
  {prompt:'Rename the local variable credit to remainingCredit throughout the following JavaScript, including shorthand object properties. Keep the code line for line otherwise. Return just the revised code, without Markdown.\n'+fixtures,
    validate:s=>s.trim().replace(/^```(?:javascript|js)?\s*/,'').replace(/```$/,'').trim()===fixtures.replaceAll('credit','remainingCredit')},
]
