import {imageComposer} from './composer-image.mjs'
import {photoTarget} from '../core/photo-target.mjs'
import {deviceTest} from './device-comparison.mjs'
import {backends as backendNames} from '../platform/backends.mjs'
import {tr, initLocale, english, statusText} from './locale.mjs'
import {cacheLines} from '../core/cache.mjs'
import {describeSteps,outcome,outputHint,stepTitle} from './tool-history.mjs'
import {githubIntent,projectCheck} from '../core/intent.mjs'
import {reviewHeader,reviewGroup,groupCount,reviewActions,declinedNote} from './tool-review.mjs'
import { desktopPanel } from './desktop.mjs'
import {requestPath} from '../models/api-address.mjs'
import { setupCatalog } from './catalog.mjs'
import { createDock, toolFields } from './work-dock.mjs'
import { fileReferences } from './file-references.mjs'
import {toolLabel} from './tool-label.mjs'
initLocale()
import {defaultTokens,maxWindow} from '../models/model-settings.mjs'
import {
  maskSecrets,
  displayText,
  diagnostic,
  folderLabel,
} from '../core/privacy.mjs'
import {readList} from './read-link.mjs'
import icons from './vendor/icons.mjs'
import { md } from './markdown.mjs'
import { openTool } from './tool-run.mjs'
document.addEventListener('click', (e) => {
  const link = e.target.closest('.prose a')
  if (!link) return
  e.preventDefault()
  try {
    const href = link.getAttribute('href')
    if (!/^https?:/i.test(href) && (/\.html?$/i.test(href)||/^(?:\.\/)?src\/App\.tsx$/.test(href))) {
      const target = decodeURIComponent(href)
        .replace(/^\.\//, '')
        .replaceAll('\\', '/')
      const s = current()
      for (const m of [...s.messages].reverse()) {
        if(target==='src/App.tsx'&&m.flow?.kind!=='react')continue
        const change = m.changes?.find(
          (c) => !c.undone && c.path.replaceAll('\\', '/') === target,
        )
        if (change)
          return openPage(change.path, {
            id: s.id,
            messageId: m.id,
            changeId: change.id,
          })
      }
      return toast(target==='src/App.tsx'
        ? (english?'Open the generated React project card.':'请点击已生成的 React 项目卡片。')
        : tr('请点击已生成的 HTML 文件卡片。'),true)
    }
    const url = new URL(href)
    if (decodeURI(href).includes('?…') || decodeURI(href).includes('••••'))
      return toast(tr('地址含有已遮盖的参数，请核对原文。'), true)
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw Error()
    confirmAction(tr('在系统浏览器打开链接'), url.href, () =>
      invoke('visit', { href: url.href,id:selected }),
    )
  } catch {
    toast(tr('仅支持打开完整的 HTTP 或 HTTPS 网页地址。'), true)
  }
})
const $ = (id) => document.getElementById(id)
const root = window.studio
desktopPanel(root,()=>current(),english)
const macApiHint = tr('导入本地 GGUF，或通过 API 连接模型。')
if (root.macOS) {
  for (const [id, key] of [['create-session', 'N'], ['command', 'K'], ['dock-toggle', 'J']]) {
    const button = $(id)
    button.title = button.title.replace(/Ctrl\s*\+?\s*/, '⌘')
    button.setAttribute('aria-keyshortcuts', `Meta+${key} Control+${key}`)
  }
  $('create-session').querySelector('kbd').textContent = '⌘N'
  // The upstream ACP picker and Codex OAuth launcher require Windows binaries.
  $('add-agent').disabled = true
  $('add-agent').title = tr('当前版本仅支持 Windows 版 ACP 扩展。')
  const local = document.querySelector('.welcome-actions [data-go="models"]')
  local.querySelector('strong').textContent = tr('模型与 API')
  local.querySelector('small').textContent = tr('下载模型')
}
const names = {
  workspace: tr('工作台'),
  models: tr('模型与 API'),
  library: tr('技能与指令'),
  mcp: tr('MCP 工具'),
}
const outcomes = {
  running: tr('执行中'),
  completed: tr('已完成'),
  partial: tr('部分完成'),
  failed: tr('失败'),
  interrupted: tr('已停止'),
  declined: english?'Not approved':'未获批准',
  paused: tr('待续写'),
  inProgress: tr('执行中'),
}
let state,
  selected,
  view = 'workspace',
  timer,
  servers = null,
  shownApprovals
const iconsNS = 'http://www.w3.org/2000/svg'
// Custom two-tone, 24-point symbols. Keep the accessible name on the control.
const pathNode = (d, attrs = {}) => ['path', { d, ...attrs }]
const tinted = (d) =>
  pathNode(d, { fill: 'currentColor', 'fill-opacity': 0.14, stroke: 'none' })
const studioSymbols = {
  DeskPane: [
    tinted('M3 6Q3 4 6 4H9V20H6Q3 20 3 17Z'),
    ['rect', { x: 2.5, y: 3.5, width: 19, height: 17, rx: 4 }],
    pathNode('M9 4V20M5.5 8H6'),
  ],
  ModelStack: [
    tinted('M12 2 22 7 12 12 2 7Z'),
    pathNode(
      'M11 2.8q1-.5 2 0l8 4q1 .6 0 1.2l-8 4q-1 .5-2 0L3 8q-1-.6 0-1.2zM3 12l8 4q1 .5 2 0l8-4M3 16.4l8 4q1 .5 2 0l8-4',
    ),
  ],
  ToolHub: [
    pathNode(
      'M12 7.8V12M5.4 16.2v-1.5A2.7 2.7 0 0 1 8.1 12h7.8a2.7 2.7 0 0 1 2.7 2.7v1.5',
    ),
    ...[
      [12, 5.1],
      [5.4, 18.4],
      [18.6, 18.4],
    ].map(([cx, cy]) => [
      'circle',
      { cx, cy, r: 2.65, fill: 'currentColor', 'fill-opacity': 0.16 },
    ]),
  ],
  SkillCard: [
    tinted('M4 5H17V20H4Z'),
    pathNode(
      'M10.5 3.5H7a3 3 0 0 0-3 3v11.8a2.4 2.4 0 0 1 2.4-2.4H18M4 18.3a2.3 2.3 0 0 0 2.4 2.3H18v-7M8 8.2h2M8 12h4M17.5 2.2c.6 3.4 1.45 4.3 4.5 5-3.05.65-3.9 1.5-4.5 4.85-.6-3.35-1.45-4.2-4.5-4.85 3.05-.7 3.9-1.6 4.5-5Z',
    ),
  ],
  MemoryMark: [
    tinted('M5 5H19V21L12 17 5 21Z'),
    pathNode(
      'M14.4 3H7.8A2.8 2.8 0 0 0 5 5.8v13.8q0 1.9 1.65 1L12 17l5.35 3.6q1.65.9 1.65-1V12M9 9.1h3.5M9 12.5h6',
    ),
    pathNode(
      'M19.1 1.7q.55 3.15 3.55 3.8-3 .55-3.55 3.8-.65-3.25-3.6-3.8 2.95-.65 3.6-3.8Z',
      { fill: 'currentColor', stroke: 'none' },
    ),
  ],
  BranchArrow: [
    tinted('M9 19a3 3 0 1 1 6 0 3 3 0 1 1-6 0'),
    pathNode(
      'M12 16.5c0-6.5-7-3.2-7-9V4M12 16.5c0-6.5 7-3.2 7-9V4M2 6.5l3-3 3 3M16 6.5l3-3 3 3',
    ),
    ['circle', { cx: 12, cy: 19, r: 2.45 }],
  ],
}
function icon(name) {
  const svg = document.createElementNS(iconsNS, 'svg')
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }))
    svg.setAttribute(k, v)
  if (studioSymbols[name]) svg.dataset.symbol = name
  for (const [tag, attrs] of studioSymbols[name] ?? icons[name]) {
    const node = document.createElementNS(iconsNS, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    svg.append(node)
  }
  return svg
}
for (const n of document.querySelectorAll('[data-i]'))
  n.replaceWith(icon(n.dataset.i))
const ico = (symbol, title, fn) => {
  const b = button('', fn, 'icon')
  b.title = title
  b.ariaLabel = title
  b.append(icon(symbol))
  return b
}
const controls = $('session-controls')
installOptics()
function installOptics() {
  const defs = document.createElementNS(iconsNS, 'svg')
  defs.setAttribute('aria-hidden', 'true')
  defs.setAttribute('class', 'optical-defs')
  document.body.append(defs)
  const glass = [
    [controls, 'lens-tools', 22, 7],
    [$('engine-pill'), 'lens-model', 18, 6],
    [document.querySelector('.rail'), 'lens-panel', 0, 7],
  ]
  for (const [surface, name, radius, depth] of glass) {
    const node = (type, props) => {
      const el = document.createElementNS(iconsNS, type)
      for (const [k, v] of Object.entries(props)) el.setAttribute(k, v)
      return el
    }
    const filter = node('filter', {
      id: name,
      x: '0%',
      y: '0%',
      width: '100%',
      height: '100%',
      'color-interpolation-filters': 'sRGB',
    })
    const field = node('feImage', {
      x: 0,
      y: 0,
      width: '100%',
      height: '100%',
      preserveAspectRatio: 'none',
      result: 'field',
    })
    filter.append(
      field,
      node('feDisplacementMap', {
        in: 'SourceGraphic',
        in2: 'field',
        scale: depth * 2,
        xChannelSelector: 'R',
        yChannelSelector: 'G',
      }),
    )
    defs.append(filter)
    let last = ''
    const rebuild = () => {
      const width = surface.offsetWidth,
        height = surface.offsetHeight
      if (!width || !height || last === width + 'x' + height) return
      last = width + 'x' + height
      const c = document.createElement('canvas')
      c.width = width
      c.height = height
      const ctx = c.getContext('2d')
      const map = ctx.createImageData(width, height)
      const r = Math.min(radius, width / 2, height / 2)
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const dx = x + 0.5 - width / 2,
            dy = y + 0.5 - height / 2
          const nx = Math.max(0, Math.abs(dx) - width / 2 + r) * Math.sign(dx)
          const ny = Math.max(0, Math.abs(dy) - height / 2 + r) * Math.sign(dy)
          const length = Math.hypot(nx, ny)
          const t = Math.max(0, Math.min(1, (r - length) / depth))
          const gain = (-122 * Math.sin(Math.PI * Math.sqrt(t))) / (length || 1)
          const i = (y * width + x) * 4
          map.data[i] = 128 + gain * nx
          map.data[i + 1] = 128 + gain * ny
          map.data[i + 3] = 255
        }
      ctx.putImageData(map, 0, 0)
      field.setAttribute('href', c.toDataURL())
    }
    new ResizeObserver(rebuild).observe(surface)
  }
}
for (const b of controls.querySelectorAll('button.icon')) {
  b.dataset.hint = b.getAttribute('aria-label')
  b.removeAttribute('title')
}
const staticGlass = window.matchMedia(
  '(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active)',
)
controls.addEventListener('pointermove', (e) => {
  if (staticGlass.matches || e.pointerType === 'touch') return
  const r = controls.getBoundingClientRect()
  controls.style.setProperty('--beam', Math.round(e.clientX - r.left) + 'px')
})
controls.addEventListener('pointerleave', () =>
  controls.style.removeProperty('--beam'),
)
const policies = {
  auto: tr('自动'),
  chat: tr('仅对话'),
  plan: tr('只读规划'),
  research: tr('调研'),
  build: tr('编写'),
}
const protocols = {
  ollama: 'Ollama',
  chat: 'Chat Completions',
  responses: 'Responses',
  anthropic: 'Messages',
  gemini: 'Gemini',
}
const describe = {
  auto: tr('自动选择工具，写入文件和调用外部工具前会请你确认。'),
  chat: tr('使用对话、允许的项目记忆和附件，不调用工具。'),
  plan: tr('可以列目录、读取和搜索项目文本。禁用写入、命令和 MCP。'),
  research: tr('项目文本只读。调用 MCP 需逐次确认，工具本身可能修改外部数据。'),
  build:
    tr('可编辑文件、运行项目检查和使用 MCP。文件写入前预览差异，独立检查另行授权。'),
}
const presets = {
  自定义服务: ['', 'chat', 'none'],
  'Ascend Studio': ['http://127.0.0.1:11440/v1', 'chat', 'none'],
  'LM Studio': ['http://127.0.0.1:1234/v1', 'chat', 'none'],
  Ollama: ['http://127.0.0.1:11434', 'ollama', 'none'],
  'Ollama · OpenAI': ['http://127.0.0.1:11434/v1', 'chat', 'none'],
  'llama.cpp': ['http://127.0.0.1:8080/v1', 'chat', 'none'],
  vLLM: ['http://127.0.0.1:8000/v1', 'chat', 'none'],
  OpenAI: ['https://api.openai.com/v1', 'responses', 'key'],
  DeepSeek: ['https://api.deepseek.com', 'chat', 'key'],
  Anthropic: ['https://api.anthropic.com/v1', 'anthropic', 'key'],
  Gemini: ['https://generativelanguage.googleapis.com/v1beta', 'gemini', 'key'],
  'Pollinations · 公开接口': [
    'https://text.pollinations.ai/openai',
    'chat',
    'none',
  ],
  OpenRouter: ['https://openrouter.ai/api/v1', 'chat', 'key'],
  阿里云百炼: [
    'https://dashscope.aliyuncs.com/compatible-mode/v1',
    'chat',
    'key',
  ],
  硅基流动: ['https://api.siliconflow.cn/v1', 'chat', 'key'],
}
const entries = Object.entries
const opts = (sel, items) =>
  sel.replaceChildren(
    ...entries(items).map(([id, name]) => new Option(name, id)),
  )
const connection = (id) => state.connections.find((x) => x.id === id) ??
  state.clients?.find(c=>c.id===id && c.installed)
const labelFor = (id) =>
  id === 'local'
    ? state.engine
      ? diagnostic(state.engine.model)
      : tr('本地模型未启动')
    : diagnostic(connection(id)?.label ?? tr('连接已移除'))
const builtinTools = () => [
  ...(state.browserEnabled ? ['browser'] : []),
  ...(state.localKit ? ['studio_local'] : []),
]
const serverLabel = (name) =>
  name === 'browser'
    ? tr('Playwright 浏览器')
    : name === 'studio_local'
      ? tr('工作区工具')
      : name
const available = () => [
  ...builtinTools(),
  ...state.servers.filter((v) => v.enabled).map((v) => v.name),
]
let selectedFolder = ''
let archived = false,
  creating,
  apiId
const templates = [
  [
    'FileSearch',
    tr('熟悉项目'),
    tr('阅读工作区的目录和文档，找出入口、主要模块、依赖和测试方式。给出带路径的项目导览。'),
  ],
  [
    'ListChecks',
    tr('拆解任务'),
    tr('先确认需求和现状，再按依赖列出可执行步骤、风险及每一步的验收标准。任务如下\n'),
  ],
  [
    'Globe',
    tr('浏览器核验'),
    tr('通过浏览器 MCP 打开以下网址，读取页面快照，核对关键信息并注明来源和访问限制。\n'),
  ],
  [
    'CodeXml',
    tr('修改与验证'),
    tr('先复现下面的问题，再给出最小修改并验证。列出影响范围、改动文件和剩余风险。\n'),
  ],
  [
    'ClipboardList',
    tr('审查变更'),
    tr('从正确性、回归风险、边界条件和测试覆盖四个方面审查以下改动。按严重程度列出具体文件、位置和依据。\n'),
  ],
  [
    'ScrollText',
    tr('整理交付'),
    tr('根据已有执行记录，按已完成、测试证据、阻塞事项和下一步整理交付说明。把未经验证的内容单独列出。'),
  ],
]
function confirmAction(title, body, fn) {
  $('confirm-title').textContent = title
  $('confirm-body').textContent = body
  $('confirm-action').onclick = () => {
    $('confirm-dialog').close()
    void fn()
  }
  $('confirm-dialog').showModal()
}
function insert(text, files) {
  if (!current()) {
    toast(tr('请先新建会话'), true)
    return
  }
  go('workspace')
  if (files?.length && !references.add(files)) return
  $('prompt').value = [$('prompt').value, text].filter(Boolean).join('\n\n')
  $('prompt').focus()
  $('prompt').dispatchEvent(new Event('input'))
}
function drawHistory() {
  const query = $('search').value.trim().toLowerCase()
  const matches = state.sessions
    .filter(
      (s) =>
        !!s.archived === archived &&
        (!query ||
          s.title.toLowerCase().includes(query) ||
          s.messages.some((m) => m.text?.toLowerCase().includes(query))),
    )
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        (b.messages.at(-1)?.created ?? b.created) -
          (a.messages.at(-1)?.created ?? a.created),
    )
  $('history-title').textContent =
    (archived ? tr('已归档') : tr('最近会话')) + '  ' + matches.length
  $('session-list').replaceChildren(
    ...matches.map((s) => {
      const b = button('', () => selectSession(s.id), 'session')
      b.title = diagnostic(tr(s.title))
      if (s.id === selected) {
        b.classList.add('current')
        b.setAttribute('aria-current', 'true')
      }
      b.append(el('strong', '', (s.pinned ? '★ ' : '') + diagnostic(tr(s.title))))
      const tail=s.messages.at(-1)
      const flag=state.approvals.some(item=>item.sessionId===s.id)?tr('待确认'):
        s.id===state.running?tr('执行中'):s.queue?.length?tr('队列已暂停'):
        tail?.state==='partial'?tr('部分完成'):tail?.state==='paused'?tr('待续写'):tail?.state==='failed'?tr('失败'):''
      if(flag)b.append(el('small','session-flag',flag))
      return b
    }),
  )
  if (!matches.length)
    $('session-list').append(
      el(
        'small',
        'no-sessions',
        query
          ? tr('未找到匹配会话')
          : archived
            ? tr('没有归档会话')
            : tr('新任务会保存在此处'),
      ),
    )
}
function selectSession(id) {
  if($('session-menu').matches(':popover-open')) $('session-menu').hidePopover()
  selected = id
  if (id) localStorage.setItem('recent', id)
  $('prompt').value = id ? (localStorage.getItem('draft:' + id) ?? '') : ''
  go('workspace')
  $('transcript').scrollTop = $('transcript').scrollHeight
  focusComposer()
}
function focusComposer() {
  const id = selected
  $('prompt').focus({ preventScroll: true })
  requestAnimationFrame(() => {
    if (
      selected === id &&
      view === 'workspace' &&
      document.activeElement === document.body &&
      !document.querySelector('dialog[open],:popover-open')
    )
      $('prompt').focus({ preventScroll: true })
  })
}
function chooseTools(container, chosen) {
  const boxes = available().map((name) => {
    const label = el('label', 'tick')
    const input = el('input')
    input.type = 'checkbox'
    input.name = 'tools'
    input.value = name
    input.checked = chosen?.includes(name) ?? builtinTools().includes(name)
    label.append(input, document.createTextNode(serverLabel(name)))
    return label
  })
  $(container).replaceChildren(...boxes)
  if (!boxes.length)
    $(container).append(el('small', 'muted', tr('暂无启用的服务器')))
}
function explainMode() {
  $('mode-info').textContent = describe[$('policy').value]
  $('tool-picks').hidden = ['chat', 'plan'].includes($('policy').value)
}
const roleLabels = {
  analysis: tr('分析'),
  research: tr('调研'),
  code: tr('代码'),
  review: tr('复核'),
}
function teamValues(form) {
  return {
    roster: form.getAll('roster'),

    useMemory: form.has('useMemory'),
    autoMemory: form.has('autoMemory'),
  }
}
function teamForm(container, provider, s, edit = false) {
  const box = el('details', 'team-form')
  box.open = edit
  const sum = el('summary', '')
  const label = el('strong', '', tr('自动协作'))
  const count = el('span', '')
  sum.append(icon('Workflow'), label, count, icon('ChevronDown'))
  box.append(
    sum,
    el(
      'p',
      '',
      tr('复杂开发任务在独立目录并行改码和执行测试。审核合并差异后写回项目。远程模型会接收任务相关代码，请仅选择可信服务。'),
    ),
  )
  const rows = [
    ['local', provider === 'local' && s ? modelName(s) : labelFor('local')],
    [
      'helper',
      tr('本地协作 · ') + (partnerFor(s)?.model ?? tr('加载第二个模型后可用')),
    ],
    ...state.clients.filter(c=>c.installed).map(c=>[c.id,tr('客户端 · ')+c.label]),
    ...state.connections.map((c) => [
      c.id,
      (c.local ? tr('本机 · ') : tr('远程 · ')) +
        diagnostic(c.label === c.model ? c.label : c.label + ' / ' + c.model),
    ]),
  ]
  rows.sort((a, b) => Number(b[0] === provider) - Number(a[0] === provider))
  function refresh() {
    const n = [...box.querySelectorAll('input[name=roster]:checked')].filter(
      (i) =>
        i.value === 'helper'
          ? partnerFor(s)
          : i.value === 'local'
            ? state.engine
            : true,
    ).length
    count.textContent = n ? tr('主模型 + ') + n + tr(' 个协作模型') : tr('主模型独立分工')
  }
  for (const [id, name] of rows) {
    const row = el('div', 'team-row')
    const pick = el('label', 'tick')
    if (id === provider) pick.append(icon('Cpu'))
    else {
      const check = el('input')
      check.type = 'checkbox'
      check.name = 'roster'
      check.value = id
      check.checked = s?.roster?.includes(id) ?? id === 'helper'
      check.onchange = refresh
      pick.append(check)
    }
    pick.append(el('span', 'path', (id === provider ? tr('主模型 · ') : '') + name))
    pick.title = name
    row.append(pick)
    box.append(row)
  }
  refresh()
  const mem = el('label', 'tick')
  const use = el('input')
  use.name = 'useMemory'
  use.type = 'checkbox'
  use.checked = s?.useMemory !== false
  mem.append(use, document.createTextNode(tr('使用项目记忆')))
  const extra = (name, label) => {
    const item = el('label', 'tick'),
      check = el('input')
    check.name = name
    check.type = 'checkbox'
    check.checked = s?.[name] !== false
    item.append(check, document.createTextNode(label))
    return item
  }
  $(container).replaceChildren(
    box,

    extra('autoMemory', tr('自动更新项目记忆')),
    mem,
  )
}
function renderFlow(article, m, s) {
  const flow = m.flow
  const box = el('section', 'flow')
  const phases = {
    planning: tr('拆解目标'),
    testing: tr('运行测试'),
    repairing: tr('自动修复'),
    reviewing: tr('等待合并确认'),
    working: tr('协作执行'),
    merging: tr('核对与汇总'),
    completed: tr('协作完成'),
    partial: tr('部分完成'),
    interrupted: tr('协作停止'),
    paused: tr('待续写'),
    failed: tr('未能完成'),
  }
  const status = { ...outcomes, waiting: tr('等待依赖'), skipped: tr('已跳过') }
  if (flow.tasks.length || flow.phase === 'planning') {
    const head = el('div', 'flow-head')
    head.append(
      icon('Workflow'),
      el(
        'strong',
        '',
        flow.phase === 'completed' && flow.saved?.length
          ? tr('已合并 ') +
              flow.saved.length +
              tr(' 个文件 · ') +
              (flow.verified ? flow.verified + tr(' 项测试通过') : tr('仅完成语法检查'))
          : phases[flow.phase],
      ),
      el(
        'span',
        '',
        flow.tasks.length
          ? [
              flow.tasks.filter((t) => t.status === 'completed').length +
                '/' +
                flow.tasks.length +
                tr(' 任务'),
              flow.peak > 1 ? tr('峰值并行 ') + flow.peak : '',
              flow.plan === 'preview'
                ? tr('预览验证')
                : flow.plan === 'contracts'
                  ? tr('文件分工')
                  : flow.plan === 'rules'
                    ? tr('规则拆解')
                    : tr('模型拆解'),
            ]
              .filter(Boolean)
              .join(' · ')
          : tr('在分析目标与依赖'),
      ),
    )
    box.append(head)
    for (const t of flow.tasks) {
      const d = el('details', 'step')
      d.dataset.key = m.id + t.id
      d.dataset.status = t.status
      const summary = el('summary', '')
      summary.append(
        icon(
          { completed: 'CircleCheck', running: 'Play', waiting: 'Clock3' }[
            t.status
          ] ?? 'CircleAlert',
        ),
      )
      const desc = el('div', '')
      desc.append(
        el('b', '', diagnostic(tr(t.title))),
        el(
          'small',
          '',
          [
            roleLabels[t.role],
            t.attempts.length > 1
              ? t.attempts.map((a) => diagnostic(a.model)).join(' → ')
              : diagnostic(t.model),
            t.deps.length ? tr('依赖 ') + t.deps.join('、') : '',
            t.attempts.length > 1 ? tr('已重试') : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      summary.append(
        desc,
        el(
          'span',
          '',
          [
            status[t.status],
            t.finished && ((t.finished - t.started) / 1000).toFixed(1) + ' s',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        icon('ChevronDown'),
      )
      d.append(summary, el('p', '', diagnostic(t.goal)))
      for (const a of t.attempts) {
        if (a.http) {
          const facts = [
            a.remote ? tr('远程 API') : tr('本地 API'),
            'HTTP ' + a.http.status,
            diagnostic(a.http.servedModel ?? a.model),
            a.tokens && Number.isFinite(a.tokens.input)
              ? a.tokens.input + tr(' 输入 / ') + a.tokens.output + tr(' 输出')
              : null,
          ]
          d.append(el('p', 'merge-note', facts.filter(Boolean).join(' · ')))
        }
        if (a.error)
          d.append(el('p', 'flow-alert', diagnostic(a.model + ' · ' + a.error)))
      }
      if (t.output || t.error)
        d.append(el('pre', '', diagnostic(t.output ?? t.error)))
      box.append(d)
    }
  }
  for (const page of flow.pages ?? []) {
    for (const [i, round] of page.rounds.entries()) {
      const d = el('details', 'step')
      d.dataset.key = m.id + page.path + i
      d.dataset.status = round.ok ? 'completed' : 'failed'
      const head = el('summary')
      head.append(
        icon(round.ok ? 'CircleCheck' : 'CircleAlert'),
        el(
          'b',
          '',
          (i ? tr('复验 ') + i : tr('首次预览')) + ' · ' + folderLabel(page.path),
        ),
        el('span', '', round.ok ? round.checks.length + tr(' 项通过') : tr('未通过')),
        icon('ChevronDown'),
      )
      d.append(head)
      if (round.checks.length)
        d.append(el('p', '', diagnostic(round.checks.join(' · '))))
      if (round.error) d.append(el('p', 'flow-alert', diagnostic(round.error)))
      if (round.extra)
        d.append(
          el(
            'p',
            '',
            diagnostic(tr('附加操作 · ') + round.extra.checks.join(' · ')),
          ),
        )
      box.append(d)
    }
  }
  if (flow.kind === 'development') {
    const provenance = el('div', 'merge-info')
    provenance.append(
      icon('GitBranch'),
      el('b', '', flow.engine),
      el(
        'span',
        '',
        flow.graph
          ? flow.graph.waves.length +
              tr(' 批 · ') +
              flow.models.length +
              tr(' 个可用模型')
          : tr('准备任务图'),
      ),
    )
    box.append(provenance)
    const labels = {
      symbols: tr('按函数合并与保留导入项'),
      identical: tr('相同变更去重'),
      'import-union': tr('合并导入项'),
      model: tr('模型解决重叠修改'),
      'three-way': tr('三方合并'),
      pending: tr('正在解决冲突'),
      repair: tr('自动返修'),
    }
    for (const c of flow.merges ?? [])
      box.append(
        el(
          'p',
          'merge-note',
          c.path +
            ' · ' +
            (labels[c.method] ?? c.method) +
            (c.line ? tr(' · 第 ') + c.line + tr(' 行') : '') +
            (c.model ? ' · ' + c.model : ''),
        ),
      )
    let history = box
    const done = flow.phase === 'completed' && flow.verified > 0
    if (done && flow.checks.length > 1) {
      history = el('details', 'step verify-history')
      history.dataset.key = m.id + '-history'
      const sum = el('summary')
      sum.append(
        icon('Clock3'),
        el('div', '', tr('开发过程与基线测试')),
        el('span', '', flow.checks.length - 1 + tr(' 条记录')),
        icon('ChevronDown'),
      )
      history.append(sum)
    }
    for (const [i, test] of (flow.checks ?? []).entries()) {
      const d = el('details', 'step verify-row')
      d.dataset.key = m.id + '-check-' + i
      d.dataset.status = test.ok ? 'completed' : 'failed'
      const sum = el('summary')
      sum.append(
        icon(test.ok ? 'CircleCheck' : 'CircleAlert'),
        el('div', '', test.name),
        el('span', '', test.ok ? test.count + tr(' 项通过') : tr('未通过')),
        icon('ChevronDown'),
      )
      d.append(sum, el('pre', '', diagnostic(test.log)))
      ;(i === flow.checks.length - 1 ? box : history).append(d)
    }
    if (history !== box) box.append(history)
    if (flow.saved?.length)
      box.append(el('p', 'merge-note', tr('已写入 ') + flow.saved.join('、')))
  }
  if (m.learning?.length) {
    const b = button(
      (flow.learning?.mode === 'model' ? tr('模型已整理 ') : tr('已自动整理 ')) +
        m.learning.length +
        tr(' 条记忆'),
      () => memoryDialog(),
      'memory-note',
    )
    b.prepend(icon('BrainCircuit'))
    article.append(b)
  }
  for (const w of flow.warnings)
    if(w!=='有操作未成功或被拒绝，请核对工具记录。' ||
      !m.tools?.some(t=>['failed','declined'].includes(t.status)))
      box.append(el('p', 'flow-alert', diagnostic(statusText(w))))
  if (box.childElementCount) {
    if (flow.phase === 'completed' && flow.tasks.length) {
      const log = el('details', 'work-log')
      log.dataset.key = m.id + '-work'
      log.append(
        el(
          'summary',
          '',
          (['html','react'].includes(flow.kind) ? tr('验证记录') : flow.tasks.length + tr(' 项分工')) +
            (flow.verified ? ' · ' + flow.verified + tr(' 项测试通过') : ''),
        ),
        box,
      )
      article.querySelector('.message-head').after(log)
    } else article.querySelector('.message-head').after(box)
  }
  const ctx = m.context
  if (ctx) {
    const row = el('details', 'context-meter')
    row.dataset.key = m.id + '-context'
    const sum = el('summary')
    sum.addEventListener('click',()=>{
      if (!row.open) requestAnimationFrame(()=>{
        if (row.open && row.isConnected)
          row.scrollIntoView({block:row.clientHeight>transcript.clientHeight?'start':'nearest'})
      })
    })
    const percent = Math.min(
      100,
      Math.round(((ctx.measured ?? ctx.estimate) / ctx.window) * 100),
    )
    const n = flow.memoryIds?.length ?? 0
    sum.append(
      icon(n ? 'BrainCircuit' : 'ChevronDown'),
      document.createTextNode(
        n
          ? (flow.retrieval?.hits.some((h) => h.similarity)
              ? tr('语义召回 ')
              : tr('引用 ')) +
              n +
              tr(' 条记忆')
          : tr('本轮详情'),
      ),
    )
    if (n) sum.append(icon('ChevronDown'))
    const usage = m.usage
    row.append(
      sum,
      el(
        'p',
        '',
        [
          m.model && diagnostic(m.model),
          m.duration && (m.duration / 1000).toFixed(1) + tr(' 秒'),
          m.requests && m.requests + tr(' 次推理'),
          usage && (usage.input || usage.output)
            ? usage.input + tr(' 输入 / ') + usage.output + tr(' 输出')
            : '',
          tr('输入占用约 ') + percent + '%',
          ctx.reserved ? tr('单次上限')+' '+ctx.reserved+
            (ctx.outputLimit>ctx.reserved ? ' / '+ctx.outputLimit : '')+' tokens' : '',
          ctx.older ? tr('已压缩 ') + ctx.older + tr(' 轮') : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    )
    for (const line of cacheLines(m.cache,(zh,en)=>english?en:zh))
      row.append(el('p','',line))
    for (const id of flow.memoryIds ?? []) {
      const item = state.memories.find((r) => r.id === id)
      const hit = flow.retrieval?.hits.find((h) => h.id === id)
      const reason =
        hit?.via === 'semantic'
          ? tr('语义召回')
          : hit?.via === 'hybrid'
            ? tr('语义和关键词')
            : tr('关键词或置顶')
      row.append(
        el(
          'p',
          '',
          item ? reason + ' · ' + diagnostic(item.text) : tr('已删除的记忆'),
        ),
      )
    }
    if (n) row.append(button(tr('管理项目记忆'), () => memoryDialog()))
    article.append(row)
  }
}
let editingMemory
function editMemory(item = {}) {
  editingMemory = item.id
  $('memory-text').value = item.text ?? ''
  $('memory-pin').checked = !!item.pinned
  $('memory-share').checked = !!item.shared
  $('memory-save').textContent = item.id ? tr('保存更改') : tr('保存记忆')
  $('memory-reset').hidden = !item.id
}
function memoryDialog(text = '') {
  const s = current()
  $('memory-search').value = ''
  $('memory-scope').textContent = ''
  editMemory({ text })
  listMemories()
  $('memory-dialog').showModal()
  $('memory-text').focus()
}
function listMemories() {
  const scope = current()
    .workspace.replace(/[\\/]+$/, '')
    .toLowerCase()
  const query = $('memory-search').value.toLowerCase()
  const rows = state.memories
    .filter((r) => r.scope === scope && r.text.toLowerCase().includes(query))
    .sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
    )
  $('memory-list').replaceChildren(
    ...rows.map((r) => {
      const row = el('div', 'memory-row')
      const desc = el('div', '')
      desc.append(
        el('p', '', diagnostic(r.text)),
        el(
          'small',
          'muted',
          [
            r.pinned ? tr('优先') : '',
            r.source ?? tr('手动添加'),
            r.revision > 1 ? tr('已更新 ') + (r.revision - 1) + tr(' 次') : '',
            r.shared ? tr('允许远程') : tr('仅本地'),
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      row.append(
        icon(r.pinned ? 'Pin' : 'BookMarked'),
        desc,
        ico('Pencil', tr('编辑记忆'), () => {
          editMemory(r)
          $('memory-text').focus()
        }),
        ico('Trash2', tr('删除记忆'), () =>
          confirmAction(
            tr('删除项目记忆'),
            tr('以后不再召回这条内容。已有对话与导出的文件会保留原文。'),
            async () => {
              if (
                await invoke('deleteMemory', { id: selected, memoryId: r.id })
              ) {
                if (editingMemory === r.id) editMemory()
                listMemories()
              }
            },
          ),
        ),
      )
      return row
    }),
  )
  if (!rows.length)
    $('memory-list').append(
      el('p', '', query ? tr('没有匹配的记忆。') : tr('此项目还没有保存记忆。')),
    )
}
$('memories').onclick = () => memoryDialog()
$('memory-reset').onclick = () => editMemory()
$('memory-search').oninput = listMemories
$('memory-form').onsubmit = async (e) => {
  e.preventDefault()
  const id = await invoke(
    'saveMemory',
    {
      id: selected,
      memoryId: editingMemory,
      text: $('memory-text').value,
      pinned: $('memory-pin').checked,
      shared: $('memory-share').checked,
    },
    e.submitter,
  )
  if (id) {
    editMemory()
    $('memory-search').value = ''
    listMemories()
  }
}

let apiSession
const boundModel = (s) =>
  state.models.find((m) => m.id === (s?.localId ?? (state.engine && state.selectedModel)))
const isLoaded = id => !!id && !!((state.engine && state.selectedModel === id) ||
  (state.helper && state.helperId === id))
const localReady = session => isLoaded(boundModel(session)?.id)
function pictureWorker(s){
  const local=s?.provider==='local'&&localReady(s)?
    (boundModel(s).id===state.helperId?state.helper:state.engine):null
  return photoTarget(s,local,state.localPhotoModel,!s?.offline&&s?.location!=='local'&&
    (!!state.connections.length||!!connection('account-cloud')))
}
const pictures=imageComposer({$,tr,toast,
  refresh:()=>{$('send').disabled=!canSend(current())},
  validate:(id,picture)=>root.invoke('checkPicture',{id,picture}),
  worker:pictureWorker,
})
const partnerFor = (s) =>
  s?.provider === 'local' &&
  s.localId &&
  s.localId === state.helperId &&
  state.helper
    ? state.engine
    : state.helper
const modelName = (s) =>
  s.provider === 'disconnected' ? tr('选择模型') :
  s.provider === 'local'
    ? (boundModel(s) && !localReady(s) ? tr('未加载')+' · ' : '') +
      diagnostic(boundModel(s)?.label ?? tr('选择模型')).replace(/\.gguf$/i, '')
    : (connection(s.provider)?.local ? '' : tr('远程 · ')) +
      diagnostic(connection(s.provider)?.label ?? tr('选择模型'))
const picker = $('model-panel')
const closePicker = () => {
  if (picker.matches(':popover-open')) picker.hidePopover()
}
async function switchChoice(id, provider, localId) {
  closePicker()
  const ok = await invoke('selectModel', { id, provider, localId })
  if (ok && id === selected) {
    $('prompt').focus()
    if (provider !== 'local' && !connection(provider)?.local)
      toast(tr('下次发送前会请你确认远程访问范围。'))
  }
}
let editingLimits
const deviceComparison=deviceTest(invoke)
function refreshLimits() {
  deviceComparison.refresh()
  const {local,active}=editingLimits
  const size=$('window-size').valueAsNumber
  const output=$('output-limit')
  const valid=Number.isSafeInteger(size) && $('window-size').validity.valid
  output.max=valid ? size-1 : ''
  output.placeholder=valid ? tr('自动')+' · '+defaultTokens(local,size) : tr('自动')
  for (const btn of $('limits-presets').children) {
    btn.hidden=!!btn.value && valid && Number(btn.value)>=size
    btn.disabled=btn.hidden || (!!btn.value && !valid)
    btn.setAttribute('aria-pressed',String(btn.value===output.value))
  }
  const restart=active && valid && (active.context!==size ||
    $('backend-choice').value !== editingLimits.placement ||
    $('projector-choice').value !== editingLimits.visionId)
  $('limits-warning').textContent=restart ? tr('将重新加载模型。增大上下文会占用更多内存。')
    : local ? tr('应用于使用此模型的所有对话。') : tr('应用于使用此连接的所有对话。请按服务端实际容量填写。')
  $('limits-save').textContent=restart ? tr('保存并重载') : tr('保存')
}
function projectors(rows,id){
  const options=Object.fromEntries([['',tr('仅文字')],...rows.map(row=>[row.id,displayText(row.label)])])
  if(id&&!Object.hasOwn(options,id))options[id]=tr('已不可用，请重新选择')
  opts($('projector-choice'),options)
  $('projector-choice').value=id||''
}
$('import-vision').onclick=async()=>{
  const current=editingLimits
  if(!current?.local || deviceComparison.running)return
  const result=await invoke('importVision',{id:current.id},$('import-vision'))
  if(result && editingLimits===current){
    projectors(result.choices,result.selected)
    refreshLimits()
  }
}
function runningDevice(active,brief=false) {
  const label=backendNames[active.backend]?.label || active.backend.toUpperCase()
  const path=[label,active.tuning?.hipProfile,active.selection?.fallback && tr('已回退')]
  if(!brief)path.push(active.tuning?.gpu || active.gpu,
    active.selection?.withoutDraft && tr('未使用草稿头'),
    active.context && tr('上下文窗口')+' '+active.context.toLocaleString())
  return path.filter(Boolean).join(' · ')
}
async function editLimits(id, local) {
  closePicker()
  if (state.running || state.loading) return
  const row=(local ? state.models : state.connections).find(x=>x.id===id)
  if (!row) return
  const profile=local ? await invoke('modelProfile',{id}) : null
  if (local && !profile) return
  const active=local && (state.selectedModel===id && state.engine ||
    state.helperId===id && state.helper)
  const values=local ? row.limits : row
  const initial=profile?.context ?? 32768
  const placement=local && row.placement || 'auto'
  const choices = {auto:tr('自动')}
  const packed = profile?.family === 'qwen4-dflash2'
  if (local && !packed) {
    for (const d of await deviceQuery) {
      if (!d.names.length || !Object.hasOwn(backendNames,d.backend)) continue
      const label=backendNames[d.backend].label
      if (d.specialized || !d.adapters?.length)
        choices[d.backend]=label+' · '+(d.adapters?.length ? tr('自动') : d.names[0])
      for(const gpu of d.adapters??[])
        choices[d.backend+'/'+gpu.name]=label+' · '+gpu.description
    }
  }
  if (!Object.hasOwn(choices,placement)) choices[placement]=tr('设备已不可用，请重新选择')
  $('backend-field').hidden=!local || Object.keys(choices).length<2
  opts($('backend-choice'),choices)
  $('backend-choice').value=placement
  $('backend-status').hidden=!active
  $('backend-status').textContent=active ? tr('当前运行')+' · '+runningDevice(active) : ''
  const visionId=local&&row.visionId||''
  $('vision-field').hidden=!profile?.projectors&&!visionId
  projectors(profile?.projectors??[],visionId)
  editingLimits={id,local,active,initial,placement,visionId}
  $('limits-model').textContent=diagnostic(row.label)
  $('continuation-help').textContent=local||row.local ? tr('有正文且预算充足时最多续写两次。简短模式不自动续写。') : tr('有正文且预算充足时最多续写两次，可能产生额外费用。简短模式不自动续写。')
  $('window-size').max=maxWindow(local,profile?.limit)
  $('window-size').value=active?.context ?? values?.context ?? initial
  const output=$('output-limit')
  output.value=values?.explicitMax ? values.max : ''
  $('auto-continue').checked=values?.autoContinue!==false
  const daemon=!local && row.local && row.protocol==='ollama'
  const efforts=daemon?{off:tr('关闭或最低'),provider:tr('跟随模型默认设置')}:
    {off:tr('关闭思考'),low:tr('低'),high:tr('高'),max:tr('最高')}
  opts($('think-effort'),efforts)
  $('think-effort').value=Object.hasOwn(efforts,values?.effort)?values.effort:'off'
  $('effort-field').hidden=!daemon && (local || row.protocol!=='chat' || new URL(row.base).hostname!=='api.deepseek.com')
  $('limits-presets').replaceChildren(...['',1024,2048,4096,8192,16384,32768,65536,98304].map(value=>{
    const b=button(value ? value/1024+'K' : tr('自动'),()=>{
      output.value=value
      refreshLimits()
    },'segment')
    b.type='button'
    b.value=String(value)
    return b
  }))
  const modal=$('limits-dialog')
  modal.querySelector('.modal-status')?.remove()
  deviceComparison.open(id,local && !state.engine && !state.helper && profile.family==='auto' &&
    !profile.experts && Object.keys(choices).filter(k=>k.includes('/')).length>=2,row.calibration)
  refreshLimits()
  modal.showModal()
  output.focus()
  output.select()
}
const limitsButton=(id,local)=>ico('Settings2',tr('模型参数'),()=>editLimits(id,local))
$('limits-form').oninput=refreshLimits
$('limits-reset').onclick=()=>{
  deviceComparison.reset()
  $('backend-choice').value='auto'
  $('projector-choice').value=''
  $('window-size').value=editingLimits.initial
  $('output-limit').value=''
  $('auto-continue').checked=true
  $('think-effort').value='off'
  refreshLimits()
}
$('limits-form').onsubmit=async e=>{
  e.preventDefault()
  if(deviceComparison.running)return
  const {id,local}=editingLimits
  const field=$('output-limit')
  const ok=await invoke('saveLimits',{id,local,calibration:deviceComparison.selection(),visionId:local?$('projector-choice').value:undefined,placement:local ? $('backend-choice').value : undefined,
    context:$('window-size').valueAsNumber,
    max:field.value==='' ? null : field.valueAsNumber,
    autoContinue:$('auto-continue').checked,
    effort:$('think-effort').value,
  },$('limits-save'))
  if (ok) {
    $('limits-dialog').close()
    toast(tr('模型参数已保存。'))
  }
}

async function importWeights(action,source) {
  const result=await invoke(action,{},source)
  if (result?.skipped) toast(tr('已跳过不完整或无效的模型。')+' × '+result.skipped,true)
  return result
}

const defaults = { style: 'balanced', length: 'auto' }
async function replyChange(update) {
  const s = current()
  if (!s || state.running || state.loading) return
  const reply = { ...defaults, ...s.reply, ...update }
  const focus = document.activeElement?.dataset.option
  const ok = await invoke('modifySession', { id: s.id, reply })
  if (ok && s.id === selected && picker.matches(':popover-open')) {
    renderReply(current())
    if (focus) picker.querySelector('[data-option="' + focus + '"]')?.focus()
  }
}
function renderReply(s) {
  const reply = { ...defaults, ...s.reply }
  for (const [key, name, options] of [
    ['style', tr('风格'), { precise: tr('严谨'), balanced: tr('均衡'), creative: tr('创意') }],
    ['length', tr('篇幅'), { short: tr('简短'), auto: tr('自动'), long: tr('详细') }],
  ]) {
    const line = $('reply-' + key)
    const set = el('div', 'segments')
    for (const [value, label] of entries(options)) {
      const b = button(label, () => replyChange({ [key]: value }), 'segment')
      b.dataset.option = value
      b.setAttribute('aria-pressed', String(reply[key] === value))
      set.append(b)
    }
    line.replaceChildren(el('span', '', name), set)
  }
  $('reply-reset').disabled =
    reply.style === 'balanced' && reply.length === 'auto'
}
function positionPicker() {
  const r = $('quick-model').getBoundingClientRect()
  picker.style.left =
    Math.max(12, Math.min(r.left - 6, innerWidth - (document.documentElement.lang==='en'?397:356))) + 'px'
  const edge = $('chat-form').getBoundingClientRect().top
  const top = edge >= 430 ? edge : r.top
  picker.style.bottom = Math.round(innerHeight - top + 9) + 'px'
  picker.style.maxHeight = Math.max(180, top - 67) + 'px'
}
function drawPicker() {
  const s = current()
  if (!s) return
  const list = $('model-choices')
  list.replaceChildren()
  function add(name, detail, type, provider, localId) {
    const active =
      provider === s.provider &&
      (provider !== 'local' || boundModel(s)?.id === localId)
    const row = button(
      '',
      () => switchChoice(s.id, provider, localId),
      'model-choice',
    )
    row.setAttribute('aria-pressed', String(active))
    row.title = diagnostic(name)
    row.append(
      icon(type),
      el('span', 'path', diagnostic(name).replace(/\.gguf$/i, '')),
      el('small', '', detail),
    )
    if (active) row.append(icon('CircleCheck'))
    const line = el('div','model-line')
    line.append(row)
    const local = provider==='local'
    const loaded = local && isLoaded(localId)
    if (loaded || (!local && active)) {
      const detach = button(local ? tr('卸载') : tr('断开'), async () => {
        closePicker()
        const ok = await invoke('detachModel', { id:s.id,provider,localId })
        if (ok) {
          toast(local ? tr('模型已卸载，文件仍保留。') : tr('已断开当前对话，连接配置仍保留。'))
          $('prompt').focus()
        }
      }, 'detach')
      detach.title = local ? tr('释放模型内存，保留文件') : tr('仅断开当前对话，不删除配置')
      line.append(detach)
    }
    if (local || !provider.startsWith('account-'))
      line.append(limitsButton(local ? localId : provider,local))
    list.append(line)
  }
  for (const model of state.models) {
    const loaded = state.selectedModel===model.id && state.engine || state.helperId===model.id && state.helper
    add(model.label, loaded ? runningDevice(loaded,true) : tr('点击加载'), 'ModelStack', 'local', model.id)
  }
  for (const c of state.connections) {
    add(
      c.label === c.model ? c.model : c.label + ' · ' + c.model,
      c.local ? tr('本机 API') : tr('远程 API'),
      c.local ? 'Monitor' : 'Cloud',
      c.id,
    )
  }
  for (const c of state.clients.filter(c=>c.installed))
    add(c.label,tr('客户端'),'Cloud',c.id)
  if (!list.children.length)
    list.append(el('p', 'muted', root.macOS ? macApiHint : tr('导入本地模型，或连接已有的模型服务。')))
  renderReply(s)
  positionPicker()
}
picker.addEventListener('beforetoggle', (event) => {
  if (event.newState === 'open') drawPicker()
})
picker.addEventListener('toggle', () => {
  if (picker.matches(':popover-open'))
    (
      picker.querySelector('.model-choice[aria-pressed=true]') ??
      picker.querySelector('.model-choice,#quick-import:enabled,#quick-api')
    )?.focus()
})
window.addEventListener('resize', () => {
  if (picker.matches(':popover-open')) positionPicker()
})
$('engine-pill').onclick = async () => {
  const s = view === 'workspace' && current()
  if (!s) {
    go('models')
    return
  }
  if (s.messages.length || s.seed) {
    dock.show('files')
    return
  }
  if (await invoke('selectWorkspace', { id: s.id })) $('prompt').focus()
}
$('reply-reset').onclick = () => replyChange(defaults)
$('quick-import').onclick = async () => {
  const id = selected,
    ids = new Set(state.models.map((m) => m.id))
  closePicker()
  const result = await importWeights('importModel')
  if (!result || id !== selected) return
  const added = result.models.filter((m) => result.imported?.includes(m.id) || !ids.has(m.id))
  if (added.length === 1) await switchChoice(id, 'local', added[0].id)
  else if (!$('quick-model').disabled) picker.showPopover()
}
$('quick-api').onclick = () => {
  closePicker()
  apiEdit(null, selected)
}

async function enterChat(id) {
  // IPC events and replies can arrive in either order. Focus only once the
  // new conversation has a visible composer.
  if (!state.sessions.some((s) => s.id === id))
    state = await root.invoke('state')
  archived = false
  $('archived').classList.remove('selected')
  $('search').value = ''
  selectSession(id)
}
let opening = false
async function newSession(fork, until) {
  if (!fork) {
    if (opening) return
    opening = true
    try {
      const id = await invoke('sessionCreate', {
        policy: 'auto',
        provider: connection(state.preferred) ? state.preferred : 'local',
        workspace: current()?.workspace,
        inherit: true,
        tools: builtinTools(),
      })
      if (id) await enterChat(id)
    } finally {
      opening = false
    }
    return
  }
  creating = { fork: fork?.id, until }
  const f = $('session-form')
  f.reset()
  $('create-title').textContent = tr('创建分支')
  $('carry').hidden = false
  selectedFolder = fork.workspace
  $('chosen-workspace').value = folderLabel(selectedFolder)
  const connections = {
    local: fork.provider === 'local' ? modelName(fork) : labelFor('local'),
    ...Object.fromEntries(state.clients.filter(c=>c.installed).map(c=>[c.id,c.label])),
  }
  for (const c of state.connections)
    connections[c.id] =
      (c.local ? tr('本机 · ') : tr('远程 · ')) +
      diagnostic(c.label === c.model ? c.label : c.label + ' / ' + c.model)
  opts($('provider'), connections)
  $('provider').value = connections[fork?.provider]
    ? fork.provider
    : connections[state.preferred] ? state.preferred : Object.keys(connections)[0] ?? ''
  opts($('policy'), policies)
  $('policy').value = fork?.policy ?? 'auto'
  chooseTools('tool-picks', fork?.tools)
  teamForm('new-team', $('provider').value, fork)
  explainMode()
  $('session-dialog').showModal()
}
function settings() {
  const s = current(),
    f = $('settings-form')
  for (const k of ['title', 'note']) f.elements[k].value = s[k] ?? ''
  for (const k of ['pinned', 'archived', 'diskCache']) f.elements[k].checked = !!s[k]
  teamForm('edit-team', s.provider, s, true)
  chooseTools('edit-tools', s.tools)
  $('settings-dialog').showModal()
}
function renderExtras(s) {
  $('session-controls').hidden = !s

  $('work-head').hidden = !s
  $('suggestions').hidden = !s || !!s.messages.length
  $('jump').hidden =
    !state.running || (state.running === selected && view === 'workspace')
  $('jump').textContent = state.approvals.length
    ? tr('有授权待处理')
    : tr('返回执行中的任务')
  $('jump').onclick = () => selectSession(state.running)
  $('welcome-text').textContent =
    state.engine || state.connections.length
      ? tr('新建任务后即可输入内容、切换模型或选择工作区。')
      : root.macOS ? macApiHint : tr('用本地模型或已有 API 开始。')
  if (!s) return

  $('quick-model').querySelector('span').textContent = state.loading
    ? tr('正在加载…')
    : modelName(s)
  $('quick-model').disabled = !!(state.running || state.loading)
  $('quick-model').classList.toggle(
    'custom',
    s.reply?.style !== 'balanced' || s.reply?.length !== 'auto',
  )
  if (state.running || state.loading) closePicker()
  $('quick-policy').hidden = false
  $('quick-policy').value = s.policy
  $('quick-policy').disabled = !!state.running
  $('quick-policy').title = describe[s.policy]
  $('desktop-assist').disabled=!!(state.running || state.loading)
  const scope=$('quick-access')
  scope.disabled=!!(state.running || state.loading)
  const badge=s.offline?tr('对话离线'):s.access==='full'?tr('完全访问'):s.access==='read'?tr('只读'):
    s.access==='ask'?tr('逐次审批'):s.location==='local'?tr('仅本机'):tr('默认权限')
  scope.querySelector('span').textContent=badge
  scope.dataset.active=s.access==='full'?'elevated':s.offline || s.location==='local' || ['ask','read'].includes(s.access)?'yes':''
  scope.title=tr('权限与推理位置')+' · '+badge

  $('task-status').hidden = !state.loading
  $('task-status').textContent = state.loading
    ? tr('正在加载模型，可以继续输入…')
    : ''
  if (!s.messages.length) {
    const box = el('div', 'starters')
    box.append(
      document.querySelector('.hero-mark').cloneNode(true),
      el('h2', '', tr('今天想做什么？')),
    )
    const choices = $('suggestions')
    choices.replaceChildren()
    for (const [i, title, prompt] of templates
      .filter((_, k) =>
        (s.policy === 'chat'
          ? [1, 4, 5]
          : s.policy === 'plan'
            ? [0, 1, 4]
            : s.policy === 'research'
              ? [0, 2, 4]
              : [0, 2, 3]
        ).includes(k),
      )
      .slice(0, 3)) {
      const b = button(title, () => insert(prompt))
      b.prepend(icon(i))
      choices.append(b)
    }
    $('transcript').append(box)
  }
}
function enrich(article, m, s) {
  if (m.flow) renderFlow(article, m, s)
  if (m.steps?.length) {
    const plan = el('div', 'checklist')
    for (const step of m.steps) {
      const row = el('div', '')
      row.append(
        icon(
          step.status === 'completed'
            ? 'CircleCheck'
            : step.status === 'pending'
              ? 'Clock3'
              : 'Play',
        ),
        el('span', '', step.text),
      )
      plan.append(row)
    }
    article.prepend(plan)
  }
  let projectFiles
  const react=m.flow?.kind==='react'
  for (const change of m.changes ?? []) {
    if(change.undone) {
      const record=el('details','tool change')
      record.append(el('summary','',tr('已撤销 · ')+diagnostic(change.path)),coloredPatch(displayText(change.patch)))
      article.append(record)
      continue
    }
    const path=change.path, html=react ? path==='src/App.tsx' : /\.(?:html?|xhtml)$/i.test(path)
    const group=el('div','delivery-card')
    const card=button('',()=>html
      ? openPage(path,{id:s.id,messageId:m.id,changeId:change.id})
      : dock.show('results',path),html?'page-card':'page-card file-card')
    const name=el('strong','',folderLabel(path))
    name.title=diagnostic(path)
    card.append(icon(html?'Play':'FileText'),name,el('span','',tr(html?'打开预览':'查看成果')))
    const changes=button(tr('变更'),()=>dock.show('results',path,'diff',change.id),'review-change')
    changes.title=tr('查看变更记录')
    group.append(card,changes)
    if(react&&!html){
      if(!projectFiles){
        projectFiles=el('details','tool')
        projectFiles.append(el('summary','',english?'Project files':'工程文件'))
      }
      projectFiles.append(group)
    }else article.append(group)
  }
  if(projectFiles)article.append(projectFiles)
  if (
    m.notice && m.state!=='running' &&
    !(
      m.flow?.kind === 'html' &&
      m.flow.tasks.some((t) => t.status === 'running')
    )
  )
    article.append(el('p', '', diagnostic(statusText(m.notice))))
  const context = article.querySelector('.context-meter')
  if (m.tools?.length) {
    const {text,target,kind,retired}=describeSteps(m.tools,english,m.state==='completed')
    const go=button(text,()=>dock.show('activity',{turn:m.id,step:target}),'step-link')
    go.dataset.outcome=kind
    go.setAttribute('aria-label',(english?'Open activity · ':'打开执行过程 · ')+text)
    go.prepend(icon('ListChecks'))
    go.append(icon('ChevronRight'))
    article.append(go)
    const rows=article.querySelectorAll(':scope > details.tool[data-key]:not(.change)')
    rows.forEach((row,index)=>{
      const step=m.tools[index]
      if(!step)return
      const state=retired.has(index)?'completed':outcome(step)
      if(state==='excerpt') {
        row.dataset.outcome=state
        row.querySelector('summary').append(english?' · Excerpt':' · 节选')
        row.append(el('p','excerpt-hint',outputHint(step,english)))
      }
      if(context && m.state!=='running' && ['completed','excerpt'].includes(state))context.append(row)
    })
  }
  if(context)article.append(context)
  const bar = el('div', 'message-actions')
  if (m.text)
    bar.append(
      ico('Copy', tr('复制消息'), async () => {
        await invoke('copyText', { text: displayText(m.text) })
        toast(tr('已复制'))
      }),
    )
  if (m.text && !m.localOnly && m.state !== 'running')
    bar.append(ico('BrainCircuit', tr('存为项目记忆'), () => memoryDialog(m.text)))
  if (m.role === 'user')
    bar.append(ico('Pencil', tr('重新编辑'), () => insert(m.text, m.files)))
  if (m.state !== 'running')
    bar.append(ico('GitBranch', tr('从这里创建分支'), () => newSession(s, m.id)))
  if (['paused', 'failed', 'interrupted'].includes(m.state)) {
    const prev = s.messages[s.messages.indexOf(m) - 1]
    if ((!m.resumeLocalId || m.resumeLocalId===s.localId) && m.resumeText && s.messages.at(-1) === m && (!m.resumeProvider || m.resumeProvider === s.provider))
      bar.append(button(tr('接着写'), () => insert(tr('继续'))))
    if (m.state!=='paused' && prev?.role === 'user')
      bar.append(button(tr('载入重试'), () => insert(prev.text, prev.files)))
  }
  article.append(bar)
}
const apiForm = $('api-form')
const apiData = () => ({
  ...Object.fromEntries(new FormData(apiForm)),
  id: apiId,
  forChat: !!apiSession,
})
function apiFields() {
  const auth = $('auth').value
  $('key-wrap').hidden = auth !== 'key'
  $('env-wrap').hidden = auth !== 'env'
  if (auth !== 'key') $('secret').value = ''
  $('request-path').textContent = requestPath(apiData())
}
function apiEdit(row, sessionId) {
  apiSession = sessionId
  $('save-api').textContent = sessionId ? tr('保存并使用') : tr('保存并设为默认')
  apiId = row?.id
  apiForm.reset()
  $('api-title').textContent = row ? tr('编辑模型连接') : tr('添加模型连接')
  $('model-options').replaceChildren()
  resetApiProbe()
  for (const k of ['label', 'base', 'model', 'protocol', 'auth', 'env'])
    if (row?.[k] != null) apiForm.elements[k].value = row[k]
  $('secret').placeholder = row?.hasKey
    ? tr('已保存，留空沿用')
    : tr('仅供当前系统账户使用')
  apiFields()
  $('api-dialog').showModal()
}
$('client-refresh').onclick = e => invoke('refreshClients',{},e.target)
function renderApis() {
  const rows = state.connections.map((c) => {
    const active = c.id === state.preferred
    const def = button(
      active ? tr('默认模型') : tr('设为默认'),
      () => invoke('setPreferred', { id: c.id }),
      active ? 'label' : 'secondary',
    )
    def.disabled = active
    const { row } = item(
      c.label,
      [
        c.local ? tr('本机') : tr('远程'),
        protocols[c.protocol],
        c.model === c.label ? '' : c.model,
      ]
        .filter(Boolean)
        .join(' · '),
      '',
      [
        def,
        limitsButton(c.id,false),
        button(tr('编辑'), () => apiEdit(c)),
        ico('Trash2', tr('移除连接'), () =>
          confirmAction(
            tr('移除连接'),
            tr('将删除此连接的配置和密钥，已有会话可切换到其他模型。'),
            () => invoke('removeApi', { id: c.id }),
          ),
        ),
      ],
    )
    row.prepend(icon(c.local ? 'Monitor' : 'Cloud'))
    row.classList.add('api-item')
    return row
  })
  $('client-list').replaceChildren(...state.clients.map(c=>{
    const row=el('div','client-entry')
    const h=c.health
    const checked=({compatible:tr('参数兼容'),timeout:tr('检测超时'),failed:tr('启动失败'),
      incompatible:tr('参数不兼容'),quota:tr('额度不足'),login:tr('请登录')})[h?.status]
    const auth=h?.account==='signed-in' ? tr('已登录') : h?.account==='login' ? tr('请登录') : tr('登录待验证')
    const info=el('small','muted',!c.installed ? tr('未检测到 CLI') : !h ? tr('已检测到 CLI')+' · '+tr('待验证') :
      [h.source==='desktop' && tr('桌面轻量版'),h.version,checked,h.status==='compatible' && auth].filter(Boolean).join(' · '))
    if (h) info.title=new Date(h.at).toLocaleString()
    row.append(icon('Cloud'),el('strong','',c.label),info)
    if (!root.macOS) {
      const locate=button(c.custom ? tr('自动查找') : tr('指定 CLI'),
        ()=>invoke('chooseClient',{id:c.id,reset:c.custom},locate))
      locate.disabled=!!(state.running || state.loading)
      row.append(locate)
    }
    const b=button(c.id===state.preferred ? tr('默认模型') : tr('设为默认'),
      ()=>invoke('setPreferred',{id:c.id}))
    b.disabled=!c.installed || h?.status==='incompatible' || c.id===state.preferred
    row.append(b)
    return row
  }))
  $('api-list').replaceChildren(...rows)
  if (!rows.length) {
    const b = button(tr('添加模型连接'), () => apiEdit(), 'api-empty')
    b.prepend(icon('Cable'))
    b.append(icon('ArrowRight'))
    $('api-list').append(b)
  }
}
function testTool(server, tool, defaults, catalogId) {
  openTool(server,tool,defaults,catalogId,{
    current,invoke,insert,el,serverLabel,toolFields,
    call:request=>root.invoke('mcpTest',request),
    refresh:()=>{
      if(view==='mcp') $('inspect-mcp').click()
      else dock.refreshTools()
    },
  })
}

const deviceQuery = root.invoke('devices').catch(() => [])

function el(tag, className, content) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (content != null) node.textContent = content
  return node
}
function button(label, fn, cls = 'secondary') {
  const node = el('button', cls, label)
  node.type = 'button'
  node.onclick = () => void fn()
  return node
}
function toast(message, error = false) {
  clearTimeout(timer)
  const modal = document.querySelector('dialog[open]')
  if (modal) {
    let note = modal.querySelector('.modal-status')
    if (!note) {
      note = el('div', 'modal-status')
      modal.prepend(note)
    }
    note.textContent = diagnostic(statusText(message))
    note.hidden = false
    note.classList.toggle('error', error)
    timer = setTimeout(() => (note.hidden = true), 8000)
    return
  }
  $('toast').hidden = true
  $('toast').textContent = diagnostic(statusText(message))
  $('toast').dataset.error = error
  $('toast').hidden = false
  timer = setTimeout(
    () => {
      $('toast').hidden = true
    },
    error ? 9500 : 3600,
  )
}
async function invoke(name, payload, source) {
  if (source) source.disabled = true
  try {
    return await root.invoke(name, payload)
  } catch (error) {
    toast(
      statusText(error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        '',
      )),
      true,
    )
    return undefined
  } finally {
    if (source?.isConnected) source.disabled = false
  }
}
function go(next) {
  closePicker()
  $('toast').hidden = true
  view = next
  for (const key of Object.keys(names)) $(key).hidden = key !== next
  $('breadcrumb').textContent = names[next]
  for (const node of document.querySelectorAll('[data-view]')) {
    node.classList.toggle('current', node.dataset.view === next)
    if (node.dataset.view === next) node.setAttribute('aria-current', 'page')
    else node.removeAttribute('aria-current')
  }
  if (state) render()
}

const current = () => state?.sessions.find((s) => s.id === selected)
const references = fileReferences({
  input: $('prompt'), el, ico, button, invoke, toast,
  onChange: () => { $('send').disabled = !canSend(current()) },
})
function render() {
  const now = current()
  pictures.sync(now)
  references.sync(now)
  const pill = $('engine-pill')
  const chat = view === 'workspace' && now
  const target = state.preferred
  if (chat) {
    pill.dataset.state = 'folder'
    pill.title =
      now.messages.length || now.seed
        ? tr('浏览工作区文件')
        : tr('选择工作区')
    pill.lastElementChild.textContent = /[\\/]projects[\\/]scratch$/i.test(
      now.workspace,
    )
      ? tr('默认工作区')
      : folderLabel(now.workspace)
    pill.firstElementChild.replaceChildren(icon('FolderOpen'))
  } else {
    pill.firstElementChild.replaceChildren()
    pill.title = tr('模型与 API')
    pill.dataset.state = state.loading
      ? 'loading'
      : (target === 'local' ? state.engine : connection(target))
        ? 'ready'
        : 'stopped'
    pill.lastElementChild.textContent = state.loading
      ? tr('正在准备…')
      : target === 'local' && !state.engine
        ? tr('连接模型')
        : labelFor(target)
  }
  drawHistory()
  if (view === 'library') renderLibrary()
  if (view === 'models') renderApis()
  $('jump').hidden =
    !state.running || (state.running === selected && view === 'workspace')
  $('jump').textContent = state.approvals.length
    ? tr('有授权待处理')
    : tr('返回执行中的任务')
  $('jump').onclick = () => selectSession(state.running)
  if (view === 'workspace') renderWork(now)
  else dock.update(null,false)
  if (view === 'models') renderModels()
  if (view === 'mcp') renderMcp()
}

function coloredPatch(text) {
  const pre = el('pre', 'patch')
  for (const line of text.split('\n')) {
    const kind = line.startsWith('+')
      ? 'plus'
      : line.startsWith('-')
        ? 'minus'
        : line.startsWith('@@')
          ? 'range'
          : ''
    pre.append(el('div', kind, line || ' '))
  }
  return pre
}
function canSend(session) {
  if(pictures.attached)return !!session&&!state.loading&&pictures.ready(session,state.running,!!references.files.length)
  const remember =
    /^(?:\/remember\s+|(?:请)?(?:帮我)?记住(?:这条|这个)?(?:项目)?(?:偏好|约定)?[：:，,\s]+|remember[ :]+)/i.test(
      $('prompt').value.trim(),
    )
  return (
    !!session &&
    !!($('prompt').value.trim() || references.files.length) &&
    pictures.ready(session,state.running) &&
    (!state.running || session.id===state.running) &&
    !state.loading &&
    (remember || !!(session.policy!=='chat' && (projectCheck($('prompt').value) || githubIntent($('prompt').value,session.github))) ||
      (session.provider === 'local'
        ? localReady(session)
        : !!connection(session.provider)))
  )
}
// Transcript refreshes and streamed replies both replace the code elements.
function rememberCodeScroll(container) {
  const positions = new Map()
  for (const pre of container.querySelectorAll('.code-block pre')) {
    if (pre.scrollTop || pre.scrollLeft)
      positions.set(pre.dataset.codeKey, [pre.scrollLeft, pre.scrollTop])
  }
  return () => {
    if (!positions.size) return
    for (const pre of container.querySelectorAll('.code-block pre')) {
      const position = positions.get(pre.dataset.codeKey)
      if (position) pre.scrollTo(...position)
    }
  }
}
function renderWork(session) {
  const title = diagnostic(tr(session?.title) ?? tr('工作台'))
  const page = session?.messages[1]?.flow?.pages?.[0]
  const autoTitle =
    page &&
    title === diagnostic(session.messages[0].text.split('\n')[0]).slice(0, 56)
  $('workspace-title').textContent = autoTitle ? folderLabel(page.path) : title
  $('workspace-path').textContent = ''
  $('workspace-path').removeAttribute('title')
  $('work-empty').hidden = Boolean(session)
  $('compose').hidden = !session

  const transcript = $('transcript')
  const wasAtEnd =
    transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <
    85
  const open = new Set(
    [...transcript.querySelectorAll('details[open]')].map(
      (row) => row.dataset.key,
    ),
  )
  const restoreCodeScroll = rememberCodeScroll(transcript)
  transcript.replaceChildren(
    ...(session?.messages ?? []).map((message) => {
      const article = el('article', `message ${message.role}`)
      article.dataset.id = message.id
      article.append(
        el('div', 'message-head', message.role === 'user' ? tr('你') : 'Ascend'),
      )
      const body = el('div', 'message-body')
      if (message.role === 'user' && message.files?.length)
        article.append(references.row(message.files))
      if (message.role === 'assistant')
        renderAnswer(body, displayText(message.text), message, session)
      else
        body.textContent = displayText(message.text)
      article.append(body)
      const read=readList(message,el,button,dock.show)
      if(read)article.append(read)
      for (const tool of message.tools ?? []) {
        const details = el('details', 'tool')
        details.dataset.key = message.id+'/'+tool.id
        details.dataset.status=tool.status
        details.open = open.has(details.dataset.key)
        details.append(
          el(
            'summary',
            '',
            tool.stage && tool.checks ? toolLabel(tool,english) :
              `${stepTitle(tool,english,toolLabel(tool,english))} · ${outcomes[tool.status] ?? tool.status}`,
          ),
        )
        details.querySelector('summary').title=diagnostic(tool.name)
        if (tool.args) details.append(el('pre', '', diagnostic(tool.args)))
        if (tool.message)
          details.append(
            el(
              'pre',
              '',
              diagnostic(
                typeof tool.message === 'string'
                  ? tool.message
                  : JSON.stringify(tool.message, null, 2),
              ),
            ),
          )
        article.append(details)
      }
      if (message.state==='paused')
        article.append(el('div','muted',tr('已到单次输出上限，已保留正文。')))
      if (message.error)
        article.append(el('div', 'error', diagnostic(statusText(message.error))))
      if (message.state==='partial') {
        const denied=message.tools?.findLast(tool=>tool.status==='declined')
        article.append(el('div',denied?'review-stopped':'muted',
          denied?declinedNote(denied):tr('部分完成 · 仍有项目未核实，队列已暂停')))
      }
      if (message.state === 'interrupted')
        article.append(el('div', 'muted', tr('任务已停止')))
      enrich(article, message, session)
      for (const d of article.querySelectorAll('details[data-key]'))
        if (open.has(d.dataset.key)) d.open = true
      return article
    }),
  )
  restoreCodeScroll()
  renderExtras(session)
  if (wasAtEnd) transcript.scrollTop = transcript.scrollHeight
  $('local-remainder').hidden = state.running !== selected || !state.canSwitch
  $('stop').hidden = state.running !== selected
  $('prompt').readOnly = false
  $('send').disabled = !canSend(session)
  $('prompt').placeholder = $('prompt').dataset.picture?tr('想了解这张图片的哪些内容？') : (
    session?.provider === 'local'
      ? localReady(session)
      : connection(session?.provider)
  )
    ? (state.running===selected ? tr('补充下一条要求，回车加入队列…') : tr('描述任务，输入 @ 引用工作区文件…'))
    : tr('可以先输入任务，发送前在下方选择模型…')
  dock.update(session,true)
  const activeApprovals = state.approvals.filter(
    (row) => row.sessionId === selected,
  )
  const approvalKey = activeApprovals[0]?.id??''
  const waiting=activeApprovals.length-1
  const updateWaiting=()=>{
    const badge=$('pending-approvals').querySelector('.review-waiting')
    if (badge) badge.textContent=waiting>0?(english?waiting+' more pending':'另有 '+waiting+' 项待确认'):''
  }
  // Keep entered answers and the current diff position as other requests arrive.
  if (shownApprovals === approvalKey) return updateWaiting()
  shownApprovals = approvalKey
  if (approvalKey && matchMedia('(max-width:1199px)').matches && !$('work-dock').hidden)
    dock.close()
  $('pending-approvals').replaceChildren(
    ...activeApprovals.slice(0,1).map((row) => {
      const card = el('section', 'approval')
      const form = el('form')
      const decide=reviewActions(form,row,invoke)
      card.setAttribute('aria-labelledby','approval-heading')
      const groupSize=groupCount(row)
      if (groupSize) {
        card.classList.add('review-card','review-group')
        form.append(...reviewGroup(row,{el,icon,coloredPatch}))
      } else if (row.batch || row.fileReview) {
        card.classList.add('review-card')
        form.append(...reviewHeader(row,{el,icon,coloredPatch}))
      } else form.append(
        el('h2', '', maskSecrets(statusText(row.title))),
        row.detail?.startsWith?.('Index: ')
          ? coloredPatch(maskSecrets(row.detail))
          : el('pre', '', maskSecrets(statusText(row.detail ?? ''))),
      )
      const heading=form.querySelector('h2')
      heading.id='approval-heading'
      heading.setAttribute('aria-live','polite')
      if (!form.querySelector('.review-waiting')) heading.append(el('span','review-waiting'))
      if (row.preview) {
        const preview=el('details','transfer-preview')
        preview.open=!!row.reviewed
        const body=el('pre','',maskSecrets(row.preview))
        body.tabIndex=0
        preview.append(el('summary','',row.projectCheck?
          (english?'Check permissions':'项目检查权限'):tr('查看脱敏后的发送内容')),body)
        const edits=row.choices?.filter(c=>c.id.startsWith('omit-'))
        if (edits?.length) {
          const controls=el('div','actions')
          for (const choice of edits) controls.append(button(tr(choice.label),
            ()=>decide({allow:true,choice:choice.id})))
          preview.append(controls)
        }
        form.append(preview)
      }
      const fields = Object.entries(row.schema?.properties ?? {})
      const questions = (row.questions ?? []).map((question, index) => {
        const label = el('label', '', question.question)
        if (question.detail) label.append(el('span', 'muted', question.detail))
        let select
        if (question.options?.length) {
          select = el('select')
          select.multiple = Boolean(question.multiSelect)
          select.append(
            ...question.options.map((option) => el('option', '', option.label)),
          )
          label.append(select)
        }
        let other
        if (
          !select ||
          question.isOther ||
          row.method !== 'item/tool/requestUserInput'
        ) {
          other = el('input')
          other.type = question.isSecret ? 'password' : 'text'
          other.name = `question-${index}`
          other.placeholder = select ? tr('其他回答') : tr('你的回答')
          other.required = !select
          label.append(other)
        }
        form.append(label)
        return () => ({
          id: question.id,
          selected: [...(select?.selectedOptions ?? [])].map(
            (option) => option.value,
          ),
          custom: other?.value || undefined,
        })
      })
      for (const [name, field] of fields) {
        const label = el('label', '', field.title ?? name)
        const input = el('input')
        input.name = name
        input.required = row.schema.required?.includes(name) ?? false
        if (['number', 'integer'].includes(field.type)) {
          input.type = 'number'
          input.step = field.type === 'integer' ? '1' : 'any'
        }
        if (field.type === 'boolean') {
          input.type = 'checkbox'
          input.required = false
        }
        if (field.description) input.title = field.description
        label.append(input)
        form.append(label)
      }
      const actions = el('div', 'actions')
      actions.append(
        button(row.batch?(english?'Deny and stop':'拒绝并停止'):tr('拒绝'), () => decide({allow:false})),
      )
      for (const choice of row.choices ?? []) if (!choice.id.startsWith('omit-')) actions.append(
        button(tr(choice.label),()=>decide({allow:true,choice:choice.id})))
      const confirm = el(
        'button',
        'primary',
        groupSize ? (english?'Write '+groupSize+(groupSize===1?' file':' files'):'写入 '+groupSize+' 个文件') :
          questions.length ? tr('提交回答') : tr(row.confirm || '允许一次'),
      )
      confirm.type = 'submit'
      actions.append(confirm)
      form.onsubmit = (event) => {
        event.preventDefault()
        if (event.submitter!==confirm) return
        const content = Object.fromEntries(
          fields.flatMap(([name, field]) => {
            const input = form.elements.namedItem(name)
            if (field.type === 'boolean') return [[name, input.checked]]
            if (input.value === '') return []
            return [
              [
                name,
                input.type === 'number' ? input.valueAsNumber : input.value,
              ],
            ]
          }),
        )
        void decide({
          allow: true,
          content: questions.length
            ? { answers: questions.map((read) => read()) }
            : fields.length
              ? content
              : undefined,
        })
      }
      form.append(actions)
      card.append(form)
      return card
    }),
  )
  $('pending-approvals').scrollTop=0
  if (approvalKey) $('compose').scrollTop=0
  updateWaiting()
}

const preview = $('preview-dialog')
let previewJob = null
async function openPage(name, payload) {
  const job = { name, payload, session: selected }
  previewJob = job
  const url = await invoke('previewPage', payload)
  if (previewJob !== job || job.session !== selected || !url) return
  $('preview-title').textContent = folderLabel(name)
  $('preview-status').textContent = tr('离线预览')
  const frame = document.createElement('iframe')
  frame.title = tr('网页预览')
  frame.setAttribute('sandbox', 'allow-scripts')
  frame.referrerPolicy = 'no-referrer'
  frame.src = url
  frame.addEventListener('load', () => {
    if (previewJob === job) frame.focus()
  })
  $('preview-slot').replaceChildren(frame)
  if (!preview.open) preview.showModal()
}
$('preview-reload').onclick = () => {
  if (previewJob) void openPage(previewJob.name, previewJob.payload)
}
$('preview-size').onclick = () => {
  $('preview-size').textContent = preview.classList.toggle('expanded')
    ? tr('还原')
    : tr('放大')
  preview.querySelector('iframe')?.focus()
}
preview.addEventListener('close', () => {
  previewJob = null
  $('preview-slot').replaceChildren()
  preview.classList.remove('expanded')
  $('preview-size').textContent = tr('放大')
  if (view === 'workspace' && current()) focusComposer()
})
window.addEventListener('message', (e) => {
  const frame = preview.querySelector('iframe')
  if (
    !frame ||
    !preview.open ||
    frame.contentWindow !== e.source ||
    e.origin !== 'null'
  )
    return
  const { preview: action, href } = e.data ?? {}
  if (action === 'close') {
    preview.close()
    focusComposer()
  }
  if (action === 'error') $('preview-status').textContent = tr('页面脚本出错')
  if (
    action !== 'link' ||
    typeof href !== 'string' ||
    href.length > 2048 ||
    $('confirm-dialog').open
  )
    return
  try {
    const url = new URL(href)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      maskSecrets(url.href) !== url.href
    )
      return
    confirmAction(tr('在系统浏览器打开链接'), url.href, () =>
      invoke('visit', { href: url.href,id:selected }),
    )
  } catch {}
})
function renderAnswer(body, text, message, session) {
  const streaming = message.state === 'running'
  if (streaming && !/`{3}|~{3}|^(?: {4}|\t)|\$[^$]*\$|\\[)\]]/m.test(text)) {
    body.textContent = text
    return
  }
  // Only offer the HTML preview once the full response is available.
  const raw = streaming ? [] : md
    .parse(message.text, {})
    .filter((t) => ['fence', 'code_block'].includes(t.type))
  let index = 0
  body.classList.add('prose')
  body.innerHTML = md.render(text)
  for (const pre of body.querySelectorAll('pre')) {
    pre.dataset.codeKey = session.id + ':' + message.id + ':' + index
    const bar = el('div', 'code-bar')
    const code = pre.querySelector('code')
    bar.append(
      el('span', '', code?.className?.replace('language-', '') || tr('代码')),
      button(tr('复制'), async () => {
        await invoke('copyText', { text: pre.textContent })
        toast(tr('已复制'))
      }),
    )
    const token = raw[index++]
    if (
      token &&
      (/^html?\b/i.test(token.info.trim()) ||
        /^\s*(?:<!doctype html|<html\b)/i.test(token.content))
    ) {
      const btn = button(
        tr('预览'),
        () =>
          openPage(tr('HTML 预览'), {
            id: session.id,
            messageId: message.id,
            code: token.content,
          }),
        'page-run',
      )
      btn.prepend(icon('Play'))
      bar.append(btn)
    }
    const block = el('div', 'code-block')
    pre.replaceWith(block)
    block.append(bar, pre)
  }
}
function item(title, info, path, actions) {
  const row = el('article', 'item')
  const text = el('div')
  text.append(el('h2', '', diagnostic(title)))
  if (info) text.append(el('div', 'muted detail', diagnostic(info)))
  if (path) {
    const line = el('div', 'muted detail path', path)
    line.textContent = diagnostic(path)
    text.append(line)
  }
  const cmds = el('div', 'actions')
  cmds.append(...actions)
  row.append(text, cmds)
  return { row, text }
}
$('draft-file').onclick = () => invoke('importDraft',{},$('draft-file'))
$('draft-toggle').onclick = () => invoke('toggleDraft',{enabled:!state.draftEnabled},$('draft-toggle'))
function renderModels() {
  const paired = state.draftName
  $('draft-control').hidden = root.macOS || !paired && !state.models.some(m=>m.family==='qwen4')
  $('draft-toggle').hidden = !paired
  $('draft-toggle').textContent = tr(state.draftEnabled ? '关闭 MTP' : '启用 MTP')
  $('draft-status').textContent = paired
    ? displayText(paired) + ' · ' + tr(state.draftEnabled ? '下次加载时启用' : '已关闭')
    : tr('从模型空间下载，或导入匹配的草稿模型。')

  $('stop-model').disabled =
    !state.engine || Boolean(state.loading || state.running)
  $('model-list').replaceChildren(
    ...state.models.map((model) => {
      const active = Boolean(state.engine && model.id === state.selectedModel)
      const run = button(
        active ? tr('卸载') : tr('启动'),
        async () => {
          if (active) {
            if (await invoke('stopModel',{},run)) toast(tr('模型已卸载，文件仍保留。'))
            return
          }
          const value = await invoke(
            'startModel',
            {
              id: model.id,
              backend: 'auto',
            },
            run,
          )
          if (value) toast(`${value.engine?.model || model.label}${tr(" 已启动")}`)
        },
        'primary',
      )
      const helping = Boolean(state.helper && state.helperId === model.id)
      run.disabled = Boolean(
        state.running || state.loading || helping,
      )
      const helper = button(helping ? tr('停止协作') : tr('协作加载'), async () => {
        const result = await invoke(
          helping ? 'stopModel' : 'startModel',
          {
            helper: true,
            id: model.id,
            backend: 'auto',
          },
          helper,
        )
        if (result) toast(helping ? tr('协作实例已停止') : [result.helper?.model,tr('协作模型已就绪')].filter(Boolean).join(' · '))
      })
      helper.title = tr('同时加载两个模型需要更多内存。')
      helper.disabled = Boolean(state.running || state.loading)
      const remove = button(
        tr('移出'),
        () => invoke('removeModel', { id: model.id }),
        'danger',
      )
      remove.disabled = active || helping || state.loading
      const { row } = item(
        diagnostic(model.label) + (active && state.engine.directGGUF ? ' · CUDA GGUF' : '') + (active && state.engine.tuning?.drafter === 'dflash2' ? ' · INT8 KV' : '') + (active && state.engine.mtp ? ' · MTP' : '') +
          (model.visionId ? ' · '+tr('视觉') : '') + (helping ? tr(' · 协作中') : ''),
        model.size == null ? tr('分片不可用') :
          (model.size / 1024 ** 3).toFixed(2) + ' GiB' +
          (model.shards>1 ? ' · '+model.shards+' '+tr('分片') : '') +
          (active||helping ? ' · '+runningDevice(active ? state.engine : state.helper,true) : ''),
        '',
        [limitsButton(model.id,true), remove, ...(active ? [] : [helper]), ...(helping ? [] : [run])],
      )
      return row
    }),
  )
  if (!state.models.length)
    $('model-list').append(
      el(
        'div',
        'surface section-empty',
        tr('下载模型或导入本地模型即可开始。'),
      ),
    )
}

const mcpForm = $('mcp-form')
function mcpFields() {
  const stdio = mcpForm.elements.transport.value === 'stdio'
  $('stdio-fields').hidden = !stdio
  $('http-fields').hidden = stdio
  mcpForm.elements.command.required = stdio
  mcpForm.elements.url.required = !stdio
}
let cursor = '',
  lastQuery = '',
  searching = false
function configureFromCatalog(entry, link) {
  const slug = entry.name
    .split('/')
    .at(-1)
    .replace(/[^a-zA-Z0-9_-]/g, '-')
  const key = ('ext-' + slug).slice(0, 32)
  $('registry').close()
  mcpEdit({ ...link, name: key, enabled: false }, entry.name)
}
async function searchCatalog(next = false) {
  if (searching) return
  const query = next ? lastQuery : $('registry-query').value.trim()
  const list = $('registry-results')
  if (!next) list.replaceChildren()
  searching = true
  $('registry-next').hidden = true
  const loading = el('p', 'muted', tr('正在查询目录…'))
  list.append(loading)
  const res = await invoke('searchRegistry', {
    query,
    cursor: next ? cursor : '',
  })
  searching = false
  loading.remove()
  if (!res) {
    list.append(
      el('p', 'muted', tr('查询失败，请检查网络。也可以手动添加服务器。')),
    )
    return
  }
  lastQuery = query
  cursor = res.cursor
  for (const entry of res.items) {
    const links = entry.links.map((link) => {
      const http = link.transport === 'streamable-http'
      const b = button(http ? tr('配置 HTTP') : tr('配置 npm'), () =>
        configureFromCatalog(entry, link),
      )
      b.title = http ? link.url : link.args.at(-1)
      return b
    })
    const card = item(entry.name, entry.description, '', links)
    card.text.append(
      el(
        'small',
        'muted',
        entry.version + (links.length ? '' : tr(' · 需要按服务说明手动配置')),
      ),
    )
    list.append(card.row)
  }
  if (!list.children.length)
    list.append(el('p', 'muted', tr('没有匹配的服务，请换个关键词。')))
  $('registry-next').hidden = !cursor
}
$('registry-open').onclick = () => {
  $('registry').showModal()
  $('registry-query').focus()
}
$('registry-form').onsubmit = (e) => {
  e.preventDefault()
  searchCatalog()
}
$('registry-next').onclick = () => searchCatalog(true)
for (const term of [
  'GitHub',
  'Figma',
  'Notion',
  'Docker',
  'Postgres',
  'Slack',
  'Context7',
]) {
  $('registry-suggestions').append(
    button(term, () => {
      $('registry-query').value = term
      searchCatalog()
    }),
  )
}
function mcpEdit(row, source = '') {
  mcpForm.reset()
  const { elements } = mcpForm
  elements.name.readOnly = Boolean(row && !source)
  $('registry-note').hidden = !source
  $('registry-note').textContent =
    source +
    tr(' · 请核对地址、所需参数和授权。保存后默认停用。') +
    (row?.command === 'npx'
      ? tr('启用并连接后会下载第三方包并以本机用户权限运行。')
      : '')
  for (const key of [
    'name',
    'transport',
    'command',
    'url',
    'bearerEnv',
    'timeout',
  ])
    if (row?.[key] != null) elements[key].value = row[key]
  if (row?.args) elements.args.value = JSON.stringify(row.args)
  mcpForm.dataset.enabled = String(row?.enabled ?? true)
  mcpFields()
  $('mcp-dialog').showModal()
}
$('github-form').onsubmit=async event=>{
  event.preventDefault()
  const repo=$('github-repo').value.trim(), token=$('github-token').value.trim()
  $('github-token').value=''
  if (await invoke('linkGithub',{repo,token},$('github-connect'))) toast(tr('已验证仓库读取权限'))
}
$('github-unlink').onclick=async()=>{
  if (await invoke('unlinkGithub',{},$('github-unlink'))) {
    $('github-repo').value=''
    $('github-token').value=''
    toast(tr('已移除本机凭据'))
  }
}
$('reset-browser').onclick=async e=>{
  if (await invoke('resetBrowser',{id:selected},e.currentTarget)) toast(tr('已关闭本对话的隔离浏览器'))
}
function renderMcp() {
  $('reset-browser').disabled=!selected || !!state.running
  $('github-status').textContent=state.github ? state.github.login+' · '+state.github.repo : tr('公开读取')
  $('github-unlink').hidden=!state.github
  $('channel').value = state.browser
  $('visible').checked = state.visible
  $('browserEnabled').checked = state.browserEnabled
  $('browser-storage').checked = state.browserStorage
  $('local-kit').checked = state.localKit
  $('inspect-mcp').disabled = Boolean(state.running || state.loading)
  $('server-list').replaceChildren(
    ...['browser', 'studio_local'].map((name) => {
      const active = builtinTools().includes(name)
      const n = servers?.find((r) => r.name === name)
      const isBrowser = name === 'browser'
      const desc = isBrowser
        ? tr('页面操作、表单、坐标交互、网络调试、录屏和 PDF')
        : tr('文件、代码、Git、SQLite、表格、文档和数据处理')
      const card = item(serverLabel(name), desc, '', [
        el(
          'span',
          'kit-state',
          !active
            ? tr('已停用')
            : n
              ? Object.keys(n.tools ?? {}).length + tr(' 项工具')
              : tr('已启用'),
        ),
      ])
      card.row.prepend(icon(isBrowser ? 'Globe' : 'ToolHub'))
      card.row.classList.add('api-item')
      return card.row
    }),
    ...state.servers.map(
      (row) =>
        item(
          row.name,
          `${row.transport} · ${row.enabled ? tr('已启用') : tr('已停用')} · ${row.timeout}${tr(" 秒")}`,
          '',
          [
            button(tr('编辑'), () => mcpEdit(row)),
            ...(!root.macOS && row.transport === 'streamable-http' &&
            row.enabled &&
            !row.bearerEnv
              ? [
                  button('Codex OAuth', async () => {
                    toast(tr('请在系统浏览器完成服务器授权'))
                    if (
                      await invoke('mcpLogin', { id: selected, name: row.name })
                    )
                      toast(tr('Codex 已连接该 MCP 服务器'))
                  }),
                ]
              : []),
            button(row.enabled ? tr('停用') : tr('启用'), async () => {
              if (
                await invoke('mcpToggle', {
                  name: row.name,
                  enabled: !row.enabled,
                })
              ) {
                servers = null
                renderMcp()
              }
            }),
            button(
              tr('移除'),
              async () => {
                if (await invoke('mcpRemove', { name: row.name })) {
                  servers = null
                  renderMcp()
                }
              },
              'danger',
            ),
          ],
        ).row,
    ),
  )
  $('capabilities').hidden = servers === null
  if (servers) {
    $('capability-list').replaceChildren(
      ...servers.map((row) => {
        const group = el('div')
        group.append(el('h3', '', serverLabel(row.name)))
        for (const issue of row.issues ?? [])
          group.append(el('p', 'error', diagnostic(issue)))
        const capabilities = [
          [tr('工具'), Object.keys(row.tools ?? {})],
          [tr('资源'), row.resources ?? []],
          [tr('资源模板'), row.resourceTemplates ?? []],
          [tr('提示词'), row.prompts ?? []],
        ]
        for (const [label, values] of capabilities) {
          if (!values.length) continue
          const details = el('details', 'tool')
          details.append(el('summary', '', `${label} · ${values.length}`))
          const list = el('ul')
          list.append(
            ...values.map((value) => {
              if (typeof value === 'string') {
                const line = el('li')
                const b = button(value, () =>
                  testTool(row.name, row.tools[value], undefined, row.catalogId),
                )
                b.title = english && row.name === 'studio_local' ? value.replaceAll('_', ' ') : row.tools[value].description ?? value
                line.dataset.terms = [serverLabel(row.name), b.title, value]
                  .join(' ')
                  .toLowerCase()
                if (row.name === 'studio_local') {
                  b.setAttribute('aria-label', value)
                  b.textContent = b.title.split(/[，。]/)[0]
                }
                line.append(b)
                return line
              }
              const line = el('li')
              line.append(
                button(
                  value.title ?? value.name ?? value.uri ?? value.uriTemplate,
                  () => mcpContent(row.name, label, value),
                ),
              )
              return line
            }),
          )
          details.append(list)
          group.append(details)
        }
        return group
      }),
    )
    if (!servers.length)
      $('capability-list').append(el('p', '', tr('当前没有发现可用能力。')))
    else if ($('filter-tools').value)
      $('filter-tools').dispatchEvent(new Event('input'))
  }
}

function mcpContent(name, kind, entry) {
  const prompt = kind === tr('提示词')
  const uri = entry.uri ?? entry.uriTemplate
  const fields = prompt
    ? (entry.arguments ?? [])
    : entry.uriTemplate
      ? [{ name: 'uri', required: true, description: entry.uriTemplate }]
      : []
  $('content-title').textContent = entry.title ?? entry.name ?? uri
  $('content-result').hidden = true
  $('content-attach').hidden = true
  const args = $('content-args')
  args.replaceChildren(
    ...fields.map((field) => {
      const label = el('label', '', field.description ?? field.name)
      const input = el('input')
      input.name = field.name
      input.required = Boolean(field.required)
      label.append(input)
      return label
    }),
  )
  $('content-form').onsubmit = async (event) => {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.target))
    const result = await invoke(
      'mcpContent',
      {
        id: selected,
        name,
        method: prompt ? 'getPrompt' : 'readResource',
        parameters: prompt
          ? { name: entry.name, arguments: data }
          : { uri: data.uri ?? uri },
      },
      event.submitter,
    )
    if (!result) return
    const texts = prompt
      ? (result.messages ?? []).map((item) => item.content?.text)
      : (result.contents ?? []).map((item) => item.text)
    $('content-result').value = displayText(
      texts.filter(Boolean).join('\n\n') || JSON.stringify(result, null, 2),
    )
    $('content-result').hidden = false
    $('content-attach').hidden = !current()
  }
  $('content-dialog').showModal()
}

for (const node of document.querySelectorAll('[data-view],[data-go]'))
  node.onclick = () => go(node.dataset.view ?? node.dataset.go)
for (const node of document.querySelectorAll('[data-close]'))
  node.onclick = () => node.closest('dialog').close()
opts($('quick-policy'), policies)
opts($('preset'), Object.fromEntries(Object.keys(presets).map((x) => [x, x])))
let apiRevision = 0, testing
const probeButtons = ['discover','try-api','try-tools']
const feeHint = () => tr('两项测试各发送一次短请求，可能计费。测试工具不会实际执行。')
function clearProbe(cancel) {
  if (!testing) return
  const {kind,id,timer,label}=testing
  testing=null
  clearInterval(timer)
  $(kind).textContent=label
  for (const btn of probeButtons) $(btn).disabled=false
  if(cancel)void root.invoke('cancelApiProbe',{id}).catch(()=>{})
}
function resetApiProbe() {
  apiRevision++
  clearProbe(true)
  $('test-result').textContent = feeHint()
}
$('api-dialog').onclose = () => {
  resetApiProbe()
  $('secret').value = ''
}
function clearApiCredentials() {
  $('model-options').replaceChildren()
  $('secret').value = ''
  $('secret').placeholder = tr('仅供当前系统账户使用')
  apiForm.elements.env.value = ''
}
$('preset').onchange = () => {
  const [base, protocol, auth] = presets[$('preset').value]
  $('base').value = base
  $('protocol').value = protocol
  $('auth').value = auth
  $('api-model').value = base === 'https://text.pollinations.ai/openai' ? 'openai' : ''
  clearApiCredentials()
  resetApiProbe()
  apiFields()
}
apiForm.oninput = (e) => {
  if (e.target.id === 'base' || e.target.id === 'protocol') {
    clearApiCredentials()
    $('api-model').value = ''
    $('preset').selectedIndex = 0
  } else if (['auth','secret','env'].includes(e.target.name)) {
    $('model-options').replaceChildren()
  }
  resetApiProbe()
  apiFields()
}
async function probeApi(kind) {
  if(testing) {
    if(testing.kind===kind){
      resetApiProbe()
      $('test-result').textContent=tr('已停止')
    }
    return
  }
  const list = kind === 'discover'
  const testTools = kind === 'try-tools'
  if (list ? !$('base').reportValidity() : !apiForm.reportValidity()) return
  const revision = ++apiRevision
  const result = $('test-result')
  const start=performance.now(), probeId=crypto.randomUUID()
  const msg=list ? tr('正在读取模型…') : testTools ? tr('正在测试工具调用…') : tr('正在试推理…')
  result.textContent=msg
  testing={kind,id:probeId,label:$(kind).textContent,timer:setInterval(()=>{
    if(revision!==apiRevision)return
    const sec=Math.floor((performance.now()-start)/1000)
    result.textContent=msg+' '+sec+' s'+(sec>=8 && !list && $('protocol').value==='ollama'
      ? tr(' · 首次加载模型可能较慢。') : '')
  },1000)}
  for (const id of probeButtons) $(id).disabled=id!==kind
  $(kind).textContent=tr('停止')
  try {
    const reply = await root.invoke(list ? 'probeApi' : 'testApi',{...apiData(),testTools,probeId})
    if (revision !== apiRevision || !$('api-dialog').open) return
    if (list) {
      $('model-options').replaceChildren(...reply.map(x => new Option(x,x)))
      if (reply.length === 1) $('api-model').value = reply[0]
      apiFields()
      result.textContent = tr('已读取 ') + reply.length + tr(' 个模型。可输入关键词筛选。')
      $('api-model').focus()
    } else {
      const served = reply.served && reply.served !== reply.model ? ' → ' + diagnostic(reply.served) : ''
      result.textContent = (testTools ? tr('工具调用格式正确，未执行') : tr('试推理成功')) +
        ' · ' + diagnostic(reply.model) + served + ' · ' + reply.ms + ' ms'
      if(reply.timing){
        const {total,load,prefill,decode}=reply.timing
        const detail=el('details','probe-timing')
        detail.append(el('summary','',result.textContent),el('small','',
          [[tr('服务耗时'),total],[tr('模型加载'),load],[tr('输入处理'),prefill],[tr('输出生成'),decode]]
            .map(([label,ms])=>label+' '+ms+' ms').join(' · ')))
        result.replaceChildren(detail)
      }
    }
  } catch (e) {
    if (revision !== apiRevision || !$('api-dialog').open) return
    result.textContent = statusText(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/,''))
  } finally {
    if (revision === apiRevision) clearProbe(false)
  }
}
for (const id of probeButtons) $(id).onclick = () => probeApi(id)
apiForm.onsubmit = async (e) => {
  e.preventDefault()
  const id = await invoke('saveApi', apiData(), e.submitter)
  if (id) {
    $('api-dialog').close()
    if (apiSession) {
      await switchChoice(apiSession, id)
    } else {
      go('models')
      toast(tr('已保存。新任务将使用此连接。'))
    }
  }
}
$('api-model').onchange = apiFields
$('add-api').onclick = $('empty-api').onclick = () => apiEdit()
$('provider').onchange = () =>
  teamForm(
    'new-team',
    $('provider').value,
    teamValues(new FormData($('session-form'))),
  )
$('policy').onchange = explainMode
$('create-session').onclick = $('empty-session').onclick = () => newSession()
$('pick-workspace').onclick = async (e) => {
  const path = await invoke('chooseWorkspace', {}, e.currentTarget)
  if (path) {
    selectedFolder = path
    $('chosen-workspace').value = folderLabel(path)
  }
}
$('session-form').onsubmit = async (e) => {
  e.preventDefault()
  const form = new FormData(e.target)
  const id = await invoke(
    'sessionCreate',
    {
      ...creating,
      ...Object.fromEntries(form),
      workspace: selectedFolder,
      ...teamValues(form),
      tools: form.getAll('tools'),
      include: form.has('include'),
    },
    e.submitter,
  )
  if (id) {
    $('session-dialog').close()
    await enterChat(id)
  }
}
$('search').oninput = drawHistory
$('archived').onclick = () => {
  archived = !archived
  $('archived').classList.toggle('selected', archived)
  drawHistory()
}
$('settings').onclick = settings
const sessionMenu=$('session-menu'), more=$('more-session')
function alignSessionMenu(){
  const r=more.getBoundingClientRect()
  sessionMenu.style.top=Math.round(r.bottom+9)+'px'
  sessionMenu.style.right=Math.max(12,Math.round(innerWidth-r.right))+'px'
}
sessionMenu.onbeforetoggle=e=>{if(e.newState==='open')alignSessionMenu()}
sessionMenu.addEventListener('click',e=>{
  if(e.target.closest('button'))sessionMenu.hidePopover()
},true)
sessionMenu.onkeydown=e=>{
  if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return
  e.preventDefault()
  const list=[...sessionMenu.querySelectorAll('button')]
  const i=list.indexOf(document.activeElement)
  list[e.key==='Home'?0:e.key==='End'?list.length-1:
    (i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length].focus()
}
more.onkeydown=e=>{
  if(['ArrowDown','ArrowUp'].includes(e.key)){
    e.preventDefault()
    sessionMenu.showPopover()
    sessionMenu.querySelector(e.key==='ArrowDown'?'button:first-child':'button:last-child').focus()
  }
}
window.addEventListener('resize',()=>{if(sessionMenu.matches(':popover-open'))alignSessionMenu()})
$('settings-form').onsubmit = async (e) => {
  e.preventDefault()
  const f = new FormData(e.target)
  const ok = await invoke(
    'modifySession',
    {
      id: selected,
      ...Object.fromEntries(f),
      ...teamValues(f),
      diskCache: f.has('diskCache'),
      pinned: f.has('pinned'),
      archived: f.has('archived'),
      tools: f.getAll('tools'),
    },
    e.submitter,
  )
  if (ok) {
    $('settings-dialog').close()
    if (current()?.archived !== archived)
      selectSession(state.sessions.find((x) => !!x.archived === archived)?.id)
  }
}
function accessNote() {
  const location=$('inference-location')
  location.disabled=$('no-external').checked
  if (location.disabled) location.value='local'
  $('location-note').textContent=location.disabled?tr('外部访问已关闭，仅使用已加载的本机模型。'):location.value==='auto'
    ?tr('按需调用已选择的模型，外发前可检查内容并改用本机。')
    :tr('只选本机模型和回环 API。回环服务自身可能使用网络。')
  $('access-note').textContent=tr({
    read:'仅允许项目读取和经确认的公开查询。禁用写入、脚本与通用 MCP。',
    ask:'每次外发、编辑和执行都需确认。',
    default:'普通读取直接进行。可按任务授权同范围外发，编辑和外部操作仍需确认。',
    full:'下一条任务可直接编辑工作区，并运行你明确指定的项目检查及复测。项目代码能联网并读写本地文件。'
  }[$('workspace-access').value])
}
$('quick-access').onclick=()=>{
  const s=current()
  $('inference-location').value=s.location ?? 'auto'
  $('workspace-access').value=s.access ?? 'default'
  $('no-external').checked=!!s.offline
  accessNote()
  $('access-dialog').showModal()
}
for (const id of ['no-external','workspace-access','inference-location']) $(id).onchange=accessNote
$('cancel-access').onclick=()=>$('access-dialog').close()
$('reset-grants').onclick=async()=>{
  const {id,access='default',location='auto',offline=false}=current()
  if (await invoke('taskAccess',{id,access:access==='full'?'default':access,location,offline,reset:true})) {
    $('access-dialog').close()
    toast(tr('已清除当前对话的读取授权'))
  }
}
$('access-form').onsubmit=async e=>{
  e.preventDefault()
  if (await invoke('taskAccess',{id:selected,access:$('workspace-access').value,
    location:$('inference-location').value,offline:$('no-external').checked},e.submitter))
    $('access-dialog').close()
}
$('quick-policy').onchange = async () => {
  await invoke('modifySession', {
    id: selected,
    policy: $('quick-policy').value,
  })
  render()
}
$('export').onclick = async () => {
  if (await invoke('exportSession', { id: selected })) toast(tr('已导出 Markdown'))
}

$('fork').onclick = () => newSession(current())
$('skill').onclick = () => go('library')
$('attach').onclick = async () => {
  const {id,workspace}=current()
  const content=await invoke('attachment',{id},$('attach'))
  if(!content||selected!==id||current()?.workspace!==workspace)return
  if(Array.isArray(content)) references.add(content)
  else if(typeof content==='string')insert(content)
  else await pictures.stage(current(),()=>content)
}
$('prompt').addEventListener('paste',e=>pictures.paste(e,current()))
$('import-skill').onclick = async () => {
  const result = await invoke('importSkill')
  if (result) toast(tr('已保存在技能库'))
}
$('add-agent').onclick = () => {
  $('acp-form').reset()
  $('acp-dialog').showModal()
}
$('pick-agent').onclick = async () => {
  const file = await invoke('chooseAgent')
  if (file) $('acp-file').value = file
}
$('acp-form').onsubmit = async (e) => {
  e.preventDefault()
  const raw = Object.fromEntries(new FormData(e.target))
  try {
    raw.args = JSON.parse(raw.args || '[]')
  } catch {
    return toast(tr('参数请填写 JSON 字符串数组。'), true)
  }
  if (await invoke('registerAgent', raw, e.submitter)) $('acp-dialog').close()
}
function renderLibrary() {
  $('extensions').replaceChildren(
    ...state.extensions.map(
      (x) =>
        item(x.label, 'ACP · stdio', '', [
          button(tr('移除'), () =>
            confirmAction(tr('移除 ACP Agent'), tr('项目检查将不再使用此扩展。'), () =>
              invoke('removeAgent', { id: x.id }),
            ),
          ),
        ]).row,
    ),
  )
  $('templates').replaceChildren(
    ...[
      ...state.skills.map((s) => ['BookMarked', s.name, s.text, s.id]),
      ...templates,
    ].map(([i, title, prompt, id]) => {
      const actions = [button(tr('插入草稿'), () => insert(prompt))]
      if (id)
        actions.unshift(
          ico('Trash2', tr('移除技能'), () =>
            confirmAction(tr('移除技能'), tr('将从本机技能库移除此副本。'), () =>
              invoke('forgetSkill', { id }),
            ),
          ),
        )
      const { row, text } = item(
        title,
        id ? tr('用户技能 · ') + prompt.length + tr(' 字符') : prompt,
        null,
        actions,
      )
      if (id) {
        const d = el('details', 'tool')
        d.append(el('summary', '', tr('查看内容')), el('pre', '', prompt))
        text.append(d)
      }
      row.prepend(icon(i))
      row.classList.add('api-item')
      return row
    }),
  )
}
$('filter-tools').oninput = () => {
  const value = $('filter-tools').value.trim().toLowerCase()
  for (const row of $('capability-list').querySelectorAll('li'))
    row.hidden = !(row.dataset.terms || row.textContent.toLowerCase()).includes(
      value,
    )
  for (const d of $('capability-list').querySelectorAll('details')) {
    d.hidden = !d.querySelector('li:not([hidden])')
    d.open = !!value && !d.hidden
  }
}
$('save-browser').onclick = async () => {
  servers = null
  if (
    await invoke('browserSettings', {
      channel: $('channel').value,
      enabled: $('browserEnabled').checked,
      storage: $('browser-storage').checked,
      localKit: $('local-kit').checked,
      visible: $('visible').checked,
    })
  )
    toast(tr('浏览器设置已保存'))
}
$('prompt').oninput = () => {
  $('send').disabled = !canSend(current())
  if (selected) localStorage.setItem('draft:' + selected, $('prompt').value)
}
$('chat-form').onsubmit = async (e) => {
  e.preventDefault()
  const text = $('prompt').value.trim() || (pictures.attached ?
    (english?'Describe this image and transcribe the legible text.':'请描述这张图片，并提取其中清晰可见的文字。'):''),
    id = selected
  if ($('send').disabled || !canSend(current())) return
  const session = current(), files = references.files
  const picture=pictures.take(session)
  references.clear()
  $('prompt').value = ''
  localStorage.removeItem('draft:' + id)
  $('send').disabled = true
  const enqueue=state.running===id
  const priorMessages=current()?.messages.length ?? 0
  const result = enqueue
    ? await invoke('queuePrompt',{id,text,files,action:'add',turn:session.messages.at(-1)?.id})
    : await invoke('run',{id,text,files,english,picture})
  if (
    !result &&
    !localStorage.getItem('draft:' + id) &&
    (enqueue || !state.sessions
      .find((s) => s.id === id)
      ?.messages.slice(priorMessages).some((m) => m.role==='user' && m.text === text))
  ) {
    references.restore(session, files)
    localStorage.setItem('draft:' + id, text)
    if (selected === id) {
      $('prompt').value = text
      if(picture)await pictures.stage(current(),()=>picture)
    }
  }
  render()
}
function theme(value) {
  document.documentElement.dataset.theme = value
  localStorage.setItem('theme', value)
  void root.invoke('windowTheme', { theme: value })
  $('theme').replaceChildren(icon(value === 'dark' ? 'Sun' : 'Moon'))
}
theme(localStorage.getItem('theme') || 'light')
$('theme').onclick = () =>
  theme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')
const checkEntries=[
  ['npm test','项目测试','Package tests'],
  ['node --test','Node.js 测试','Node.js tests'],
  ['python -m unittest discover','Python 测试','Python tests'],
  ['npm run lint','代码规范','Lint'],
  ['npm run typecheck','类型检查','Type check'],
  ['npm run build','构建项目','Build'],
  ['pytest -q','Pytest 测试','Pytest'],
  ['cargo test --offline','Rust 测试','Rust tests'],
  ['go test ./...','Go 测试','Go tests'],
  ['dotnet test --no-restore','.NET 测试','.NET tests'],
  ['cmake --build build','CMake 构建','CMake build'],
  ['ctest --test-dir build --output-on-failure','CTest 测试','CTest'],
]
function palette(checks=false) {
  const list = [
    [tr('新建任务'), () => newSession()],
    [tr('添加模型连接'), () => apiEdit()],
    [tr('打开模型与 API'), () => go('models')],
    [tr('配置 MCP 工具'), () => go('mcp')],
    [tr('技能与指令'), () => go('library')],
    [tr('切换主题'), () => $('theme').click()],
    ...(current()
      ? [
          [tr('查看任务成果'), () => { go('workspace');dock.show('results') }],
          [tr('查看执行过程'), () => { go('workspace');dock.show('activity') }],
          [tr('浏览工作区文件'), () => { go('workspace');dock.show('files') }],
          [tr('运行内置工具'), () => { go('workspace');dock.show('tools') }],
          [english?'Project checks…':'项目检查…', () => palette(true)],
          [tr('项目记忆'), () => memoryDialog()],
          [tr('会话设置'), settings],
          [tr('创建分支'), () => newSession(current())],
          [tr('导出会话'), () => $('export').click()],
        ]
      : []),
    ...state.sessions.map((s) => [
      diagnostic(tr(s.title)),
      () => selectSession(s.id),
    ]),
  ]
  const session=current()
  const filter = $('command-query')
  filter.value = ''
  const previous=$('command-info')
  previous.hidden=!checks
  if(checks){
    const blocked=session?.access==='read'||session?.offline
    const wrongMode=!['auto','build'].includes(session?.policy)
    const draft=!!($('prompt').value.trim() || references.files.length)
    list.length=0
    const note=blocked?
      (english?'Project checks are disabled by your access settings.':'当前权限禁止运行项目检查。'):
      wrongMode?(english?'Choose Auto or Build in the composer first.':'请在输入框下方切换为自动或编写模式。'):
      draft?(english?'Finish or clear your draft before inserting a command.':'请先发送或清空当前草稿，再选择命令。'):
      session?.access==='full'?
        (english?'Insert only. Sending the next task runs project code without another prompt.':'选择只会填入命令。发送后将以完全访问权限执行项目代码。'):
        (english?'Insert a command, then send it to review. Local tools must be installed.':'选择命令填入输入框，发送后再确认。对应工具需已安装。')
    previous.textContent=note
    if(blocked)list.push([english?'Review access':'查看权限',()=>$('quick-access').click()])
    if(session&&!blocked&&!wrongMode&&!draft){
      for(const [command,cn,en] of checkEntries){
        list.push([(english?en:cn)+' · '+command,()=>{
          if(current()?.id===session.id&&!$('prompt').value.trim()&&!references.files.length)insert(command)
        }])
      }
    }
    list.push([english?'Back to commands':'返回命令列表',()=>palette()])
  }
  filter.oninput = () => {
    const actions = list
      .filter(([name]) =>
        name.toLowerCase().includes(filter.value.toLowerCase()),
      )
      .slice(0, 40)
    $('command-list').replaceChildren(
      ...actions.map(([name, fn]) =>
        button(name, () => {
          $('palette').close()
          fn()
        }),
      ),
    )
  }
  filter.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      $('command-list').firstElementChild?.click()
    }
    if (e.key === 'ArrowDown') $('command-list').firstElementChild?.focus()
  }
  filter.oninput()
  $('palette').showModal()
  filter.focus()
}
$('command').onclick = () => palette()
document.addEventListener('keydown', (e) => {
  if (e.isComposing || document.querySelector('dialog[open]')) return
  if (e.shiftKey && !e.altKey && (e.ctrlKey || root.macOS && e.metaKey) &&
      e.key.toLowerCase()==='k' && current() && view==='workspace') {
    e.preventDefault()
    if (!e.repeat) dock.show('tools')
    return
  }
  if (!e.ctrlKey && !(root.macOS && e.metaKey && !e.altKey && !e.shiftKey)) return
  const fn = {
    k: () => palette(),
    n: () => newSession(),
    f: () => $('search').focus(),
  }[e.key.toLowerCase()]
  if (fn) {
    e.preventDefault()
    fn()
  }
})

$('prompt').onkeydown = (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey) return
  // Some IMEs report 229 on the commit key even after compositionend.
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  if (!e.repeat && !$('send').disabled) $('chat-form').requestSubmit()
}
$('local-remainder').textContent=english?'Continue locally':'余下转本机'
$('local-remainder').title=english?'Cancel remote inference. Data already sent cannot be recalled. Tools retain their own permissions.':'停止远程推理，已发送的数据无法撤回。工具仍按原权限运行。'
$('local-remainder').onclick=()=>invoke('useLocal',{id:selected})
$('stop').onclick = (e) => invoke('cancel', {}, e.target)
$('add-model').onclick = (e) => importWeights('importModel', e.target)
$('add-model-dir').onclick = (e) => importWeights('importDirectory', e.target)
$('stop-model').onclick = async (e) => {
  await invoke('stopModel', {}, e.target)
  state = await root.invoke('state')
  render()
}
$('reveal-data').onclick = async () => {
  const error = await invoke('revealData')
  if (error) toast(error, true)
}
$('add-mcp').onclick = () => mcpEdit()
mcpForm.elements.transport.onchange = mcpFields
mcpForm.onsubmit = async (e) => {
  e.preventDefault()
  const row = Object.fromEntries(new FormData(mcpForm))
  row.enabled = mcpForm.dataset.enabled !== 'false'
  row.addOnly = !mcpForm.elements.name.readOnly
  try {
    row.args = row.transport === 'stdio' ? JSON.parse(row.args || '[]') : []
  } catch {
    toast(tr('参数必须填写为 JSON 字符串数组'), true)
    return
  }
  if (await invoke('mcpSave', row, e.submitter)) {
    $('mcp-dialog').close()
    servers = null
    renderMcp()
  }
}
$('inspect-mcp').onclick = async (e) => {
  const result = await invoke('mcpInspect', { id: selected }, e.target)
  if (result) {
    servers = result.data ?? []
    renderMcp()
    $('filter-tools').focus()
  }
}
$('content-attach').onclick = () => {
  $('prompt').value = [$('prompt').value, $('content-result').value]
    .filter(Boolean)
    .join('\n\n')
  $('prompt').dispatchEvent(new Event('input'))
  $('content-dialog').close()
  go('workspace')
  $('prompt').focus()
}

const dock=createDock({md,el,button,ico,icon,invoke,insert,toast,openPage,coloredPatch,confirmAction,
  testTool,serverLabel,getState:()=>state,current,references})
setupCatalog({$, root, el, button, toast, invoke})
const pendingAnswers = new WeakSet()
root.onEvent((event) => {
  if(event.type==='engine:compare')return deviceComparison.step(event)
  if (event.type === 'studio:state') {
    state = event.data
    render()
    return
  }
  if (!state) return
  if (event.type === 'engine:stopped') {
    state.engine = null
    render()
    return
  }
  if (event.type === 'approval:open') {
    state.approvals.push(event)
    render()
    return
  }
  if (event.type === 'approval:closed') {
    state.approvals = state.approvals.filter((row) => row.id !== event.id)
    render()
    return
  }
  const session = state.sessions.find((row) => row.id === event.sessionId)
  const message = session?.messages.find((row) => row.id === event.messageId)
  if (!message) return
  if (event.type === 'agent:delta') {
    message.text += event.delta
    if (session.id === selected && view === 'workspace') {
      const transcript = $('transcript')
      const body = transcript.querySelector(
        `[data-id="${message.id}"] .message-body`,
      )
      // Batch token bursts into at most one Markdown render per frame.
      if (body && !pendingAnswers.has(body)) {
        pendingAnswers.add(body)
        requestAnimationFrame(() => {
          pendingAnswers.delete(body)
          if (!body.isConnected) return
          const stick = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 85
          const restoreCodeScroll = rememberCodeScroll(body)
          renderAnswer(body, displayText(message.text), message, session)
          restoreCodeScroll()
          if (stick) transcript.scrollTop = transcript.scrollHeight
        })
      }
    }
    return
  }
  if (event.type === 'agent:flow') message.flow = event.flow
  if (event.type === 'agent:context') message.context = event
  if (event.type === 'agent:catalog') message.catalog=event
  if (event.type === 'agent:plan') message.steps = event.steps
  if (event.type === 'agent:request') message.requests = event.count
  if (event.type === 'agent:notice') message.notice = event.text
  if (event.type === 'agent:change') (message.changes ??= []).push(event.change)
  if (event.type === 'agent:tool') {
    const existing = message.tools.find((tool) => tool.id === event.id)
    if (existing) Object.assign(existing, event)
    else message.tools.push(event)
  }
  if (event.cache) message.cache=event.cache
  if (session.id === selected && view === 'workspace') renderWork(session)
})
state = await root.invoke('state')
selected =
  state.sessions.find(
    (x) => !x.archived && x.id === localStorage.getItem('recent'),
  )?.id ?? state.sessions.find((x) => !x.archived)?.id
$('prompt').value = localStorage.getItem('draft:' + selected) ?? ''
const restoreView = sessionStorage.getItem('restore-view')
sessionStorage.removeItem('restore-view')
if (restoreView) go(restoreView)
else render()
$('language').onclick = () => {
  if (selected) localStorage.setItem('draft:'+selected, $('prompt').value)
  sessionStorage.setItem('restore-view',view)
  localStorage.setItem('locale',document.documentElement.lang==='en'?'zh-CN':'en')
  invoke('reloadLanguage')
}
const devices = await deviceQuery
$('devices').textContent = root.macOS && !devices.some(d=>d.names.length)
  ? tr('未检测到 Metal 运行时，仍可连接本地 API。') : devices.length
  ? devices
      .filter((d) => d.names.length)
      .map((d) => d.backend.toUpperCase() + tr(' 可用'))
      .join(' · ') || tr('未检测到可用设备')
  : tr('设备探测失败')
