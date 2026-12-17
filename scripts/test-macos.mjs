// Exercise the packaged app without inheriting the developer's runtime or settings.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron } from '../runtime/browser/node_modules/playwright/index.mjs'

if (process.platform !== 'darwin' || !process.argv[2])
  throw Error('Usage on macOS: node scripts/test-macos.mjs "/path/to/Ascend Studio.app"')
const executablePath = resolve(process.argv[2], 'Contents/MacOS/Ascend Studio')
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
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
  assert.deepEqual(await desktop.evaluate(({ app }) => [app.isPackaged, app.getVersion()]),
    [true, version])
  await $('#welcome-text').filter({ hasText: '通过 API 连接本机服务或云端模型。' }).waitFor()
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
  assert.ok(await $('#add-model').isDisabled())
  await $('#catalog-toggle').click()
  await $('#catalog-all').check()
  await $('#catalog-rows button').nth(1).waitFor()
  assert.equal(await $('#catalog-rows button').count(), 2)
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
