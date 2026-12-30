// Small production-style examples. Successful answers must also pass
// separate inputs, which are never included in the inference request.
export const js={
  command:'node --test tests/pricing.test.mjs',source:'src/pricing.mjs',test:'tests/pricing.test.mjs',
  en:'Run node --test tests/pricing.test.mjs and fix src/pricing.mjs, then rerun',
  zh:'请运行 node --test tests/pricing.test.mjs，修复 src/pricing.mjs 并复测',
  code:[
    '// Prices are integer cents. Only taxable lines are charged sales tax.',
    'export function total(items, discount, shipping, taxPercent) {',
    '  let taxable = 0, exempt = 0',
    '  for (const {price, quantity, taxed} of items) {',
    '    if (taxed) taxable += price * quantity',
    '    else exempt += price * quantity',
    '  }',
    '  // A coupon applies to taxable merchandise only. Never tax shipping.',
    '  const net = Math.max(0, taxable + discount)',
    '  const tax = Math.round(taxable * taxPercent / 100)',
    '  return net + exempt + shipping + tax',
    '}','',
  ].join('\n'),
  tests:[
    "import {test} from 'node:test'",
    "import {strict as assert} from 'node:assert'",
    "import {total} from '../src/pricing.mjs'",
    'const item=(price,quantity=1,taxed=true)=>({price,quantity,taxed})',
    "test('empty with shipping',()=>assert.equal(total([],0,99,13),99))",
    "test('exempt',()=>assert.equal(total([item(40,3,false)],0,5,19),125))",
    "test('subtract coupon before tax',()=>assert.equal(total([item(200,2)],50,120,10),505))",
    "test('coupon capped at taxable base',()=>assert.equal(total([item(28),item(50,2,false)],70,10,18),110))",
    "test('round post-discount tax',()=>assert.equal(total([item(501)],100,20,13),473))",
    "test('zero discount',()=>assert.equal(total([item(122,3)],0,12,9),411))",'',
  ].join('\n'),
  changes:[[9,'  const net = Math.max(0, taxable - discount)'],[10,'  const tax = Math.round(net * taxPercent / 100)']],
}
export const py={
  command:'python -m unittest discover -s tests -p test_stock.py',source:'src/stock.py',test:'tests/test_stock.py',
  en:'Run python -m unittest discover -s tests -p test_stock.py and fix src/stock.py, then rerun',
  zh:'请运行 python -m unittest discover -s tests -p test_stock.py，修复 src/stock.py 并复测',
  code:[
    'def reorder(stock, reserved, incoming, target, pack):',
    '    """Order enough complete packs to meet target after reservations and incoming units."""',
    '    if pack <= 0:',
    '        raise ValueError("pack")',
    '    available = stock + reserved + incoming',
    '    needed = max(0, target - available)',
    '    return (needed // pack) * pack','',
  ].join('\n'),
  tests:[
    'from src.stock import reorder',
    'import unittest',
    'class Inventory(unittest.TestCase):',
    '    def test_empty(self): self.assertEqual(reorder(0,0,0,0,3),0)',
    '    def test_reserved_units_are_unavailable(self): self.assertEqual(reorder(8,6,0,10,2),8)',
    '    def test_round_up_to_whole_pack(self): self.assertEqual(reorder(2,0,3,12,4),8)',
    '    def test_supplied(self): self.assertEqual(reorder(10,3,9,15,2),0)',
    '    def test_exact_pack(self): self.assertEqual(reorder(8,0,2,30,5),20)',
    '    def test_backorders(self): self.assertEqual(reorder(1,12,3,4,5),15)',
    '    def test_invalid_pack(self):',
    '        with self.assertRaises(ValueError): reorder(5,4,2,10,0)','',
  ].join('\n'),
  changes:[[5,'    available = stock - reserved + incoming'],[7,'    return ((needed + pack - 1) // pack) * pack']],
}
export function expected(spec,changes=spec.changes){
  const lines=spec.code.split('\n')
  for(const [n,text] of changes)lines[n-1]=text
  return lines.join('\n')
}
export const patch=(spec,changes=spec.changes)=>['PATCH',...changes.map(([n,t])=>spec.source+'|'+n+'|'+t),'END'].join('\n')
