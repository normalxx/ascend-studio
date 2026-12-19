import assert from 'node:assert/strict'
import {calculate,disagreements} from '../../src/tools/arithmetic.mjs'
import {validArguments} from '../../src/tools/arguments.mjs'
assert.equal(calculate('(-1 + 3.2) × 0.2').value,'0.44')
assert.equal(calculate('0.1+0.2').value,'0.3')
assert.equal(calculate('1/3').approximate,true)
assert.equal(calculate('12 / -2 + 1').value,'-5')
assert.equal(calculate('7*12-20+5').value,'69')
assert.deepEqual(disagreements('合计：7 × 12 - 20 + 5 = 84 - 20 + 5 = 64 元'),[
  {expression:'7 × 12 - 20 + 5',value:'69',approximate:false}])
assert.deepEqual(disagreements('January 2022-02-04 = 1'),[])
for(const bad of ['1/0','42 USD','1 2','()','(3','0x12','3%7','3**2','x+1','-'.repeat(256),'process.exit()'])
  assert.throws(()=>calculate(bad))
const tool={name:'fixture',parameters:{type:'object',$defs:{matrix:{type:'array',minItems:1,maxItems:2,uniqueItems:true,
  items:{type:'number',multipleOf:0.5,minimum:0}}},properties:{a:{$ref:'#/$defs/matrix'},b:{const:'required'},
    name:{type:'string',pattern:'^[A-Z]+$',maxLength:4},x:{type:'integer'},y:{type:'boolean'}},
  additionalProperties:false,required:['a','name'],oneOf:[{required:['x']},{required:['y']}],
  if:{required:['y']},then:{required:['b']},not:{properties:{name:{const:'NO'}}}}}
const base={a:[0.5],name:'OK',x:1}
assert.ok(validArguments(tool,base))
assert.ok(validArguments(tool,{a:[1,2],name:'YES',y:false,b:'required'}))
for (const patch of [{a:[]},{a:[2,2]},{a:[1,2,3]},{a:[0.3]},{a:[-1]},{name:'no'},{name:'NO'},
  {name:'TOOLONG'},{x:0.5},{x:'1'},{y:true},{b:'wrong'},{stray:0}])
  assert.equal(validArguments(tool,{...base,...patch}),false,JSON.stringify(patch))
assert.ok(!validArguments(tool,{a:[1],name:'YES',y:true}))
assert.ok(!validArguments({name:'bad',parameters:{$ref:'https://untrusted.example/schema'}},{}))
console.log('PASS exact decimals, arithmetic cross-check and schema conditions')
