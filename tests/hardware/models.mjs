import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {AscendCore} from '../../src/models/engine.mjs'
import {readModelProfile} from '../../src/models/gguf.mjs'
import {member} from '../../src/agents/unified.mjs'

export const runtime=resolve(process.env.ASCEND_GRAPH_RUNTIME || 'runtime')
export const backend=process.env.ASCEND_BACKEND || (process.platform==='darwin'?'metal':'vulkan')

export async function bootModels(root,sessionId,cores,files) {
  const pool=[]
  for (const [i,file] of files.entries()) {
    const core=new AscendCore(runtime,join(root,'core'+i),()=>{})
    cores.push(core)
    const profile=await readModelProfile(resolve(file))
    const device=process.env[i?'ASCEND_HELPER_DEVICE':'ASCEND_DEVICE']
    const context=Number(process.env.ASCEND_CONTEXT||8192)
    const active=await core.start({...profile,device},backend,context)
    assert.equal(active.context,context)
    assert.equal(active.executionPath,'ascend-graph-'+backend)
    if (device) assert.equal(active.device,device)
    assert.ok(backend==='cpu'?active.tuning.layers===0:active.tuning.layers>0)
    console.log(active.model,active.tuning)
    pool.push(member({id:'local-'+i,active,sessionId,preference:i?'review':'analysis'}))
  }
  return pool
}
