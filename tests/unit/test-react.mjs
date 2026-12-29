import assert from 'node:assert/strict'
import {reactRequest,requestedActions,extractComponent} from '../../src/agents/react-project.mjs'
import {reactFiles,component} from '../../src/core/react-compiler.mjs'
import {visibleChange} from '../../src/core/visible-change.mjs'

for(const q of ['Create a React TypeScript app','用 React.js 做一个记账应用，预览',
  'Build a React app and preview it offline','纯本地创建 React 项目，不联网'])assert.equal(reactRequest(q),'create',q)
for(const q of ['修复 src/App.tsx 并验证','Fix src/App.tsx and test it'])assert.equal(reactRequest(q),'repair',q)
for(const q of [
  '能否创建 React 项目','新建 React 项目，不要预览','不要创建 React 项目','先不新建 React 项目',
  '创建一个 React 项目，只给代码','解释如何新建 React 应用','创建 ReAct 智能体项目',
  '纯讨论，如何创建 React 工程','只读，修复 src/App.tsx 并验证','修复 src/App.tsx',
  'Create an example React app','Build a React Native app','Create a ReAct app',
  'How can I create a React app?','Do not create a React app','Build a React app, no files',
  'Generate a React app in ../other','Create a React app with npm','Build an existing React app',
  'Fix other.tsx and test it','Update src/App.tsx','修复 src/App.tsx，别执行',
  'Fix src/App.tsx do not test','Generate static HTML','只讨论 React 的项目怎么写',
])assert.equal(reactRequest(q),undefined,q)
const plan=requestedActions('点击“加”后显示“2”，点击“加”后显示“3”，按下「还原」出现「1」。')
assert.deepEqual(plan.map(a=>[a.click,a.expect]),[['加','2'],['加','3'],['还原','1']])
assert.ok(plan.every(a=>a.change&&a.exact))
assert.equal(requestedActions('Click "Pay", then expect "Done"')[0].expect,'Done')
assert.throws(()=>requestedActions('click "a" expect "b", click "c"'),/pair/)
assert.throws(()=>requestedActions('点击“ ”显示“2”'),/visible/)
assert.throws(()=>requestedActions('点击“加”后显示“2” '.repeat(9)),/eight/)
assert.throws(()=>extractComponent('   '),/complete/)
assert.equal(extractComponent('```tsx\nconst foo=1\n```'),'const foo=1\n')
console.log('PASS explicit creation and repair, read-only exclusions and ordered interaction plans')

const files=reactFiles('sample','zh')
assert.equal(files.size,6)
assert.equal(files.get(component),'sample')
assert.match(files.get('index.html'),/lang="zh-CN"/)
const manifest=JSON.parse(files.get('package.json'))
assert.equal(manifest.private,true)
assert.deepEqual(Object.keys(manifest.scripts),['dev','check','build'])
for(const version of Object.values({...manifest.dependencies,...manifest.devDependencies}))
  assert.match(version,/^\d+\.\d+\.\d+$/)
const state=(text,values=[])=>({text,values,buttons:[],board:{hash:0}})
const test=(a,b,expect)=>visibleChange(state(a),state(b),{expect})
assert.equal(test('old','new','new'),true)
assert.equal(test('2','21','1'),false)
assert.equal(test('2','10','1'),false)
assert.equal(test('2','-1','1'),false)
assert.equal(test('2','1.5','1'),false)
assert.equal(test('2','1,000','1'),false)
assert.equal(test('2','1.','1'),true)
assert.equal(test('1','1','1'),false)
assert.equal(test('标题 3','标题 3 修改','3'),false)
assert.equal(test('标题 3 / 2','标题 3 / 3','3'),true)
assert.equal(test('总价 6 元','总价 66 元','总价 6'),false)
assert.equal(test('A','e\u0301','é'),true)
assert.equal(visibleChange(state('unchanged',['A']),state('unchanged',['B']),{expect:'B'}),true)
console.log('PASS generated file list and changed-value assertions including numeric boundaries')
