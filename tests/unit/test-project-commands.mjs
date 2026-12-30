import assert from 'node:assert/strict'
import {checkCommand,repairCommand} from '../../src/core/check-command.mjs'
import {projectCheck} from '../../src/core/intent.mjs'
import {testReceipt} from '../../src/agents/repair-project.mjs'
import {cleanOutput,scriptEnvironment} from '../../src/tools/check-process.mjs'

const good=[
  ['请运行 npm run build','npm',['run','build']],
  ['run npm test and report the results','npm',['test']],
  ['帮我跑一下 node --test test/订单.test.mjs，告诉我结果。','node',['--test','test/订单.test.mjs']],
  ['Run \x60node --test\x60','node',['--test']],
  ['python3 -m unittest discover -s tests -p test_fee.py','python',
    ['-E','-s','-B','-X','utf8','-m','unittest','discover','-s','tests','-p','test_fee.py']],
  ['python -m unittest','python',['-E','-s','-B','-X','utf8','-m','unittest','discover']],
  ['pytest -q tests/test_fee.py','pytest',['-q','tests/test_fee.py']],
  ['go test ./...','go',['test','./...']],
  ['cargo test','cargo',['test','--offline']],
  ['cargo check --offline','cargo',['check','--offline']],
  ['ctest --test-dir build','ctest',['--test-dir','build','--output-on-failure']],
  ['cmake --build build','cmake',['--build','build']],
  ['Run dotnet build','dotnet',['build','--no-restore']],
  ['dotnet test --no-restore','dotnet',['test','--no-restore']],
]
for(const [input,tool,args] of good){
  assert.ok(projectCheck(input),input)
  const check=checkCommand(input)
  assert.equal(check.tool,tool)
  assert.deepEqual(check.args,args)
}
for(const input of ['\x60npm test\x60','\x60node --test','node --test\x60','npm run serve','python -c 0',
  'python -m unittest discover -s ../tests','python -m unittest discover -s /tests',
  'python -m unittest discover -s .venv','pytest --version','pytest -q --version',
  'node --test ../../main.mjs','node --test /app.js','node --test E:/app.js',
  'node --test --require=hook.js','node --test *.mjs','node --test .hidden/file.js',
  'node --test x.js && whoami','node --test x.js | dir','node --test x.js\nnpm test',
  '不要运行 npm test','只解释 python -m unittest','解释一下 cargo test','how to run go test ./...',
  'do not run npm test','for example: npm test','> node --test','\x60\x60\x60\nnpm test\n\x60\x60\x60',
  'Run npm test?','Please never run pytest','go test ./... -v','ctest --test-dir ../build',
  'cargo test; dir','npm test\n','python -m unittest \u202etest','dotnet test .']){
  assert.ok(!projectCheck(input),input)
}
const js='Run node --test tests/order.test.mjs and fix src/order.mjs, then rerun'
const py='请运行 python -m unittest discover -s tests -p test_fee.py，修复 src/fee.py 并复测'
for(const input of [js,py]){
  const request=repairCommand(input)
  assert.ok(request?.plan.file)
  assert.match(request.path,/^src\//)
  assert.equal(projectCheck(input),undefined)
  for(const s of ['Explain '+input,'Never '+input,'不要'+input,'\x60'+input+'\x60',
    input+'?',input+' then commit',input.replace('src/','../'),input.replace('src/','tests/')])
    assert.ok(!repairCommand(s),s)
}
for(const s of [js.replace('src/order.mjs','src/order.test.mjs'),
  js.replace('src/order.mjs','app.py'),py.replace('src/fee.py','test_new.py'),
  py.replace('test_fee.py','x.py'),js.replace('order.test.mjs','order.mjs'),
  'Run npm test and fix a.js','Run pytest and fix orders.py','Run node --test and fix order.js'])
  assert.ok(!repairCommand(s),s)
const output='# tests 5\n# pass 4\n# fail 1\n# cancelled 0\n# skipped 0\n# todo 0\nERR_ASSERTION'
const bad={exit:1,output}
assert.deepEqual(testReceipt('node',bad),{total:5,passed:4})
for(const delta of [{exit:0},{exit:null},{expired:true},{cancelled:true},{truncated:true},
  {output:output.replace('todo 0','todo 1')},{output:output.replace('tests 5','tests 6')},
  {output:output+'\n# pass 4'},{output:output.replace('ERR_ASSERTION','no route')}]){
  assert.equal(testReceipt('node',{...bad,...delta}),undefined)
}
const fmt='Ran 4 tests in 0.002s\n\n'
assert.deepEqual(testReceipt('python',{exit:0,output:fmt+'OK'}),{total:4,passed:4})
assert.deepEqual(testReceipt('python',{exit:1,output:'AssertionError\n'+fmt+'FAILED (failures=1)'}),{total:4,passed:3})
for(const summary of ['OK (skipped=1)','FAILED (errors=1)','FAILED (failures=4)','OK\n'+fmt+'OK'])
  assert.ok(!testReceipt('python',{exit:0,output:fmt+summary}))
const env=scriptEnvironment('r',{PATH:'.',USER_AGENT:'ignored',NODE_OPTIONS:'x',PYTHONPATH:'x',npm_config_script_shell:'x',GH_TOKEN:'sensitive'})
for(const key of ['USER_AGENT','NODE_OPTIONS','PYTHONPATH','npm_config_script_shell','GH_TOKEN'])
  assert.ok(!Object.hasOwn(env,key))
const clean=cleanOutput('\x1b[32mAPI_KEY\x1b[0m=private-value\x1b]2;title\x07\nDONE\u202e')
assert.ok(clean.endsWith('DONE'))
assert.ok(!/private|title|\u202e/.test(clean))
console.log('PASS fixed project commands, bilingual intent, negative examples, permission scope and test receipts')
