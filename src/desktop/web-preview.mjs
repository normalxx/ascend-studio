import { BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { previewResponse } from './preview.mjs'
import { diagnostic } from '../core/privacy.mjs'
import {visibleChange} from '../core/visible-change.mjs'

// A fixed, isolated-world observer. Never evaluate prompts, selectors, or test code from a model.
function observe() {
  const visible = (e) =>
    e?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    e.offsetWidth > 1 &&
    e.offsetHeight > 1
  const label = (e) =>
    (
      e.innerText ||
      e.value ||
      e.getAttribute('aria-label') ||
      e.title ||
      e.id ||
      ''
    )
      .trim()
      .slice(0, 64)
  const controls = [
    ...document.querySelectorAll(
      'button:not(:disabled),[role="button"],input[type=button],input[type=submit],input[type=checkbox],summary',
    ),
  ]
    .filter(visible)
    .slice(0, 40)
  const buttons = controls.map((e) => {
    const r = e.getBoundingClientRect()
    return {
      label: label(e),
      x: r.x + r.width / 2,
      y: r.y + r.height / 2,
      checked: e.checked,
    }
  })
  const text = (document.body?.innerText || '').trim().slice(0, 4000)
  const values = [
    ...document.querySelectorAll('input:not([type=password]),textarea,select'),
  ]
    .filter(visible)
    .slice(0, 20)
    .map((e) => e.value.slice(0, 80))
  const c = [...document.querySelectorAll('canvas')].find(visible)
  const score = document.getElementById('score')
  const board = {
    w: c?.width,
    h: c?.height,
    green: [],
    red: [],
    colors: 0,
    hash: 0,
  }
  if (c && c.width * c.height <= 4000000 && c.width && c.height) {
    const ctx = c.getContext('2d')
    if (ctx) {
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data
      const palette = new Set()
      for (
        let i = 0;
        i < pixels.length;
        i += 4 * Math.max(1, Math.floor(pixels.length / 40000))
      ) {
        const color = (pixels[i] << 16) + (pixels[i + 1] << 8) + pixels[i + 2]
        palette.add(color)
        board.hash = (Math.imul(board.hash, 31) + color) | 0
      }
      board.colors = palette.size
      for (let y = 0; y < 20; y++)
        for (let x = 0; x < 20; x++) {
          const i =
            4 *
            (Math.floor(((y + 0.5) * c.height) / 20) * c.width +
              Math.floor(((x + 0.5) * c.width) / 20))
          const r = pixels[i],
            g = pixels[i + 1],
            b = pixels[i + 2]
          if (g >= 95 && g > r + 20 && g > b + 24) board.green.push(y * 20 + x)
          if (r >= 130 && r > g + 45 && r > b + 35) board.red.push(y * 20 + x)
        }
    }
  }
  return {
    text,
    buttons,
    values,
    board,
    score: visible(score)
      ? Number(score.innerText.match(/\d+/)?.[0] ?? -1)
      : -1,
    visual:
      !!text ||
      buttons.length > 0 ||
      board.colors > 1 ||
      !!document.querySelector('svg, img[src^="data:"], video'),
  }
}
const keys = {
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Space: 32,
  Enter: 13,
  Escape: 27,
  Tab: 9,
}
const shape = (s) => JSON.stringify([s.text, s.values, s.buttons, s.board.hash])
const position = (b) => b.green.join(',')
const line = (s) => ({
  green: s.board.green.slice(0, 12),
  red: s.board.red.slice(0, 3),
  score: s.score,
  over: /游戏结束|game\s*over/i.test(s.text),
})
async function playSnake({ read, key, check, pause, trace }) {
  const record = async (name) => {
    const state = await read()
    trace.push({ name, ...line(state) })
    return state
  }
  const until = async (name, fn, timeout) => {
    const end = Date.now() + timeout
    let s
    do {
      s = await read()
      if (fn(s)) break
      await pause(40)
    } while (Date.now() < end)
    trace.push({ name, ...line(s) })
    return s
  }
  const start = await record('打开')
  check(
    '棋盘与初始分数',
    start.board.w === 400 && start.board.h === 400 && start.score === 0,
    '期望显示 400×400 画布和 #score 的数字 0',
  )
  const a = await until('首帧', (s) => s.board.green.length >= 3, 550)
  check(
    '蛇和果实可见',
    a.board.green.length === 3 + a.score &&
      a.board.red.length === 1 &&
      !a.board.green.includes(a.board.red[0]),
    a.board.green.length === 0 && a.board.red.length === 0
      ? '未看到三格绿色蛇和 (11,10) 的红果实'
      : '应显示三格绿色蛇和一颗不与蛇重叠的红果实',
  )
  const b = await until(
    '右移',
    (s) => position(s.board) !== position(a.board),
    750,
  )
  check(
    '自动向右移动',
    Math.max(...b.board.green) === Math.max(...a.board.green) + 1,
    '蛇没有自动向右移动',
  )
  await key('ArrowLeft')
  const reverse = await until(
    '反向键',
    (s) => position(s.board) !== position(b.board),
    650,
  )
  check(
    '禁止直接掉头',
    Math.max(...reverse.board.green) === Math.max(...b.board.green) + 1 &&
      !line(reverse).over,
    '向右移动时按左键应继续向右',
  )
  await key('ArrowUp')
  const up = await until('向上', (s) => s.board.green.some((p) => p < 200), 670)
  check(
    '方向键转向',
    up.board.green.some((p) => p < 200),
    '按 ArrowUp 后没有向上移动',
  )
  await key('Space')
  await pause(85)
  const paused = await record('暂停')
  await pause(475)
  const still = await record('等待')
  check(
    '空格暂停',
    position(paused.board) === position(still.board) &&
      still.board.green.length > 0 &&
      !line(still).over,
    '按空格后位置没有保持静止',
  )
  await key('Space')
  const resume = await until(
    '继续',
    (s) => Math.min(...s.board.green) < Math.min(...still.board.green),
    780,
  )
  check(
    '空格继续',
    Math.min(...resume.board.green) < Math.min(...still.board.green),
    '再次按空格后未继续向上移动',
  )
  // Navigate from a visual frame, re-plan after each movement and never alter the page.
  let current = resume,
    head = Math.min(...current.board.green),
    direction = -20
  const movements = [
    [1, 'ArrowRight'],
    [-1, 'ArrowLeft'],
    [-20, 'ArrowUp'],
    [20, 'ArrowDown'],
  ]
  for (let tick = 0; tick < 44 && current.score === 0; tick++) {
    const cells = current.board.green,
      food = current.board.red[0]
    const queue = [[head, 0]],
      seen = new Set(cells)
    let move = 0
    for (const [id, first] of queue) {
      if (id === food) {
        move = first
        break
      }
      for (const [delta] of movements) {
        const n = id + delta
        if (
          n < 0 ||
          n >= 400 ||
          Math.abs((id % 20) - (n % 20)) > 1 ||
          seen.has(n)
        )
          continue
        seen.add(n)
        queue.push([n, first || delta])
      }
    }
    if (!move) break
    const command = movements.find(([d]) => d === move)[1]
    await key(command)
    const next = await until(
      command,
      (s) => position(s.board) !== position(current.board) || line(s).over,
      620,
    )
    const newHead = next.board.green.find((n) => !cells.includes(n))
    if (newHead !== head + move || line(next).over)
      throw Error('追踪果实时方向键无效或移动异常。' + command)
    direction = move
    head = newHead
    current = next
  }
  check(
    '吃果实、增长和加分',
    current.score >= 1 &&
      current.board.green.length === 3 + current.score &&
      current.board.red.length === 1 &&
      !current.board.green.includes(current.board.red[0]),
    '追到果实后应增加一分、增长一格并出现新果实',
  )
  const dead = await until('撞墙', (s) => line(s).over, 4800)
  const edge = (n) =>
    direction === -20
      ? n < 20
      : direction === 20
        ? n >= 380
        : direction === 1
          ? n % 20 === 19
          : n % 20 === 0
  check(
    '撞墙结束',
    line(dead).over && dead.board.green.some(edge),
    '到达边界应停住并在画布外显示游戏结束',
  )
  await pause(475)
  const end = await record('结束后等待')
  check(
    '结束后停住',
    position(end.board) === position(dead.board) && line(end).over,
    '撞墙结束后仍在移动',
  )
  await key('r')
  const reset = await until(
    '重开',
    (s) => s.score === 0 && !line(s).over && s.board.green.length === 3,
    680,
  )
  check(
    'R 重开并清零',
    reset.score === 0 &&
      !line(reset).over &&
      reset.board.green.length === 3 &&
      reset.board.red.length === 1,
    '按小写 r 后没有恢复三格蛇、果实与零分',
  )
  await key('ArrowDown')
  await pause(460)
  const down = await record('重开后转向')
  check(
    '重开后可操作',
    down.board.green.some((p) => p >= 220),
    '重开后按下方向键没有移动，检查计时器与状态重置',
  )
}
async function exercise({ read, key, click, check, pause, trace }, plan, strict) {
  await pause(160)
  let s = await read()
  check('内容可见', s.visual, '页面没有可见内容，检查 CSS、脚本与绘制')
  const actions = plan?.length
    ? plan
    : s.buttons.length
      ? [{ click: s.buttons[0].label }]
      : []
  for (const step of actions) {
    const prior=s, before=shape(s)
    if (step.key) await key(step.key)
    else {
      const exact=s.buttons.filter(b=>b.label===step.click)
      const candidates=exact.length||step.exact?exact:s.buttons.filter(b=>b.label.includes(step.click))
      const b=strict&&candidates.length!==1?null:candidates[0]
      check(
        '定位控件',
        !!b,
        '未找到按钮 ' +
          step.click +
          '；可见按钮 ' +
          s.buttons
            .map((b) => b.label)
            .join(' | ')
            .slice(0, 220),
      )
      await click(b)
    }
    await pause(330)
    s = await read()
    for(let attempt=0;strict && attempt<4 && !visibleChange(prior,s,step);++attempt){
      await pause(200)
      s=await read()
    }
    const changed = strict ? visibleChange(prior,s,step) : shape(s) !== before
    trace.push({ action: step.key || step.click, changed,
      ...(strict&&!changed&&step.expect?{expected:step.expect,step:trace.length+1}:{}),
    })
    check(
      step.key ? '按键 ' + step.key : '点击 ' + step.click,
      strict ? changed : step.expect
        ? s.text.includes(step.expect) || s.values.includes(step.expect)
        : !step.change || changed,
      step.expect ? '未看到预期文本 ' + step.expect : '操作没有产生可见变化',
    )
  }
  if (!actions.length) {
    await key('Tab')
    await pause(130)
    await read()
    trace.push({ action: 'Tab' })
    check('键盘浏览', true)
  }
  await pause(280)
}
export async function testPreview(
  source,
  { signal, snake = false, plan = [], requireChange = false } = {},
) {
  signal?.throwIfAborted()
  const checks = [],
    trace = [],
    errors = []
  const check = (label, ok, why) => {
    if (errors.length) throw Error(errors[0])
    if (!ok) throw Error(label + '未通过。' + why)
    checks.push(label)
  }
  const partition = 'qa-' + randomUUID()
  const url = 'ascend-preview://offline/' + randomUUID() + '/index.html'
  const ses = session.fromPartition(partition, { cache: false })
  ses.setPermissionRequestHandler((_w, _p, reply) => reply(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (e) => e.preventDefault())
  let used = false
  ses.protocol.handle('ascend-preview', (req) => {
    if (used || req.url !== url || req.method !== 'GET')
      return new Response('', { status: 404 })
    used = true
    return previewResponse(source)
  })
  ses.webRequest.onBeforeRequest((d, reply) =>
    reply({
      cancel:
        !(d.resourceType === 'mainFrame' && !used && d.url === url) &&
        !/^(data|blob):/.test(d.url),
    }),
  )
  const win = new BrowserWindow({
    show: false,
    width: 1040,
    height: 820,
    useContentSize: true,
    skipTaskbar: true,
    webPreferences: {
      session: ses,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      disableDialogs: true,
      backgroundThrottling: false,
    },
  })
  const w = win.webContents
  w.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.on('will-navigate', (e) => e.preventDefault())
  const dbg = w.debugger
  const send = (cmd, data = {}) => dbg.sendCommand(cmd, data)
  const read = async () => {
    if (errors.length) throw Error(errors[0])
    const s = await w.executeJavaScriptInIsolatedWorld(838, [
      { code: '(' + observe.toString() + ')()' },
    ])
    if (!s) throw Error('页面无响应')
    return s
  }
  const key = async (code) => {
    const vk = keys[code] ?? code.toUpperCase().charCodeAt(0)
    const props = {
      code: code.length === 1 ? 'Key' + code.toUpperCase() : code,
      key: code === 'Space' ? ' ' : code,
      windowsVirtualKeyCode: vk,
    }
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...props })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...props })
  }
  const click = async ({ x, y }) => {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', {
        type,
        x,
        y,
        button: 'left',
        clickCount: 1,
      })
  }
  const abort = new AbortController()
  const combined = signal
    ? AbortSignal.any([signal, abort.signal])
    : abort.signal
  const timer = setTimeout(
    () => abort.abort(Error('预览超时，检查死循环或阻塞脚本。')),
    22000,
  )
  const destroy = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  const pause = (ms) => wait(ms, undefined, { signal: combined })
  const stopped = new Promise((_, reject) =>
    combined.addEventListener(
      'abort',
      () => {
        reject(combined.reason)
        destroy()
      },
      { once: true },
    ),
  )
  async function exercisePage() {
    // Attach DevTools only after Chromium creates the initial renderer.
    await w.loadURL('about:blank')
    dbg.attach('1.3')
    dbg.on('message', (_, method, p) => {
      if (errors.length > 4) return
      if (method === 'Runtime.exceptionThrown') {
        const e = p.exceptionDetails
        errors.push(
          '脚本异常 ' +
            (e.exception?.description ?? e.text).split('\n')[0].slice(0, 280),
        )
      }
      if (method === 'Runtime.consoleAPICalled' && p.type === 'error')
        errors.push(
          'console.error ' + String(p.args[0]?.value ?? '').slice(0, 180),
        )
      if (
        method === 'Log.entryAdded' &&
        p.entry.level === 'error' &&
        p.entry.source === 'security'
      )
        errors.push('离线沙箱拒绝了外部资源或不支持的操作。')
    })
    await send('Runtime.enable')
    await send('Log.enable')
    await w.loadURL(url)
    await pause(60)
    check('打开离线预览', used && w.getURL() === url, '预览未成功打开')
    const api = { read, key, click, pause, check, trace }
    if (snake) await playSnake(api)
    else await exercise(api, plan, requireChange)
    check('脚本运行无异常', !errors.length, '检测到脚本异常')
  }
  try {
    await Promise.race([stopped, exercisePage()])
    return { ok: true, checks, trace }
  } catch (e) {
    signal?.throwIfAborted()
    return {
      ok: false,
      checks,
      trace,
      error: diagnostic(e.message).slice(0, 380),
    }
  } finally {
    clearTimeout(timer)
    destroy()
    abort.abort()
    ses.protocol.unhandle('ascend-preview')
    ses.webRequest.onBeforeRequest(null)
  }
}
