import {verifyRetrieval} from './tool-intents.mjs'
import { platform } from '../../src/platform/index.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { resolve, join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import fs from 'node:fs'
import { connectMcp, pages, inspectMcp } from '../../src/tools/mcp.mjs'
import { browserEntry } from '../../src/agents/clients/adapters.mjs'
import { chromium } from '../../runtime/browser/node_modules/playwright/index.mjs'
const runtime = resolve('runtime'),
  source = resolve('src/tools')
const kit=[]
const workspace = resolve('.test-output/v8/kit-' + Date.now())
await mkdir(workspace, { recursive: true })
const require = createRequire(import.meta.url)
const { git } = require(join(runtime, 'studio-tools/tools.cjs'))
const repo = { fs, dir: workspace }
const save = (p, data) => writeFile(join(workspace, p), data)
await git.init({ ...repo, defaultBranch: 'main' })
await save('notes.md', '# Order\nOld\n')
await git.add({ ...repo, filepath: 'notes.md' })
await git.commit({
  ...repo,
  author: { name: 'Studio', email: 'tester@example.test' },
  message: 'first',
})
await git.tag({ ...repo, ref: 'v1' })
await save('notes.md', '# Order\nNew\n')
await save('copy.md', 'Other\n')
await save('app.py', 'def total():\n  return 41\n')
await save('app.mjs', 'export const total=41')
await save('package.json', '{"name":"order","dependencies":{"a":"1"}}')
await save('config.toml', 'count = 41')
await save('config.yaml', 'count: 41')
await save('doc.html', '<p>Hello</p><a href="guide">link</a>')
await save('cleared.tsv', 'id\tpaid\ncup\t36.00\nship\t4.90\n')
await save('orders.csv', 'name,amount\ncup,36\nship,5\n')
await save(
  'test.png',
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lLHfKgAAAABJRU5ErkJggg==',
    'base64',
  ),
)
execFileSync(
  platform.pythonPath(runtime),
  [
    '-I',
    '-B',
    '-c',
    [
      'import sqlite3,zipfile',
      'c=sqlite3.connect("data.db")',
      'c.executescript("create table orders(amount int);insert into orders values (36),(5);")',
      'c.close()',
      'with zipfile.ZipFile("docs.zip","w") as z:',
      ' z.writestr("text.txt","zip OK")',
      ' z.writestr("word/document.xml","<doc><p><t>order 41</t></p></doc>")',
      ' z.writestr("ppt/slides/slide1.xml","<slide><p><t>slide 41</t></p></slide>")',
      ' z.writestr("xl/workbook.xml",\'<workbook xmlns:r="id"><sheets><sheet name="Order" r:id="one"/></sheets></workbook>\')',
      ' z.writestr("xl/_rels/workbook.xml.rels",\'<Relationships><Relationship Id="one" Target="sheet.xml"/></Relationships>\')',
      ' z.writestr("xl/sheet.xml",\'<sheet><row r="1"><c r="A1"><v>41</v></c></row></sheet>\')',
    ].join('\n'),
  ],
  { cwd: workspace, windowsHide: true },
)
const browser = await chromium.launch({ channel: platform.defaultBrowser, headless: true })
try {
  const page = await browser.newPage()
  await page.setContent('<p>Order total 41</p>')
  await page.pdf({ path: join(workspace, 'report.pdf') })
} finally {
  await browser.close()
}
const entry = {
  name: 'studio_local',
  enabled: true,
  transport: 'stdio',
  command: platform.nodePath(runtime),
  args: [join(source, 'workbench.mjs'), runtime],
}
const { client, options } = await connectMcp(runtime, entry, workspace)
const tested = new Set()
try {
  const { tools } = await pages(client, 'listTools', 'tools', options)
  kit.push(...tools.map(t=>({...t,name:'studio_local__'+t.name})))
  const cases = {
    file_tree: [{}, 'app.py'],
    find_files: [{ query: 'notes' }, 'notes.md'],
    file_info: [{ path: 'notes.md' }, 'bytes'],
    file_sha256: [{ path: 'app.py' }, /[a-f0-9]{64}/],
    file_types: [{}, '.md'],
    read_lines: [{ path: 'app.py', start: 2 }, 'return 41'],
    tail: [{ path: 'notes.md' }, 'New'],
    text_search: [{ query: 'def total' }, 'app.py'],
    find_symbols: [{ query: 'total' }, 'app.py:'],
    text_stats: [{ path: 'notes.md' }, 'words'],
    diff_files: [{ path: 'notes.md', other: 'copy.md' }, '+Other'],
    code_outline: [{ path: 'app.mjs' }, 'total'],
    js_check: [{ path: 'app.mjs' }, 'OK'],
    npm_manifest: [{}, 'order'],
    json_read: [{ path: 'package.json', key: 'name' }, 'order'],
    json_validate: [{ path: 'package.json' }, 'OK'],
    yaml_read: [{ path: 'config.yaml' }, '41'],
    markdown_outline: [{ path: 'notes.md' }, '# Order'],
    image_info: [{ path: 'test.png' }, 'png'],
    pdf_read: [{ path: 'report.pdf' }, 'Order total 41'],
    pdf_info: [{ path: 'report.pdf' }, 'totalPages'],
    clock: [{ zone: 'UTC' }, 'UTC'],
    convert_time: [
      { time: '2026-01-01T10:00:00Z', zone: 'Asia/Shanghai' },
      '18:00',
    ],
    text_sha256: [{ text: 'abc' }, 'ba7816bf'],
    url_parse: [{ url: 'https://example.com/a?b=2' }, 'example.com'],
    calculate: [{ expression: '12*3+5' }, '41'],
    csv_columns: [{ path: 'orders.csv' }, 'amount'],
    csv_read: [{ path: 'orders.csv' }, 'cup'],
    csv_filter: [{ path: 'orders.csv', column: 'name', value: 'ship' }, 'ship'],
    csv_reconcile: [{path:'orders.csv',other:'cleared.tsv',key:'name',amount:'amount',
      otherKey:'id',otherAmount:'paid'},'0.10'],
    csv_stats: [{ path: 'orders.csv', column: 'amount' }, '41'],
    sqlite_tables: [{ path: 'data.db' }, 'orders'],
    sqlite_schema: [{ path: 'data.db', table: 'orders' }, 'amount'],
    sqlite_query: [
      { path: 'data.db', query: 'SELECT sum(amount) FROM orders' },
      '41',
    ],
    zip_list: [{ path: 'docs.zip' }, 'text.txt'],
    zip_read: [{ path: 'docs.zip', entry: 'text.txt' }, 'zip OK'],
    xlsx_sheets: [{ path: 'docs.zip' }, 'Order'],
    xlsx_read: [{ path: 'docs.zip' }, '41'],
    docx_read: [{ path: 'docs.zip' }, 'order 41'],
    pptx_read: [{ path: 'docs.zip' }, 'slide 41'],
    html_links: [{ path: 'doc.html' }, 'guide'],
    html_text: [{ path: 'doc.html' }, 'Hello'],
    toml_read: [{ path: 'config.toml' }, '41'],
    python_check: [{ path: 'app.py' }, 'OK'],
    python_symbols: [{ path: 'app.py' }, 'total'],
    git_branch: [{}, 'main'],
    git_branches: [{}, 'main'],
    git_tags: [{}, 'v1'],
    git_log: [{}, 'first'],
    git_files: [{}, 'notes.md'],
    git_status: [{ path: 'notes.md' }, 'modified'],
    git_diff: [{ path: 'notes.md' }, '+New'],
  }
  const call = (name, args) =>
    client.callTool({ name, arguments: args }, options)
  const failed = []
  for (const { name } of tools) {
    const [args, check] = cases[name]
    const r = await call(name, args)
    const s = r.content[0].text
    if (
      r.isError ||
      !(typeof check === 'string' ? s.includes(check) : check.test(s))
    )
      failed.push([name, s.slice(0, 160)])
    else tested.add(name)
  }
  console.log(
    'Workspace MCP',
    tested.size,
    'of',
    tools.length,
    'failed',
    failed,
  )
  for (const [name, args] of [
    ['file_info', { path: '../outside' }],
    ['tail', { path: '.env' }],
    ['sqlite_query', { path: 'data.db', query: 'DELETE FROM orders' }],
    [
      'sqlite_query',
      { path: 'data.db', query: "ATTACH DATABASE 'other.db' AS other" },
    ],
    ['calculate', { expression: 'open("x")' }],
    ['zip_read', { path: 'docs.zip', entry: '.env' }],
    ['csv_read', { path: 'orders.csv', limit: 9999 }],
    ['csv_reconcile', {path:'orders.csv',other:'orders.csv',key:'name',amount:'amount'}],
    ['csv_reconcile', {path:'orders.csv',other:'cleared.tsv',key:'name',amount:'amount',limit:0}],
    ['csv_reconcile', {path:'orders.csv',other:'../cleared.tsv',key:'name',amount:'amount'}],
  ]) {
    assert.equal((await call(name, args)).isError, true, name)
  }
  console.log('Denied invalid or out-of-scope requests')
  assert.equal(failed.length, 0)
  assert.equal(tested.size, 52)
} finally {
  await client.close()
}
for (const extended of [false, true]) {
  const meta = await inspectMcp(
    runtime,
    browserEntry(runtime, workspace, platform.defaultBrowser, extended),
    workspace,
  )
  console.log('Browser', extended, Object.keys(meta.tools || {}).length)
  assert.equal(Object.keys(meta.tools).length, extended ? 72 : 54)
  if(!extended)verifyRetrieval([...kit,...Object.values(meta.tools)])
}
