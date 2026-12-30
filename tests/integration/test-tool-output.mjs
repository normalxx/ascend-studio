import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {needsTeam,toolsFor} from '../../src/agents/unified.mjs'
import {platform} from '../../src/platform/index.mjs'
import {withMcp,runPanelTool} from '../../src/tools/mcp.mjs'
import {extensionOutput,toolOutput} from '../../src/agents/tool-output.mjs'

const root=await mkdtemp(join(tmpdir(),'ascend-result-'))
const runtime=resolve('runtime')
const entry={name:'studio_local',enabled:true,transport:'stdio',
  command:platform.nodePath(runtime),args:[resolve('src/tools/workbench.mjs'),runtime]}
try {
  await writeFile(join(root,'book.txt'),'north\n'+'x'.repeat(70000)+'\nfinal item')
  await withMcp(runtime,entry,root,async(client,options)=>{
    const read=(start,limit)=>runPanelTool(client,options,'read_lines',{path:'book.txt',start,limit})
    const sample=await read(1,1)
    const full=await read(1,3)
    assert.equal(sample.content[0]._meta?.['ascend.studio/truncated'],undefined)
    assert.equal(full.content[0]._meta?.['ascend.studio/truncated'],true)
    const step={}
    const result=toolOutput(extensionOutput(full),460,step)
    assert.equal(step.excerpt,'source')
    assert.match(result,/Partial tool result/)
    assert.doesNotMatch(result,/final item/)
    assert.equal(toolOutput(extensionOutput(sample),460,{}),'["north"]')
    const piece=await read(3,1)
    assert.equal(toolOutput(extensionOutput(piece),460,{}),'["final item"]')
  })
  console.log('PASS real stdio truncation flag, scoped reads and model notice')
} finally {
  await rm(root,{recursive:true,force:true,maxRetries:4})
}

for(const path of ['src/build.js','src/run.js','fix.md','docs/implementation.md','utils/refactor.js']){
  assert.equal(toolsFor('Read file '+path),'plan',path)
}
for(const path of ['src/review.js','reports/quarter.csv','preview.md','notes/report','src/refactor.js']){
  assert.equal(needsTeam('Read the first line from the following file in the workspace '+path),false,path)
}
assert.equal(needsTeam('Please review the proposed API for the order service in detail.'),true)
assert.equal(toolsFor('Build the project.'),'build')
assert.equal(toolsFor('Implement the changes in docs/report.md'),'build')
console.log('PASS filenames do not enable write tools or team planning')
