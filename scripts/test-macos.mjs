// Exercise the packaged app without inheriting the developer's runtime or settings.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import {execFileSync} from 'node:child_process'
import {graphPath,graphAdapters} from '../src/platform/graph.mjs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from '../runtime/browser/node_modules/playwright/index.mjs'

if (process.platform !== 'darwin' || !process.argv[2])
  throw Error('Usage on macOS: node scripts/test-macos.mjs "/path/to/Ascend Studio.app"')
const executablePath = resolve(process.argv[2], 'Contents/MacOS/Ascend Studio')
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
const runtime=resolve(process.argv[2],'Contents/Resources/runtime')
const skipMetal=process.env.ASCEND_API_ONLY==='1'
if (!skipMetal) {
  const file=graphPath(runtime,'metal')
  const result=JSON.parse(execFileSync(file,['--probe'],{encoding:'utf8',timeout:30000}))
  assert.ok(graphAdapters(result,'metal').length,'The packaged worker was unable to discover Metal')
  execFileSync('codesign',['--verify','--strict',file])
}
const captures = process.env.ASCEND_TEST_CAPTURES
if (captures) await mkdir(captures, { recursive: true })
const state = await mkdtemp(join(tmpdir(), 'ascend-mac-'))
const requests = []
const local = createServer((req, res) => {
  req.resume()
  requests.push([req.method, req.url])
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions')
    return res.writeHead(404).end()
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
  }))
})

let desktop
try {
  local.listen(0, '127.0.0.1')
  await once(local, 'listening')
  desktop = await _electron.launch({
    executablePath,
    env: {
      HOME: state,
      TMPDIR: tmpdir(),
      USER: process.env.USER,
      PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      ASCEND_STUDIO_STATE: state,
    },
    timeout: 45000,
  })
  const page = await desktop.firstWindow()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(15000)
  const $ = selector => page.locator(selector)
  const shot = async name => {
    if (captures) await page.screenshot({
      path: join(captures, 'mac-' + name + '.png'), scale: 'css', animations: 'disabled',
    })
  }
  const [packaged,build]=await desktop.evaluate(({app})=>[app.isPackaged,app.getVersion()])
  assert.ok(packaged && [version,version.split('-')[0]].includes(build))
  assert.equal(JSON.parse(await readFile(resolve(runtime,'../app/package.json'))).version,version)
  await $('#welcome-text').filter({ hasText: '导入本地 GGUF，或通过 API 连接模型。' }).waitFor()
  const backends=await page.evaluate(()=>window.studio.invoke('devices'))
  assert.deepEqual(backends.map(d=>d.backend),['metal'])
  assert.equal(!!backends[0].adapters.length,!skipMetal)
  await shot('home-zh')
  await $('#empty-api').click()
  await $('#protocol').selectOption('chat')
  await $('#auth').selectOption('none')
  await $('#base').fill('http://127.0.0.1:' + local.address().port + '/v1')
  await $('#api-model').fill('local-smoke')
  await $('#try-api').click()
  await $('#test-result').filter({ hasText: 'local-smoke' }).waitFor()
  await $('#save-api').click()
  await $('#models').waitFor()
  assert.ok(await $('#add-model').isEnabled())
  await $('#catalog-toggle').click()
  await $('#catalog-all').check()
  await $('#catalog-rows button').nth(1).waitFor()
  assert.equal(await $('#catalog-rows button').count(), 4)
  assert.match(await $('#catalog').innerText(), /统一内存/)
  assert.doesNotMatch(await $('#catalog').innerText(), /CUDA|DFlash2|MTP/)
  await shot('catalog-zh')
  await $('#catalog-toggle').click()

  const openSettings = name => $('#api-list').getByRole('button', { name, exact: true }).click()
  await openSettings('模型参数')
  await $('#window-size').fill('8192')
  assert.ok(await $('#limits-presets [value="8192"]').isDisabled())
  await $('#limits-presets [value="1024"]').click()
  await $('#auto-continue').uncheck()
  await shot('limits-zh')
  await $('#limits-save').click()
  await $('#limits-dialog').waitFor({ state: 'hidden' })

  await $('[data-view="mcp"]').click()
  assert.equal(await $('#channel').inputValue(), 'chrome')
  await $('#inspect-mcp').click()
  for (const count of [50, 54])
    await $('#server-list .kit-state').filter({ hasText: String(count) }).waitFor({ timeout: 30000 })
  console.log('PASS bundled workspace and browser tools')

  await page.keyboard.press('Meta+k')
  await $('#palette').waitFor()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+n')
  const panel = async (language, tabs) => {
    await $('#dock-toggle').waitFor()
    await page.keyboard.press('Meta+j')
    await $('#work-dock').waitFor()
    assert.deepEqual(await $('#dock-tabs [data-tab]').allTextContents(), tabs)
    await $('[data-tab="results"]').click()
    await shot('panel-' + language)
    await $('#dock-close').click()
  }
  await panel('zh', ['成果', '文件', '过程', '工具'])
  await Promise.all([page.waitForEvent('load'), $('#language').click()])
  await $('html[lang="en"]').waitFor()
  await panel('en', ['Results', 'Files', 'Activity', 'Tools'])
  await $('[data-view="models"]').click()
  await openSettings('Model settings')
  assert.equal(await $('#window-size').inputValue(), '8192')
  assert.equal(await $('#output-limit').inputValue(), '1024')
  assert.equal(await $('#auto-continue').isChecked(), false)
  await shot('limits-en')
  assert.deepEqual(requests, [['POST', '/v1/chat/completions']])
  assert.deepEqual(errors, [])
  console.log('PASS macOS ' + version + ' packaged API, saved limits, bilingual task panel and Command+K/N/J')
} finally {
  local.closeAllConnections()
  local.close()
  await desktop?.close()
  await rm(state, { recursive: true, force: true })
}
if (!skipMetal && process.env.ASCEND_GGUF) {
  for (const name of ['graph','snapshots','desktop']) {
    const test=resolve(import.meta.dirname,'../tests/hardware/'+name+'.mjs')
    execFileSync(process.execPath,[test,...(name==='desktop'?[executablePath]:[])],{
      env:{...process.env,ASCEND_GRAPH_RUNTIME:runtime},stdio:'inherit',timeout:1800000})
  }
} else console.log('SKIP real Metal inference. Set ASCEND_GGUF and use a Metal build.')
