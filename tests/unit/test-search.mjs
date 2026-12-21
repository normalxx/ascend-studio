import assert from 'node:assert/strict'
import {rankTools,selectDefinitions} from '../../src/core/tool-search.mjs'
import {estimate} from '../../src/core/context.mjs'

const names=['github__get_pull_request','github__list_issues','github__list_check_runs',
  'browser_navigate','browser_snapshot','browser_click','browser_take_screenshot','browser_type',
  'files__directory_tree','studio_local__sqlite_schema','calendar__list_events']
const targets=[
  ['读取合并请求 #35','github__get_pull_request'],['列出仓库议题','github__list_issues'],
  ['持续集成检查结果','github__list_check_runs'],['打开网页','browser_navigate'],
  ['获取页面快照','browser_snapshot'],['给网页截图','browser_take_screenshot'],
  ['点击按钮','browser_click'],['列出目录树','files__directory_tree'],
  ['查看数据库表结构','studio_local__sqlite_schema'],['列出日程','calendar__list_events'],
  ['browser_take_screenshot','browser_take_screenshot'],['github list issues','github__list_issues'],
]
for (const total of [100,500,1000]) {
  const items=[...Array.from({length:total-names.length},(_,i)=>'other__action_'+i),...names]
    .map(name=>({name,description:'Perform '+name.replaceAll('_',' '),parameters:{type:'object',additionalProperties:false,
      properties:{path:{type:'string',minLength:1}},required:['path']}}))
  for (const [q,name] of targets) {
    const winner=rankTools(items,q)[0]
    assert.equal(winner.t.name,name,q)
    for (const budget of [1100,4800]) {
      const chosen=selectDefinitions(items,q+' https://github.com/other/action_15',budget,estimate)
      const first=chosen.find(t=>t.name===name)
      assert.ok(first,q)
      assert.equal(first.parameters,winner.t.parameters)
      assert.ok(estimate(chosen)<=budget)
    }
  }
  console.log('PASS',total,'English tools,',targets.length,'intents, 2 budgets')
}
