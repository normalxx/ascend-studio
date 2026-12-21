// A protocol fixture. It never loads a model or reports a hardware result.
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
const emit=frame=>process.stdout.write(JSON.stringify(frame)+'\n')
const wire=createInterface({input:process.stdin,crlfDelay:Infinity})
let initialized=false
for await (const line of wire) {
  const req=JSON.parse(line)
  if (!initialized) {
    assert.equal(req.device,'MTL0')
    assert.equal(req.backend,'metal')
    assert.equal(req.layers,-1)
    assert.ok(req.path.endsWith('两片.gguf'))
    emit({type:'ready',protocol:1,backend:req.backend,device:{name:req.device,description:'Apple fixture'},
      architecture:'qwen35',offloaded:process.env.TEST_NO_GPU ? 0 : 4,context:req.context,prefix:true})
    initialized=true
    continue
  }
  const {id,type}=req
  if (type==='count') emit({type,id,tokens:24})
  else if (type==='stop') emit({type:'error',id,error:'cancel'})
  else {
    assert.equal(type,'generate')
    assert.equal(typeof req.text,'string')
    assert.ok(req.plain.length)
    if (req.text.includes('cancel-test')) continue
    for (const hex of ['e4','bda0e5','a5bd']) emit({type:'token',id,hex})
    emit({type:'done',id,reason:'stop',timings:{prompt_n:24,cache_n:0,predicted_n:3}})
  }
}
process.exit(0)
