import assert from 'node:assert/strict'
import {panelTools} from '../../src/tools/panel-operations.mjs'
import {uniqueJson} from '../../src/models/strict-json.mjs'

const server={name:'browser',command:'configured',args:['--isolated'],enabled:true}
const tool={name:'inspect',description:'look up status',inputSchema:{
  type:'object',properties:{id:{type:'integer',minimum:1}},required:['id'],additionalProperties:false}}
let rows=[tool],opens=0,sent=0,releases=0,delay=false,ready,reading
const browser={
  async use(id,settings,dir){
    assert.equal(dir,'one')
    opens++
    return {client:{
      async listTools() {
        if(reading)await reading
        return {tools:rows}
      },
      async callTool(data,{signal}){
        signal.throwIfAborted()
        sent++
        if(delay) {
          ready()
          await new Promise((resolve,reject)=>signal.addEventListener('abort',
            ()=>reject(signal.reason),{once:true}))
        }
        return {content:[{type:'text',text:'one'}]}
      },
    },release:()=>releases++}
  },
  reset:()=>assert.fail('no reconnect on stale approval or cancel'),
}
const operations=panelTools('runtime',browser)
const listing=operations.remember('chat',server,'one',{tools:{inspect:tool}})
const request={requestId:'a',catalogId:listing.catalogId,id:'chat',name:'browser',tool:'inspect',args:{id:3}}
const run=(overrides={},entry=server,cwd='one')=>operations.run(entry,cwd,{...request,...overrides})
assert.equal(listing.command,undefined)
for (const attempt of [
  ()=>run({catalogId:'not-seen'}),()=>run({tool:'other'}),()=>run({id:'another'}),
  ()=>run({},server,'two'),()=>run({},{...server,enabled:false}),
  ()=>run({},{...server,args:['--different']}),
])assert.ok((await attempt()).stale)
await assert.rejects(run({args:{id:0}}),/参数/)
assert.equal(opens,0)
for(rows of [[],[tool,tool],[{...tool,description:'update status'}],
  [{...tool,annotations:{readOnlyHint:false}}]]){
  assert.ok((await run()).stale)
}
assert.equal(sent,0)
rows=[tool]
assert.equal((await run()).failed,false)
assert.equal(sent,1)

let answer
reading=new Promise(resolve=>{answer=resolve})
const beforeDispatch=run()
assert.equal(operations.stop('a'),true)
answer()
assert.ok((await beforeDispatch).stopped)
assert.equal(sent,1)
reading=undefined
delay=true
const started=new Promise(resolve=>{ready=resolve})
const during=run({requestId:'b'})
await started
assert.equal(operations.stop('a'),false)
await assert.rejects(run({requestId:'dup'}),/等待/)
assert.equal(operations.stop('b'),true)
assert.ok((await during).stopped)
assert.equal(sent,2)
assert.equal(operations.stop('b'),false)
const next=new Promise(resolve=>{ready=resolve})
const shutdown=run({requestId:'c'})
await next
await operations.close()
assert.equal(opens,releases)
assert.ok((await shutdown).stopped)
assert.ok((await run()).stale)
assert.equal(sent,3)
assert.throws(()=>uniqueJson('{"id":1,"\\u0069d":2}'),/Duplicate/)
assert.deepEqual(uniqueJson('{"a":{"id":2},"b":{"id":4}}'),{a:{id:2},b:{id:4}})
console.log('PASS panel tool binding, fresh definitions, stop before and after dispatch, no duplicate call and shutdown')
