import {interruptTools} from '../agents/tool-batch.mjs'
import {openChrome} from '../platform/chrome.mjs'
import {checkCommand} from '../core/check-command.mjs'
import {projectCheckRun} from '../tools/project-check.mjs'
import {githubIntent,forbidsNetwork,localInference,projectCheck} from '../core/intent.mjs'
import {githubRun,verifyGithub,repoAccess} from '../tools/github.mjs'
import {inspectImage} from '../models/image-input.mjs'
import {currentPageImage} from '../core/image-intent.mjs'
import {pickPicture,takePicture,pictureChunk} from './picture.mjs'
import {photoOptions,resolvePhoto,remotePhotoRun} from './remote-picture.mjs'
import {photoAvailable,photoModel,photoRun} from '../models/photo-reader.mjs'
import {photoTarget} from '../core/photo-target.mjs'
import { inspectMtp } from '../models/mtp.mjs'
import { ModelDownloads } from './downloads.mjs'
import { platform } from '../platform/index.mjs'
import { testPreview } from './web-preview.mjs'
import { standalone } from '../agents/web-build.mjs'
import { setupPreview, preparePreview } from './preview.mjs'
import { diagnostic, displayText } from '../core/privacy.mjs'
import { inspectRead } from '../core/file-reads.mjs'
import { createEncoder } from '../core/vectors.mjs'
import { accountLane, clients, checkClients, setClientFile } from '../agents/clients/cloud-worker.mjs'
import { member, openUnified, needsTeam } from '../agents/unified.mjs'
import { memoryCommand, upsertMemory, scopeKey } from '../core/context.mjs'
import {
  normalize,
  fitLocalProfile,
  publicRow,
  credential,
  check,
  listModels,
} from '../models/connections.mjs'
import { directoryPage } from '../core/directory.mjs'
import {previewUndo,restoreSelection} from '../core/restore.mjs'
import { browse, projectPath, readProject } from '../core/project.mjs'
import { TextAttachments } from './text-attachments.mjs'
import { ProjectIndex } from '../core/navigation.mjs'
import { editQueue, canDispatch } from '../agents/followups.mjs'
import { filePrompt, messageText } from '../core/file-references.mjs'
import {
  safeStorage,
  app,
  BrowserWindow,
  clipboard,
  net,
  dialog,
  ipcMain,
  globalShortcut,
  shell,
} from 'electron'
import { randomUUID } from 'node:crypto'
import {panelTools} from '../tools/panel-operations.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import {
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { modelLimits } from '../models/model-settings.mjs'
import {GraphCache,snapshotKey} from '../models/graph-cache.mjs'
import {recordCache} from '../core/cache.mjs'
import {compareDevices} from '../models/device-comparison.mjs'
import { AscendCore } from '../models/engine.mjs'
import {addProjector,projectorChoices,withProjector} from './vision-files.mjs'
import { inspectModels, modelGroup, readModelProfile, reconcileModels } from '../models/gguf.mjs'
import { browserEntry, openCodex } from '../agents/clients/adapters.mjs'
import {matchingGGUF,uniqueMain} from '../models/qwen4-device.mjs'
import {packFamily} from '../models/qwen4-pack.mjs'
import {DesktopSession,openBridge} from '../tools/desktop.mjs'
import {BrowserSessions} from '../tools/browser-sessions.mjs'
import { inspectMcp, withMcp, searchRegistry,builtInMcp,contactSummary,canUseMcp } from '../tools/mcp.mjs'

const here = import.meta.dirname
const projectRoot = resolve(here, '../..')
const runtime =
  process.env.ASCEND_RUNTIME_ROOT ??
  join(app.isPackaged ? process.resourcesPath : projectRoot, 'runtime')
const encoder = createEncoder(runtime)
const photoDir=join(runtime,'vision')
const localPhotoModel=photoAvailable(photoDir)?photoModel:null
function pictureEngine(s){
  return photoTarget(s,s.provider==='local'?localSlots(s).local:null,localPhotoModel,
    !localPhotoModel&&photoOptions(s,data.connections,runtime).length>0)
}
const home = app.isPackaged ? dirname(process.execPath) : projectRoot
const preferred = platform.dataDirectory(home, app)
const statePath = resolve(process.env.ASCEND_STUDIO_STATE ?? preferred)
const settingsFile = join(statePath, 'studio.json')
const textAttachments = new TextAttachments()
const initial = {
  version: 7,
  memories: [],
  preferred: 'local',
  skills: [],
  extensions: [],
  connections: [],
  browserEnabled: true,
  browserStorage: false,
  localKit: true,
  visible: false,
  models: [],
  sessions: [],
  servers: [],
  selectedModel: null,
  backend: 'auto',
  browser: platform.defaultBrowser,
  context: null,
}
let data,
  win,
  engine,
  helperEngine,
  snapshots,
  activeRun,
  oauthClient,
  comparison, recommendation,
  operation = null,
  quit = false,
  persistQueue = Promise.resolve()
const approvals = new Map()
const githubGrants = new Map()
const browsers=new BrowserSessions(runtime)
const manualTools=panelTools(runtime,browsers)
const githubRequest = (url,options) => net.fetch(url,{...options,bypassCustomProtocolHandlers:true})
let draftChange = Promise.resolve()
let undoJob = Promise.resolve()
function updateDraft(change) {
  const pending = draftChange.then(change)
  draftChange = pending.catch(() => {})
  return pending
}

function broadcast(event) {
  if (win && !win.isDestroyed()) win.webContents.send('studio:event', event)
}
const downloads = new ModelDownloads({
  cacheRoot:statePath,
  packed: () => !!platform.qwen4Host && existsSync(platform.qwen4Host(runtime)),
  directory: () => data.downloadDirectory || join(statePath, 'models'),
  models: () => [...data.models,...(data.visionFiles||[]), ...(data.qwen4Draft ? [{path:data.qwen4Draft}] : [])],
  register: (paths, draft, vision) => vision ? registerVision(paths[0],vision)
    : draft ? registerDraft(paths[0]) : registerModels(paths),
  broadcast,
})
function snapshot() {
  const {downloadDirectory, qwen4Draft, visionFiles, clientFiles, githubAccount, ...visible} = data
  return {
    ...visible,
    github:githubAccount ? {repo:githubAccount.repo,login:githubAccount.login} : null,
    models: platform.managedInference ? data.models : [],
    draftName: qwen4Draft ? basename(qwen4Draft) : null,
    draftEnabled: Boolean(qwen4Draft && data.enableDraft),
    memories: data.memories.map(({ embedding, fingerprint, ...item }) => ({
      ...item,
      indexed: !!embedding,
    })),
    connections: data.connections.map(publicRow),
    clients: clients(runtime),
    engine: engine.active,
    helper: helperEngine.active,
    localPhotoModel,
    loading: operation !== null,
    running: activeRun?.session.id ?? null,
    canSwitch:!!activeRun?.client?.canSwitch?.(),
    approvals: [...approvals].map(([id, entry]) => ({ id, ...entry.request })),
  }
}
function persist() {
  const state = JSON.stringify(data, null, 2)
  const operation = persistQueue.then(async () => {
    const temp = `${settingsFile}.tmp`
    await writeFile(temp, state + '\n', 'utf8')
    await rename(temp, settingsFile)
  })
  persistQueue = operation.catch(() => {})
  return operation
}
async function save() {
  await persist()
  broadcast({ type: 'studio:state', data: snapshot() })
}
const sessionFor = (id) => data.sessions.find((session) => session.id === id)
const modelFor = (id) => data.models.find((model) => model.id === id)
function registerVision(path,source){
  return updateDraft(async()=>{
    const id=await addProjector(data.visionFiles??=[],path,source)
    await save()
    return id
  })
}

function launchProfile(model, backend) {
  if(model?.visionId)return withProjector(data.visionFiles??[],model)
  if (model?.device || !platform.mtpConverter || !['cuda','auto'].includes(backend) || model?.family !== 'qwen4' || !data.enableDraft || !data.qwen4Draft)
    return model
  return {...model, mtp:data.qwen4Draft}
}

function updateSession(s, message, event) {
  if (event.type === 'agent:flow') {
    message.flow = event.flow
    if (event.flow.privateContext) message.privateContext = true
    if (event.flow.answeredBy) message.model=event.flow.answeredBy
    if (
      event.flow.phase === 'working' &&
      event.flow.tasks.some((t) => t.finished)
    )
      void persist().catch(() => {})
  }
  if (event.type === 'agent:context') message.context = event
  if (event.type === 'agent:catalog') message.catalog=event
  if (event.type === 'agent:change') (message.changes ??= []).push(event.change)
  if (event.type === 'agent:plan') message.steps = event.steps
  if (event.type === 'agent:request') message.requests = event.count
  if (event.type === 'agent:requestError') message.requestError = event.message
  if (event.type === 'agent:notice') message.notice = event.text
  if (event.type === 'agent:resume') { message.resumeText = true; message.resumeProvider = event.provider; message.resumeLocalId = s.localId }
  if (event.type === 'agent:usage') {
    const usage = (message.usage ??= { input: 0, output: 0, cached: 0 })
    for (const key of Object.keys(usage)) usage[key] += Number(event[key]) || 0
  }
  if (event.type === 'agent:delta') message.text += event.delta
  if (event.type === 'agent:tool') {
    const tool = message.tools.find((tool) => tool.id === event.id)
    const started=tool?.started ?? Date.now()
    event={...event,started,...(event.status!=='running' ? {duration:Date.now()-started} : {})}
    if (tool) Object.assign(tool, event)
    else message.tools.push(event)
  }
  const cache=recordCache(message,event)
  if (cache) event={...event,cache}
  broadcast({ ...event, sessionId: s.id, messageId: message.id })
}

function ask(session, {invalidate,...request}) {
  if(invalidate?.aborted)return Promise.resolve(false)
  const id = randomUUID()
  return new Promise((resolve) => {
    const withdraw=()=>finish(false)
    const finish = (yes) => {
      invalidate?.removeEventListener('abort',withdraw)
      if (!yes && !invalidate?.aborted && activeRun?.session===session) activeRun.blockQueue=true
      clearTimeout(timer)
      approvals.delete(id)
      broadcast({ type: 'approval:closed', id })
      resolve(yes)
    }
    const lifetime=180_000
    request={...request,expiresAt:Date.now()+lifetime}
    const timer = setTimeout(() => finish(false), lifetime)
    invalidate?.addEventListener('abort',withdraw,{once:true})
    approvals.set(id, {
      finish,
      request: { ...request, sessionId: session.id },
    })
    broadcast({ ...request, type: 'approval:open', id, sessionId: session.id })
  })
}

function registeredServers() {
  const browser = browserEntry(
    runtime,
    statePath,
    data.browser,
    data.browserStorage,
  )
  if (data.visible)
    browser.args = browser.args.filter((arg) => arg !== '--headless')
  browser.enabled = data.browserEnabled
  const workspace = {
    name: 'studio_local',
    transport: 'stdio',
    enabled: data.localKit,
    command: platform.nodePath(runtime),
    args: [join(here, '../tools/workbench.mjs'), runtime],
    timeout: 30,
  }
  return [browser, workspace, ...data.servers]
}
function npxServer(item, args) {
  return {
    ...item,
    command: platform.nodePath(runtime),
    args: [join(platform.npmRoot(runtime), 'bin/npx-cli.js'), ...args],
    env: {
      npm_config_cache: join(statePath, 'npm-cache'),
      npm_config_update_notifier: 'false',
    },
  }
}
async function validateMcp(row) {
  if (
    !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(row?.name ?? '') ||
    ['browser', 'studio_local'].includes(row.name)
  )
    throw new Error('MCP 名称使用 1–32 个英文字母、数字、连字符或下划线。')
  const item = {
    name: row.name,
    enabled: row.enabled !== false,
    transport: row.transport,
    timeout: Number(row.timeout) || 60,
  }
  if (
    !Number.isSafeInteger(item.timeout) ||
    item.timeout < 5 ||
    item.timeout > 900
  )
    throw new Error('工具超时范围为 5–900 秒。')
  if (row.transport === 'stdio') {
    if (
      typeof row.command !== 'string' ||
      !row.command.trim() ||
      !Array.isArray(row.args) ||
      row.args.some((arg) => typeof arg !== 'string')
    ) {
      throw new Error('stdio 需要可执行文件和字符串数组形式的参数。')
    }
    item.command = row.command.trim()
    item.args = row.args
    if (/^npx(?:\.cmd)?$/i.test(item.command)) {
      return npxServer(item, item.args)
    }
  } else if (row.transport === 'streamable-http') {
    const url = new URL(row.url)
    if (
      url.username ||
      url.password ||
      (url.protocol !== 'https:' &&
        !(
          url.protocol === 'http:' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        ))
    ) {
      throw new Error('远程 MCP 使用 HTTPS，本机 MCP 可以使用 HTTP。')
    }
    item.url = url.href
    if (row.bearerEnv) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.bearerEnv))
        throw new Error('Bearer 令牌填写环境变量名。')
      item.bearerEnv = row.bearerEnv
    }
  } else throw new Error('选择 stdio 或 Streamable HTTP。')
  return item
}

let apiProbe
async function probeConnection(raw,discover) {
  const row=connection(raw,discover)
  const key=credential(row,safeStorage)
  apiProbe?.controller.abort()
  const task={id:raw.probeId,controller:new AbortController()}
  apiProbe=task
  try {
    return await (discover ? listModels(row,key,task.controller.signal)
      : check(row,key,raw.testTools===true,task.controller.signal))
  } finally {
    if(apiProbe===task)apiProbe=null
  }
}
function connection(raw, discover = false) {
  const old = data.connections.find((c) => c.id === raw.id)
  if (raw.id && !old) throw Error('连接已移除。')
  return normalize(raw, old, safeStorage, discover)
}
const connectionFor = (id) => data.connections.find((c) => c.id === id) ??
  clients(runtime).find(c=>c.id===id && c.installed)
function getSession(id) {
  const s = sessionFor(id)
  if (!s) throw Error('会话不存在。')
  return s
}
function idle() {
  if (activeRun || operation) throw Error('请先等待当前操作结束。')
}
function teamConfig(raw, provider) {
  const roster = [...new Set(raw.roster ?? ['helper'])].filter(
    (id) =>
      id !== provider &&
      (platform.managedInference || !['local','helper'].includes(id)) &&
      (['local', 'helper', 'account-cloud'].includes(id) || connectionFor(id)),
  )
  const width = Number(raw.width ?? 3)
  if (!Number.isInteger(width) || width < 1 || width > 4)
    throw Error('并行数应为 1–4。')
  const preferences = Object.fromEntries(
    [provider, ...roster]
      .filter((id) =>
        ['analysis', 'research', 'code', 'review'].includes(
          raw.preferences?.[id],
        ),
      )
      .map((id) => [id, raw.preferences[id]]),
  )
  return {
    roster,
    width,
    preferences,
    useMemory: raw.useMemory !== false,
    autoMemory: raw.autoMemory !== false,
    parallelEdits: raw.parallelEdits !== false,
  }
}
function sessionConfig(raw) {
  const { provider = 'local', policy = 'plan', budget = 12 } = raw
  const row = connectionFor(provider)
  if (provider !== 'local' && !row) throw Error('请先添加连接。')
  if (
    !['auto', 'plan', 'build', 'chat', 'research'].includes(policy) ||
    !Number.isInteger(+budget) ||
    budget < 1 ||
    budget > 48
  )
    throw Error('检查工作模式和推理上限。')
  const available = registeredServers().filter((x) => x.enabled)
  const allowed = available
    .filter((x) => raw.tools?.includes(x.name))
    .map((x) => x.name)
  return {
    runtime: 'studio',
    provider,
    localId:
      provider === 'local' && engine.active ? data.selectedModel : null,
    reply: { style: 'balanced', length: 'auto' },
    policy,
    budget: +budget,
    tools: allowed,
    access:'default', location:'auto', offline:false,
    ...teamConfig(raw, provider),
  }
}
function newSession(workspace, raw) {
  const row = {
    id: randomUUID(),
    workspace: resolve(workspace),
    ...sessionConfig(raw),
    title: '新任务',
    messages: [],
    created: Date.now(),
  }
  data.sessions.unshift(row)
  return row
}
function localSlots(session) {
  const id = session.localId ?? data.selectedModel
  if (
    session.provider === 'local' &&
    id &&
    id === data.helperId &&
    helperEngine.active
  )
    return { local: helperEngine.active, helper: engine.active }
  return {
    local:
      session.provider !== 'local' || id === data.selectedModel
        ? engine.active
        : null,
    helper: helperEngine.active,
  }
}
async function openRun(session, question, target, english) {
  if (!(await stat(session.workspace)).isDirectory())
    throw Error('会话的工作区目录已不存在。')
  const run = activeRun
  const notify = (event) => {
    if (run === activeRun) updateSession(session, run.message, event)
  }
  const request = (r) => (run.cancelled ? false : ask(session, r))
  if(run.externalPhoto)return remotePhotoRun({
    image:run.image,question,notify,ask:request,runtime,directory:statePath,storage:safeStorage,english,
    resolve:()=>resolvePhoto(session,data.connections,runtime,run.externalPhoto,question),
  })
  if(run.photoReader)return photoRun({dir:photoDir,image:run.image,question,notify})
  if (target?.kind==='script') return projectCheckRun({question,runtime,workspace:session.workspace,
    notify,ask:request,access:run.access,offline:session.offline,policy:session.policy,english})
  if (target) {
    const grants=githubGrants.get(session.id) ?? new Set()
    githubGrants.set(session.id,grants)
    return githubRun({target,previous:session.github,policy:session.policy,workspace:session.workspace,offline:session.offline,
      notify,ask:request,access:run.access,english,open:openChrome,request:githubRequest,
      identity:repo=>repoAccess(()=>data.githubAccount,safeStorage,repo),
      saveTarget:value=>{session.github=value},grant:key=>grants.has(key),remember:key=>grants.add(key)})
  }
  const pool = [],
    warnings = []
  const ids = run.visual ? ['local'] : [
    session.provider,
    ...(standalone(question) &&
    ['auto', 'build'].includes(session.policy) &&
    session.budget >= 2
      ? session.roster.filter(
          (id) => id === 'helper' || id === 'local' || connectionFor(id),
        )
      : needsTeam(question) && session.budget >= 4
        ? session.roster
        : []),
  ]
  const offline = session.offline===true || forbidsNetwork(question)
  const localOnly = run.visual || offline || session.location==='local' || localInference(question)
  const backup=!ids.includes('local') && !!localSlots(session).local
  if (backup) ids.push('local')
  const cacheScope=JSON.stringify([scopeKey(session.workspace),run.access,session.policy,offline,
    session.location,session.useMemory,session.cacheGeneration,[...session.tools].sort()])
  let standby
  for (const id of new Set(ids)) {
    if (run.cancelled) throw Error('已取消。')
    if (offline && !['local','helper'].includes(id)) continue
    if (localOnly && id.startsWith('account-')) continue
    if (id.startsWith('account-')) {
      const client = connectionFor(id)
      if (!client) {
        if (id===session.provider) throw Error('未找到客户端，请检查安装和登录状态。')
        warnings.push('未找到协作客户端，已跳过。')
        continue
      }
      pool.push(accountLane(id))
      continue
    }
    const profile = connectionFor(id),
      active =
        id === 'local' || id === 'helper' ? localSlots(session)[id] : null
    const main = id === session.provider
    if (localOnly && !active && !profile?.local) continue
    if (!profile && !active) {
      if (main) throw Error('请先启动 Ascend Core 或连接模型 API。')
      if (id !== 'helper' || data.helperId)
        warnings.push('协作模型未连接，已跳过。')
      continue
    }
    const stamp = profile
      ? [profile.id, profile.protocol, profile.base, profile.model].join('|')
      : 'Ascend Core|' + active.identity
    if (main && session.target && session.target !== stamp && profile)
      throw Error('连接信息已变更。请在输入框下方重新选择模型后再发送。')
    if (main) session.target = stamp
    try {
      const lane=member({
          id,
          profile: await fitLocalProfile(profile),
          key: profile ? credential(profile, safeStorage) : '',
          active,
          limits: active ? modelFor(active===engine.active ? data.selectedModel : data.helperId)?.limits : null,
          sessionId: session.id,
          preference: session.preferences?.[id],
          cacheScope,
          snapshotOwner:session.diskCache===true ? session.id : undefined,
        })
      if (backup && id==='local' && !localOnly) standby=lane
      else pool.push(lane)
    } catch (e) {
      if (main) throw e
      warnings.push(profile.label + ' 未连接 · ' + e.message)
    }
  }
  if (!pool.length) throw Error(offline?'离线模式需要已加载的本机模型。':'本轮需要可用的本机模型。')
  const history = session.messages.slice(0,-2).map(m => {
    if (!m.files?.length) return m
    const {files, ...entry} = m
    return {...entry, text: filePrompt(entry.text,files)}
  })
  if (pool[0].id!==session.provider) {
    run.message.model=pool[0].model
    run.message.providerId=pool[0].id
    warnings.push('按本轮限制使用本机模型。')
  }
  return openUnified({
    access:run.access,localOnly,offline,standby,image:run.image,english,
    browserSession:(row,cwd)=>browsers.use(session.id,row,cwd),
    testPreview,
    projectChecks:true,
    pool,
    question,
    instructions: session.note,
    seed: session.seed,
    reply: session.reply,
    runtime,
    directory: statePath,
    workspace: session.workspace,
    policy: session.policy,
    budget: session.budget,
    width: session.width,
    parallelEdits: session.parallelEdits,
    servers: registeredServers().filter(
      (r) => r.enabled && session.tools.includes(r.name),
    ),
    extensions: data.extensions,
    history,
    memories: data.memories,
    encoder,
    autoMemory: session.autoMemory !== false,
    useMemory: session.useMemory,
    warnings,
    notify,
    ask: request,
  })
}
const titleOverlay = (dark) => ({
  color: '#00000000',
  symbolColor: dark ? '#e4e6ef' : '#393e50',
  height: 52,
})
async function draftAvailable() {
  if (!platform.mtpConverter || !existsSync(platform.mtpConverter(runtime))) return false
  const gpu = await platform.cudaMemory()
  return Boolean(gpu && gpu.capability >= 12 && gpu.capability < 13)
}

function registerDraft(path) {
  return updateDraft(async () => {
    const draft = await inspectMtp(path)
    const available = await draftAvailable()
    data.qwen4Draft = draft.path
    data.enableDraft = available
    await save()
    return snapshot()
  })
}

async function registerModels(paths) {
  const {found, skipped} = await inspectModels(paths)
  const imported = []
  for (const {path,label,size,shards,family} of found) {
    const key = modelGroup(path).key
    let model = data.models.find(row=>{
      try { return modelGroup(row.path).key===key }
      catch { return false }
    })
    if (!model) {
      model = {id:randomUUID(),label}
      data.models.push(model)
    }
    Object.assign(model,{path,size,shards,family})
    imported.push(model.id)
  }
  data.selectedModel ??= data.models[0]?.id ?? null
  await save()
  return {...snapshot(),imported,skipped:skipped.length}
}

async function dispatchNext(session) {
  if (!canDispatch(session,activeRun,quit) || operation) {
    if (session.queue?.length && !session.queuePaused && activeRun?.session!==session) {
      session.queuePaused=true
      await save()
    }
    return
  }
  const item=session.queue[0]
  try {
    await actions.run({id:session.id,text:item.text,files:item.files},item.id)
  } catch {
    session.queuePaused=true
    await save()
  }
}
function scheduleNext(session) {
  if (session.queue?.length && !session.queuePaused)
    setImmediate(()=>dispatchNext(session).catch(()=>{}))
}
let desktop
function closeDesktop() {
  const session=desktop
  if (!session) return
  desktop=null
  session.close()
  if (session.shortcut) globalShortcut.unregister('Control+Alt+Escape')
}

let navigation, searching, navigationOwner
function releaseNavigation() {
  searching?.abort()
  navigation?.clear()
  searching=navigation=navigationOwner=null
}
const actions = {
  async desktop({id,op,...payload}) {
    if (!platform.windowsIntegrations) throw Error('UNAVAILABLE')
    if (op==='close') { closeDesktop(); return }
    const s=sessionFor(id)
    if (!s) throw Error('NEED_SESSION')
    idle()
    if (op==='windows') {
      closeDesktop()
      const exe=join(runtime,'ascend','ascend-desktop.exe')
      if (!existsSync(exe)) throw Error('UNAVAILABLE')
      const notify=message=>{
        if (desktop!==session) return
        if (session.speech(message)) {
          closeDesktop()
          broadcast({type:'desktop',eventName:'stop'})
          return
        }
        broadcast({type:'desktop',...message})
      }
      const session=new DesktopSession(openBridge(exe,notify),notify)
      session.id=id
      desktop=session
    }
    const session=desktop
    if (!session||session.id!==id) throw Error('STOPPED')
    if (session.busy) throw Error('BUSY')
    if (op==='execute'||op==='guide') {
      session.shortcut=globalShortcut.register('Control+Alt+Escape',()=>{
        closeDesktop()
        broadcast({type:'desktop',eventName:'stop'})
      })
      if (!session.shortcut) throw Error('NO_SHORTCUT')
    }
    try {
      return await session.handle({op,...payload},localSlots(s).local,s.offline?'read':s.access)
    } finally {
      if (desktop===session && session.shortcut && (op==='execute'||op==='guide')) {
        globalShortcut.unregister('Control+Alt+Escape')
        session.shortcut=false
      }
    }
  },
  async queuePrompt(payload) {
    const session=getSession(payload.id)
    if (operation) throw Error('请先等待当前操作结束。')
    editQueue(session,payload,activeRun)
    await save()
    if (payload.action==='resume' && !activeRun) scheduleNext(session)
    return true
  },
  async inspectWorkspace({ id, path, mode, query, kind, start, read, revision }) {
    if (mode==='release') {
      if (id===navigationOwner) releaseNavigation()
      return true
    }
    const s=getSession(id)
    if (mode==='list') return browse(s.workspace,path ?? '.')
    if (mode==='suggest')return directoryPage(s.workspace,{path,query,limit:12,suggest:true})
    if (mode==='folder') {
      const limit=60
      if(Number.isSafeInteger(start))start=1+Math.floor((start-1)/limit)*limit
      return directoryPage(s.workspace,{path,query,start,revision,limit})
    }
    if (mode==='search') {
      if (typeof query!=='string' || !query.trim() || query.length>160)
        throw Error('请输入 160 字以内的搜索内容。')
      if (navigationOwner!==id || navigation?.workspace!==s.workspace) releaseNavigation()
      navigationOwner=id
      searching?.abort()
      const task=new AbortController()
      searching=task
      if (navigation?.workspace!==s.workspace) navigation=new ProjectIndex(s.workspace,runtime)
      try {
        const found=await navigation.query({query:query.trim(),kind,path,start,limit:40},task.signal)
        return {...found,matches:found.matches.map(hit=>({...hit,text:diagnostic(hit.text)}))}
      } catch (e) {
        if(task.signal.aborted)return null
        throw e
      } finally {
        if(searching===task)searching=null
      }
    }
    if (mode==='text' && read)return inspectRead(await readProject(s.workspace,path),read)
    if (mode==='text' || mode==='reference')
      return textAttachments.workspace(s,path,mode==='text')
    if (mode==='locate') {
      const file=await projectPath(s.workspace,path)
      if (!(await stat(file)).isFile()) throw Error('仅支持工作区文件。')
      shell.showItemInFolder(file)
      return true
    }
    throw Error('不支持的操作。')
  },
  reloadLanguage() {
    setImmediate(() => win?.webContents.reload())
    return true
  },
  windowTheme({ theme }) {
    platform.setTitleOverlay(win, titleOverlay(theme === 'dark'))
  },
  previewPage(payload) {
    return preparePreview(payload, getSession, runtime)
  },
  async saveMemory({ id, memoryId, text, pinned, shared }) {
    idle()
    const s = getSession(id)
    const row = upsertMemory(data.memories, {
      workspace: s.workspace,
      id: memoryId,
      text,
      pinned,
      shared,
    })
    if (memoryId) {
      delete row.topic
      delete row.extractedBy
      delete row.key
      row.auto = false
      row.source = '手动编辑'
    }
    await save()
    return row.id
  },
  async deleteMemory({ id, memoryId }) {
    idle()
    const scope = scopeKey(getSession(id).workspace)
    data.memories = data.memories.filter(
      (x) => x.scope !== scope || x.id !== memoryId,
    )
    await save()
    return true
  },
  async chooseAgent() {
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: platform.agentFilters,
    })
    return picked.canceled ? null : picked.filePaths[0]
  },
  async registerAgent({ file, label, args }) {
    idle()
    if (
      !platform.isAgentPath(file) ||
      !(await stat(file)).isFile() ||
      !label?.trim() ||
      !Array.isArray(args) ||
      args.some((x) => typeof x !== 'string')
    )
      throw Error('请选择本机 EXE，填写名称和 JSON 字符串数组。')
    data.extensions.push({
      id: 'acp-' + randomUUID(),
      file,
      label: label.trim().slice(0, 60),
      args,
    })
    await save()
    return true
  },
  async removeAgent({ id }) {
    idle()
    data.extensions = data.extensions.filter((x) => x.id !== id)
    await save()
    return true
  },
  async importSkill() {
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'SKILL.md', extensions: ['md'] }],
    })
    if (picked.canceled) return false
    const file = picked.filePaths[0]
    if (
      basename(file).toLowerCase() !== 'skill.md' ||
      (await stat(file)).size > 100000
    )
      throw Error('请选择 100 KB 内的 SKILL.md。')
    const text = await readFile(file, 'utf8')
    const name = (
      text.match(/^name:\s*(.+)$/m)?.[1] || basename(dirname(file))
    ).slice(0, 100)
    data.skills.unshift({ id: randomUUID(), name, text })
    await save()
    return true
  },
  async forgetSkill({ id }) {
    data.skills = data.skills.filter((x) => x.id !== id)
    await save()
    return true
  },
  probeApi:raw=>probeConnection(raw,true),
  testApi:raw=>probeConnection(raw,false),
  cancelApiProbe({id}) {
    if (id && apiProbe?.id===id) apiProbe.controller.abort()
    return true
  },
  async saveApi(raw) {
    idle()
    const row = connection(raw)
    data.connections = [row, ...data.connections.filter((x) => x.id !== row.id)]
    if (!raw.forChat) data.preferred = row.id
    await save()
    return row.id
  },
  async removeApi({ id }) {
    idle()
    data.connections = data.connections.filter((x) => x.id !== id)
    if (data.preferred === id) data.preferred = 'local'
    await save()
    return true
  },
  async refreshClients() {
    idle()
    operation='clients'
    try {
      await checkClients(runtime,statePath)
      return true
    } finally {
      operation=null
      broadcast({type:'studio:state',data:snapshot()})
    }
  },
  async chooseClient({ id, reset }) {
    idle()
    if (!clients(runtime).some(c=>c.id===id)) throw Error('不支持的客户端。')
    let file
    if (!reset) {
      const result = await dialog.showOpenDialog(win, {
        properties: ['openFile'], filters: [{ name:'CLI', extensions:['exe','js'] },
          { name:'All files', extensions:['*'] }],
      })
      if (result.canceled) return false
      file = result.filePaths[0]
      if (!(await stat(file)).isFile()) throw Error('请选择对应客户端的 CLI 文件。')
    }
    idle()
    setClientFile(id, file)
    data.clientFiles ??= {}
    if (file) data.clientFiles[id] = file
    else delete data.clientFiles[id]
    await save()
    return true
  },
  async setPreferred({ id }) {
    if (id !== 'local' && !connectionFor(id)) throw Error('连接已移除。')
    data.preferred = id
    await save()
    return true
  },
  searchRegistry,
  async browserSettings({ enabled, channel, visible, storage, localKit }) {
    idle()
    if (!['msedge', 'chrome'].includes(channel))
      throw Error('选择 Edge 或 Chrome。')
    await browsers.close()
    data.browser = channel
    data.browserEnabled = !!enabled
    if (typeof storage === 'boolean') data.browserStorage = storage
    if (typeof localKit === 'boolean') data.localKit = localKit
    data.visible = !!visible
    await save()
    return true
  },
  async resetBrowser({id}) {
    idle()
    await browsers.reset(getSession(id).id)
    return true
  },
  async mcpTest(request) {
    idle()
    const {id,name}=request
    const session=id==null?null:getSession(id)
    const server=registeredServers().find(s=>s.name===name && s.enabled)
    const cwd=session?.workspace??join(statePath,'projects','scratch')
    operation='panel-tool'
    try {return await manualTools.run(server,cwd,request)}
    finally {operation=null}
  },
  stopPanelTool({requestId}) {
    return manualTools.stop(requestId)
  },
  async detachModel({id, provider, localId}) {
    idle()
    const s = getSession(id)
    if (provider==='local') {
      const helper = helperEngine.active && data.helperId===localId
      if (!helper && !(engine.active && data.selectedModel===localId))
        throw Error('模型已卸载。')
      await actions.stopModel({helper:!!helper})
      if (s.provider!=='local' || (s.localId ?? data.selectedModel)!==localId) return true
    } else if (s.provider!==provider || !connectionFor(provider)) {
      throw Error('连接已变更，请重新选择。')
    }
    // Keep saved endpoints and keys intact. This conversation needs an explicit reconnect.
    s.provider='disconnected'
    s.localId=null
    delete s.target
    delete s.kv
    delete s.consents
    s.roster = s.roster.filter(x=>x!==provider)
    await save()
    return true
  },
  async selectModel({ id, provider, localId }) {
    idle()
    const s = getSession(id)
    if (provider === 'local') {
      if (!modelFor(localId)) throw Error('模型已移除，请重新选择。')
      if (
        !(engine.active && data.selectedModel === localId) &&
        !(helperEngine.active && data.helperId === localId)
      ) {
        await actions.startModel({
          id: localId,
          backend: 'auto',
          keepDefault: true,
        })
        localId=data.selectedModel
      }
    } else if (!connectionFor(provider)) throw Error('连接已移除，请重新选择。')
    // Switching is explicit. Never inherit a previous grant, or silently
    // promote a former main provider into the collaboration roster.
    s.provider = provider
    s.localId = provider === 'local' ? localId : null
    delete s.target
    delete s.kv
    delete s.consents
    Object.assign(s, teamConfig(s, provider))
    await save()
    return true
  },
  async selectWorkspace({ id }) {
    idle()
    const s = getSession(id)
    if (s.messages.length || s.seed)
      throw Error('已有对话的工作区已锁定，请新建任务后选择。')
    const dir = await actions.chooseWorkspace()
    if (!dir) return false
    idle()
    if (s.messages.length || s.seed) throw Error('任务已开始。')
    githubGrants.delete(s.id)
    await browsers.reset(s.id)
    delete s.github
    s.access='default'
    s.workspace = resolve(dir)
    await save()
    return true
  },
  async taskAccess({id,access,location,offline,reset=false}) {
    idle()
    const s=getSession(id)
    if (!['read','ask','default','full'].includes(access) || !['local','auto'].includes(location) ||
        typeof offline!=='boolean') throw Error('无效的权限。')
    if (access==='full') {
      if (s.queue?.length) throw Error('请先清空或处理队列。')
      const {response}=await dialog.showMessageBox(win,{
        type:'warning',title:'Ascend Studio',message:'仅下一条任务允许工作区完全访问？',
        detail:s.workspace+'\n允许直接修改工作区文本，并运行你明确指定的项目构建、测试和修改后复测。项目代码以当前用户权限运行，可能联网或改变工作区以外的内容。外部操作无法撤销。远程推理、外部工具与发布仍需确认。',
        buttons:['取消','允许下一条任务'],defaultId:0,cancelId:0,noLink:true})
      if (response!==1) return false
      idle()
    }
    if (reset || s.access!==access || s.offline!==offline) {
      githubGrants.delete(s.id)
      s.cacheGeneration=randomUUID()
      await browsers.reset(s.id)
      if (s.diskCache) await snapshots.clear(s.id)
    }
    Object.assign(s,{access,location:offline?'local':location,offline})
    await save()
    return true
  },
  async modifySession({
    id,
    title,
    pinned,
    archived,
    diskCache,
    note,
    tools,
    policy,
    budget,
    roster,
    width,
    useMemory,
    autoMemory,
    parallelEdits,
    preferences,
    reply,
  }) {
    const s = getSession(id)
    if (activeRun?.session === s) throw Error('请先等待任务结束。')
    if (reply) {
      if (
        !['precise', 'balanced', 'creative'].includes(reply.style) ||
        !['short', 'auto', 'long'].includes(reply.length)
      )
        throw Error('请选择可用的回答偏好。')
      s.reply = { style: reply.style, length: reply.length }
    }
    if (roster)
      Object.assign(
        s,
        teamConfig(
          {
            ...s,
            roster,
            width: width ?? s.width,
            useMemory: useMemory ?? s.useMemory,
            autoMemory: autoMemory ?? s.autoMemory,
            parallelEdits: parallelEdits ?? s.parallelEdits,
            preferences: preferences ?? s.preferences,
          },
          s.provider,
        ),
      )
    if (typeof title === 'string' && title.trim())
      s.title = title.trim().slice(0, 100)
    if (typeof pinned === 'boolean') s.pinned = pinned
    if (typeof diskCache==='boolean' || archived) {
      const enabled=!!diskCache && !archived
      if (enabled && !s.diskCache) {
        try {await snapshots.key()} catch {throw Error('系统安全存储不可用，无法启用加密快照。')}
      }
      if (!enabled && s.diskCache) await snapshots.clear(s.id)
      s.diskCache=enabled
    }
    if (typeof archived === 'boolean') s.archived = archived
    if (archived || (Array.isArray(tools) && !tools.includes('browser'))) await browsers.reset(s.id)
    if (typeof note === 'string') s.note = note.slice(0, 8000)
    if (Array.isArray(tools))
      s.tools = registeredServers()
        .filter((r) => r.enabled && tools.includes(r.name))
        .map((r) => r.name)
    if (['auto', 'chat', 'plan', 'build', 'research'].includes(policy))
      s.policy = policy
    if (Number.isInteger(+budget) && budget >= 1 && budget <= 48)
      s.budget = +budget
    await save()
    return true
  },
  async previewUndo(query) {
    idle()
    return previewUndo({session:getSession(query.id),runtime,directory:join(statePath,'studio')},query)
  },
  async undoChange(query) {
    idle()
    const session=getSession(query.id)
    operation='undo'
    try {
      undoJob=restoreSelection({session,runtime,directory:join(statePath,'studio'),save:persist,
        active:()=>sessionFor(query.id)===session&&!quit},query)
      return await undoJob
    } finally {
      operation=null
      broadcast({type:'studio:state',data:snapshot()})
    }
  },
  async exportSession({ id }) {
    const s = getSession(id)
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: diagnostic(s.title).replace(/[\\/:*?"<>|]/g, '-') + '.md',
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    })
    if (canceled) return false
    await writeFile(
      filePath,
      [
        '# ' + diagnostic(s.title),
        ...s.messages.map(
          (m) =>
            '## ' +
            (m.role === 'user' ? '用户' : 'Ascend') +
            '\n\n' +
            displayText(messageText(m)) +
            (m.error ? '\n\n' + diagnostic(m.error) : ''),
        ),
      ].join('\n\n'),
    )
    return true
  },
  pictureChunk({id,token,close}){
    const s=getSession(id)
    return pictureChunk(id,pictureEngine(s),token,close)
  },
  checkPicture({id,picture}){
    const s=getSession(id)
    const spec=inspectImage(takePicture(pictureEngine(s),picture))
    return {...spec,choices:photoOptions(s,data.connections,runtime)}
  },
  async fileTypeIcon({extension}) {
    // Only ask the Windows shell about an extension. Never accept a file or UNC path.
    if (process.platform !== 'win32' || typeof extension !== 'string' ||
        !/^[a-z0-9][a-z0-9_+-]{0,24}$/.test(extension)) return null
    try {
      const image = await app.getFileIcon(join(statePath, 'filetype.'+extension), {size:'normal'})
      return image.isEmpty() ? null : image.toDataURL()
    } catch { return null }
  },
  attachmentPage({id,token,page}) {
    return textAttachments.page(getSession(id),token,page)
  },
  async attachment({ id, skill }) {
    const s = getSession(id)
    const picked = await dialog.showOpenDialog(win, {
      defaultPath: s.workspace,
      properties: ['openFile', 'multiSelections'],
      filters: skill ? [{ name: 'Skill', extensions: ['md'] }] : undefined,
    })
    if (picked.canceled) return null
    if(!skill&&picked.filePaths.some(path=>/\.(?:png|jpe?g)$/i.test(path)))
      return pickPicture(pictureEngine(s),picked.filePaths,id)
    const content = []
    for (const file of picked.filePaths) {
      if (!skill) {
        content.push(await textAttachments.pick(s,file))
        continue
      }
      if (basename(file).toLowerCase() !== 'skill.md')
        throw Error('请选择 SKILL.md。')
      if ((await stat(file)).size > 100000)
        throw Error('请选择 100 KB 内的 SKILL.md。')
      const raw = await readFile(file)
      if (raw.includes(0)) throw Error('请选择文本文件。')
      content.push({name:basename(file),text:new TextDecoder('utf8', {fatal:true}).decode(raw)})
    }
    if (skill && filePrompt('',content).length > 140000) throw Error('请分批添加。')
    if (skill) return content.map(({name,text}) =>
      '使用以下技能说明 <'+name+'>\n'+text+'\n</'+name+'>').join('\n\n')
    return content
  },
  state: () => snapshot(),
  async devices() {
    const devices = await engine.devices()
    if (platform.qwen4Host && !devices.some(d=>d.backend==='cuda' && d.names.length) &&
        existsSync(platform.qwen4Host(runtime))) {
      const gpu = await platform.cudaMemory()
      if (gpu?.capability >= 12 && gpu.capability < 13)
        return [...devices,{backend:'CUDA · DFlash2',names:['DFlash2']}]
    }
    return devices
  },
  modelCatalog: async () => downloads.list(await engine.devices()),
  async openModelFolder() {
    const dir = downloads.directory()
    await mkdir(dir, {recursive:true})
    if (await shell.openPath(dir)) throw Error('无法打开下载目录。')
  },
  async chooseModelFolder() {
    if (downloads.controller) return false
    const result = await dialog.showOpenDialog(win, {properties:['openDirectory','createDirectory']})
    if (result.canceled || downloads.controller) return false
    data.downloadDirectory = result.filePaths[0]
    downloads.status = null
    await persist()
    return true
  },
  downloadModel: args => downloads.start(args),
  pauseDownload: () => downloads.pause(),
  async importVision({id}){
    const model=modelFor(id)
    if(!model)throw Error('请重新选择模型。')
    const result=await dialog.showOpenDialog(win,{
      properties:['openFile'],filters:[{name:'Qwen3.5 mmproj GGUF',extensions:['gguf']}],
    })
    if(result.canceled)return
    const profile=await readModelProfile(model.path)
    const path=result.filePaths[0]
    const selected=await registerVision(path,{vision:profile.embedding})
    return {selected,choices:projectorChoices(data.visionFiles,profile)}
  },
  async importDraft() {
    const result = await dialog.showOpenDialog(win, {
      properties:['openFile'], filters:[{name:'Qwen4 MTP GGUF',extensions:['gguf']}],
    })
    if (result.canceled) return
    return registerDraft(result.filePaths[0])
  },
  toggleDraft: ({enabled}) => updateDraft(async () => {
    if (typeof enabled !== 'boolean' || !data.qwen4Draft) return
    if (enabled && !(await draftAvailable()))
      throw Error('MTP 需要支持 NVFP4 的 CUDA 显卡和配套转换组件。')
    data.enableDraft = enabled
    await save()
    return snapshot()
  }),
  async importModel() {
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile','multiSelections'],
      filters: [platform.qwen4Host ? {name:'GGUF / Qwen4 NVFP4',extensions:['gguf','ascend','nvfp4','basalt']} : {name:'GGUF',extensions:['gguf']}],
    })
    if (result.canceled) return snapshot()
    return registerModels(result.filePaths)
  },
  async importDirectory() {
    const result = await dialog.showOpenDialog(win, {properties:['openDirectory']})
    if (result.canceled) return snapshot()
    const folder = result.filePaths[0]
    const entries = await readdir(folder,{withFileTypes:true})
    return registerModels(entries.filter(e=>e.isFile() && e.name.toLowerCase()!=='experts.ascend').map(e=>join(folder,e.name)))
  },
  async compareDevices({id,context}) {
    idle()
    const model=modelFor(id)
    if(quit||!model||engine.active||helperEngine.active)throw Error('请先卸载本地模型再测速。')
    operation='compare'
    recommendation=null
    const controller=new AbortController()
    const {signal}=controller
    const task=(async()=>{
      await draftChange
      signal.throwIfAborted()
      const profile=await readModelProfile(model.path)
      const result=await compareDevices({runtime,state:statePath,profile,context,
        devices:await engine.devices(),signal,
        report:step=>broadcast({type:'engine:compare',id,...step})})
      signal.throwIfAborted()
      if(!result.choice)return {rows:result.rows}
      const receipt=randomUUID()
      recommendation={id,identity:profile.identity,receipt,choice:result.choice}
      return {rows:result.rows,receipt,preferred:result.choice.backend+'/'+result.choice.device}
    })()
    comparison={controller,task}
    broadcast({type:'studio:state',data:snapshot()})
    try{return await task}
    catch(error){if(!signal.aborted)throw error;return {cancelled:true}}
    finally{
      comparison=null
      operation=null
      broadcast({type:'studio:state',data:snapshot()})
    }
  },
  cancelComparison(){comparison?.controller.abort()},
  async saveLimits({id, local, context, max, autoContinue, effort, placement, calibration, visionId}) {
    await draftChange
    idle()
    const row = local ? modelFor(id) : data.connections.find(c=>c.id===id)
    if (!row) throw Error('连接已移除。')
    const runner = local && (data.selectedModel===id && engine.active ? engine :
      data.helperId===id && helperEngine.active ? helperEngine : null)
    operation = 'settings'
    try {
      const profile = local ? await readModelProfile(row.path) : null
      if(effort==='provider' && (local || row.protocol!=='ollama' || !row.local))throw Error('不支持的推理强度。')
      const settings = modelLimits({context,max,autoContinue,effort},local,profile?.limit)
      if (local) {
        const choice = placement ?? row.placement ?? 'auto'
        if (typeof choice !== 'string' || choice.length>64) throw Error('所选推理设备不可用。')
        const [backend,device] = choice.split('/')
        const nextVision=visionId===undefined?row.visionId:visionId
        if(nextVision!=null&&(typeof nextVision!=='string'||nextVision.length>64))throw Error('请重新选择视觉权重。')
        if(nextVision)withProjector(data.visionFiles??[],{visionId:nextVision},profile)
        if(nextVision&&backend==='openvino')throw Error('请使用支持视觉的推理设备。')
        const changed = choice !== (row.placement ?? 'auto') || (nextVision||'')!==(row.visionId||'')
        if(calibration!=null && (!recommendation || recommendation.receipt!==calibration ||
          id!==recommendation.id || choice!=='auto'||recommendation.choice.context!==context ||
          recommendation.identity!==profile.identity))throw Error('测速结果已失效，请重新测速。')
        if (changed && choice !== 'auto') {
          const devices = await engine.devices()
          if (!devices.some(d=>d.names.length && (choice === d.backend ||
            d.adapters?.some(a=>choice === d.backend+'/'+a.name))) ||
            (profile.family==='qwen4-dflash2' && backend!=='cuda'))
            throw Error('所选推理设备不可用。')
        }
        if (runner && (changed || context !== runner.active.context)) {
          broadcast({type:'studio:state',data:snapshot()})
          const launch = launchProfile({...row,visionId:nextVision,device},backend)
          await runner.switchModel(launch,backend,context,row)
        }
        if(calibration!=null)row.calibration=recommendation.choice
        else if(calibration===null||row.calibration?.context!==context)delete row.calibration
        if(nextVision)row.visionId=nextVision
        else delete row.visionId
        row.placement=choice
        row.limits=settings
      } else {
        Object.assign(row, settings)
      }
      await save()
      return true
    } finally {
      operation=null
      broadcast({type:'studio:state',data:snapshot()})
    }
  },
  async modelProfile({ id }) {
    const model = modelFor(id)
    if (!model) throw new Error('模型已删除。')
    const profile=await readModelProfile(model.path)
    if(profile.architecture==='qwen35'&&profile.embedding&&!profile.experts&&!profile.draft)
      profile.projectors=projectorChoices(data.visionFiles??[],profile)
    return profile
  },
  async removeModel({ id }) {
    if (
      (engine.active && data.selectedModel === id) ||
      (helperEngine.active && data.helperId === id)
    )
      throw new Error('请先停止当前模型。')
    idle()
    data.models = data.models.filter((x) => x.id !== id)
    if (data.selectedModel === id)
      data.selectedModel = data.models[0]?.id ?? null
    if (data.defaultLocalId === id) data.defaultLocalId = data.selectedModel
    await save()
    return snapshot()
  },
  async startModel({
    id,
    backend = 'auto',
    context = null,
    helper = false,
    keepDefault = false,
  }) {
    if (!platform.managedInference) throw Error('请通过 API 连接本机模型服务。')
    await draftChange
    if (activeRun || operation || quit) throw new Error('请等当前操作完成。')
    let model = modelFor(id)
    if (
      !model ||
      !(backend === 'auto' || platform.backends.includes(backend)) ||
      (context != null &&
        (!Number.isSafeInteger(context) || context < 2048 || context > 131072))
    ) {
      throw new Error('检查模型、后端或上下文配置。')
    }
    const requestedId=id
    if (model.family===packFamily && backend==='auto' && (!model.placement || model.placement==='auto')) {
      const gpu=await platform.cudaMemory?.()
      idle()
      if(quit || modelFor(id)!==model) throw Error('请重新选择模型。')
      model=matchingGGUF(model,backend,gpu,data.models)
      id=model.id
    }
    context ??= model.limits?.context ?? null
    let device
    if (backend==='auto' && model.placement) [backend,device] = model.placement.split('/')
    if (backend!=='auto' && !platform.backends.includes(backend)) throw Error('所选推理设备不可用。')
    const launch = launchProfile({...model,device},backend)
    // A packed model cannot be executed by a GGUF worker. Only allow a
    // single known, unpinned main model outside the other running slot.
    const spare=model.family===packFamily && backend==='auto' && uniqueMain(data.models)
    const occupied=helper ? engine.active && data.selectedModel : helperEngine.active && data.helperId
    if(spare && spare.id!==occupied && (!spare.placement || spare.placement==='auto') && !spare.visionId)
      launch.ggufFallback={path:spare.path,label:spare.label}
    const switchTo=async(runner,priorId)=>{
      const loaded=await runner.switchModel(launch,backend,context,modelFor(priorId))
      if(loaded.selection?.fromPack)id=spare.id
      if(id!==requestedId)
        loaded.selection={...loaded.selection,fallback:true,fromPack:true}
    }
    operation = 'switch'
    broadcast({ type: 'studio:state', data: snapshot() })
    try {
      if (helper) {
        if (engine.active && data.selectedModel === id)
          throw Error('请选择另一份模型作为协作模型。')
        await switchTo(helperEngine,data.helperId)
        data.helperId = id
        await save()
        return snapshot()
      }
      if (helperEngine.active && data.helperId === id)
        throw Error('请先停止该模型的协作实例。')
      await switchTo(engine,data.selectedModel)
      if (!keepDefault) {
        data.preferred = 'local'
        data.defaultLocalId = id
      } else data.defaultLocalId ??= data.selectedModel ?? id
      data.selectedModel = id
      data.backend = backend
      data.context = engine.active.context
      await save()
      return snapshot()
    } finally {
      operation = null
      broadcast({ type: 'studio:state', data: snapshot() })
    }
  },
  async stopModel({ helper = false }) {
    if (activeRun || operation) throw new Error('请先停止当前任务。')
    if (helper) {
      await helperEngine.close()
      delete data.helperId
      await save()
    } else {
      await engine.close()
      broadcast({ type:'studio:state', data:snapshot() })
    }
    return snapshot()
  },
  async chooseWorkspace() {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openDirectory'],
    })
    return r.canceled ? null : r.filePaths[0]
  },
  async sessionCreate(raw) {
    let workspace = raw.workspace
    if (
      raw.inherit &&
      workspace &&
      !(await stat(workspace).catch(() => null))?.isDirectory()
    )
      workspace = null
    if (!workspace) {
      workspace = join(statePath, 'projects', 'scratch')
      await mkdir(workspace, { recursive: true })
    }
    if (!(await stat(workspace)).isDirectory())
      throw Error('工作区目录不可用。')
    const source = raw.fork ? getSession(raw.fork) : null
    const row = newSession(workspace, raw)
    if (source && row.provider === source.provider) {
      row.localId = source.localId
      row.reply = { ...source.reply }
    }
    if (source && raw.include) {
      const upto = source.messages.findIndex((m) => m.id === raw.until)
      const history = source.messages
        .slice(0, upto < 0 ? undefined : upto + 1)
        .filter(
          (m, i, list) =>
            !m.localOnly &&
            !m.privateContext &&
            !list[i + 1]?.privateContext &&
            (m.text || m.files?.length) &&
            (!m.state || m.state === 'completed'),
        )
      row.origin = source.title
      row.seed = history
        .map((m) => m.role + ' — ' + messageText(m))
        .join('\n\n')
        .slice(-24000)
      row.title = '分支 · ' + source.title
    }
    await save()
    return row.id
  },
  async linkGithub({repo,token}) {
    if (operation || activeRun) throw Error('请先结束当前任务。')
    operation='github'
    try {
      const account=await verifyGithub(repo,token,safeStorage,{request:githubRequest})
      data.githubAccount=account
      githubGrants.clear()
      await save()
      return true
    } finally { operation=null; broadcast({type:'studio:state',data:snapshot()}) }
  },
  async unlinkGithub() {
    if (operation==='github') throw Error('请等待验证结束。')
    delete data.githubAccount
    githubGrants.clear()
    if (activeRun?.message.flow?.kind==='github') {
      activeRun.cancelled=true
      for (const pending of approvals.values()) pending.finish(false)
      await activeRun.client?.cancel()
    }
    await save()
    return true
  },
  async run({ id, text, english=false, files, picture }, queuedId) {
    const session = sessionFor(id)
    if (
      !session ||
      typeof text !== 'string' ||
      (!text.trim() && !files?.length) ||
      text.length > 200000
    )
      throw new Error('输入有效的任务。')
    const question = filePrompt(text, files)
    const worker=picture!==undefined&&pictureEngine(session)
    const image=picture===undefined?undefined:takePicture(worker,picture,queuedId)
    const externalPhoto=image&&picture.reader
    if(image&&worker.requiresExternal&&!externalPhoto)throw Error('请选择图片分析模型。')
    if(externalPhoto&&files?.length)throw Error('请分开发送图片和文本附件。')
    const targetPhoto=externalPhoto&&resolvePhoto(session,data.connections,runtime,externalPhoto,text)
    const photoReader=image&&!externalPhoto&&worker.photoReader
    if(photoReader&&question.length>7000)throw Error('请简短描述图片问题，分开发送较长的文本附件。')
    const visual=!!image || (session.provider==='local' && currentPageImage(text))
    if (!queuedId && session.queue?.length) session.queuePaused=true
    const remember = !visual && memoryCommand(text)
    const target=!visual && !remember && session.policy!=='chat' &&
      (projectCheck(text)?{kind:'script'}:githubIntent(text,session.github))
    const needModel=!remember && !target && !photoReader && !externalPhoto
    if (needModel && session.provider==='disconnected') throw Error('请先选择模型。')
    if (
      needModel &&
      session.provider === 'local' &&
      !localSlots(session).local
    ) {
      // Sending a message must not reload an idle model or replace an active one.
      throw Error('请在输入框下方选择并加载模型。')
    }
    if (
      activeRun ||
      operation ||
      (needModel &&
        (session.provider === 'local'
          ? !localSlots(session).local
          : !connectionFor(session.provider)))
    )
      throw new Error('请启动模型并等待当前操作结束。')
    if (needModel && session.provider === 'local')
      session.localId ??= data.selectedModel
    const message = {
      id: randomUUID(),
      role: 'assistant',
      policy: session.policy,
      providerId: session.provider,
      model:
        connectionFor(session.provider)?.model ??
        localSlots(session).local?.model,
      text: '',
      tools: [],
      state: 'running',
      created: Date.now(),
    }
    if (
      !session.messages.length &&
      (session.title === '新任务' || session.title.startsWith('新会话'))
    )
      session.title = remember
        ? '项目约定'
        : diagnostic(text.trim().split('\n', 1)[0] || files?.[0]?.name).slice(0, 56)
    if (queuedId) {
      if (quit || session.queuePaused || session.queue?.[0]?.id!==queuedId ||
          session.queue[0].text!==text) throw Error('队列已变更。')
      session.queue.shift()
    }
    session.messages.push(
      {
        id: randomUUID(),
        role: 'user',
        text: text.trim(),
        ...(files?.length && {files}),
        created: Date.now(),
      },
      message,
    )
    if (remember) {
      try {
        const record = upsertMemory(data.memories, {
          workspace: session.workspace,
          text: remember,
          source: '对话',
        })
        session.messages.at(-2).localOnly = true
        Object.assign(message, {
          localOnly: true,
          text:
            '已记入当前项目。' +
            (record.shared ? '可用于已授权的远程推理。' : '仅限本地模型召回。'),
          state: 'completed',
          model: '项目记忆',
        })
        await save()
        scheduleNext(session)
        return true
      } catch (e) {
        if (queuedId) session.queue.unshift({id:queuedId,text,files})
        session.messages.splice(-2)
        throw e
      }
    }
    if (target) {
      session.messages.at(-2).localOnly=true
      const script=target.kind==='script'
      const program=script?checkCommand(text).tool:'GitHub'
      Object.assign(message,{localOnly:true,model:program,providerId:script?'project-check':'github'})
      if (!script && session.messages.length===2)
        session.title=['GitHub',target.repo,target.num?'#'+target.num:target.ref].filter(Boolean).join(' · ')
    }
    if(visual){
      session.messages.at(-2).localOnly=true
      Object.assign(message,{localOnly:true,privateContext:true})
    }
    if(photoReader)Object.assign(message,{model:photoReader,providerId:'local'})
    if(targetPhoto)Object.assign(message,{model:targetPhoto.label,providerId:targetPhoto.row.id})
    const run = {session,message,image,visual,photoReader,externalPhoto,access:queuedId && session.access==='full'?'default':session.access}
    if (session.access==='full') session.access='default'
    run.finished=Promise.withResolvers()
    activeRun = run
    try {
      await save()
      const client = await openRun(session, question, target, english===true)
      run.client = client
      if (client.canSwitch?.()) broadcast({type:'studio:state',data:snapshot()})
      await persist()
      if (run.cancelled) {
        message.state = 'interrupted'
        return
      }
      const input = [
        session.note && 'Session instructions:\n' + session.note,
        question,
      ]
        .filter(Boolean)
        .join('\n\n')
      const output = await client.run(input)
      if (run.cancelled) output.status = 'interrupted'
      message.state =
        output.status === 'completed'
          ? 'completed'
          : output.status === 'partial' ? 'partial'
          : output.status === 'interrupted'
            ? 'interrupted'
            : 'failed'
      if (output.learning?.length) {
        message.learning = output.learning
        message.privateContext = true
      }
      if (output.error || message.state === 'failed')
        message.error = message.requestError || output.error || '任务失败'
      return true
    } catch (error) {
      message.state = run.cancelled ? 'interrupted' : 'failed'
      message.error = run.cancelled
        ? undefined
        : message.requestError || error.message
    } finally {
      try {
        if (message.state === 'failed' && message.resumeText && message.text?.trim() && !message.requestError) {
          message.state='paused'
          if (message.flow) message.flow.phase='paused'
          delete message.error
        }
        for (const pending of approvals.values())
          if (pending.request.sessionId === session.id) pending.finish(false)
        interruptTools(message)
        message.duration = Date.now() - message.created
        await Promise.allSettled([run.client?.close()])
        if (message.state!=='completed' || run.blockQueue || quit) session.queuePaused=true
        activeRun = null
        // The API and composer must agree about whether Enter sends or queues,
        // even while the completed turn is waiting for a slow disk write.
        const saved = persist()
        broadcast({ type: 'studio:state', data: snapshot() })
        await saved
        scheduleNext(session)
      } finally { run.finished.resolve() }
    }
  },
  useLocal({id}) {
    if (activeRun?.session.id!==id || !activeRun?.client?.canSwitch?.()) return false
    activeRun.client.useLocal()
    for (const pending of approvals.values())
      if (pending.request.sessionId===id && pending.request.transfer) pending.finish({choice:'local'})
    broadcast({type:'studio:state',data:snapshot()})
    return true
  },
  async cancel() {
    if (activeRun) {
      activeRun.cancelled = true
      for (const pending of approvals.values())
        if (pending.request.sessionId === activeRun.session.id)
          pending.finish(false)
      await activeRun.client?.cancel()
    }
  },
  approve({ id, allow, content, choice }) {
    const pending=approvals.get(id)
    if (!pending) return
    if (choice && !pending.request.choices?.some(item=>item.id===choice)) throw Error('无效的审批选项。')
    pending.finish(allow === true && (choice ? {choice} : content ? { content } : true))
  },
  async mcpSave(row) {
    if (activeRun) throw new Error('请先结束当前任务。')
    const next = await validateMcp(row)
    if (row.addOnly && data.servers.some((s) => s.name === next.name))
      throw Error('该名称已存在，请修改名称。')
    data.servers = data.servers.filter((item) => item.name !== next.name)
    data.servers.push(next)
    await save()
    return snapshot()
  },
  async mcpToggle({ name, enabled }) {
    if (activeRun) throw new Error('请先结束当前任务。')
    const row = data.servers.find((item) => item.name === name)
    if (row) row.enabled = Boolean(enabled)
    await save()
    return snapshot()
  },
  async mcpRemove({ name }) {
    if (activeRun) throw new Error('请先结束当前任务。')
    data.servers = data.servers.filter((item) => item.name !== name)
    await save()
    return snapshot()
  },
  async mcpInspect({ id, builtinOnly=false }) {
    if (activeRun || operation) throw new Error('请等当前任务完成。')
    operation = 'mcp'
    const cwd =
      sessionFor(id)?.workspace ?? join(statePath, 'projects', 'scratch')
    try {
      if (!sessionFor(id)) await mkdir(cwd,{recursive:true})
      let rows=registeredServers().filter(r=>r.enabled && (!builtinOnly || builtInMcp(r)) &&
        (sessionFor(id)?.access!=='read' || r.name==='studio_local'))
      const extra=rows.filter(r=>!builtInMcp(r))
      if (extra.length) {
        const {response}=await dialog.showMessageBox(win,{type:'question',title:'Ascend Studio',
          message:'启动以下第三方 MCP 并读取工具列表？',detail:extra.map(contactSummary).join('\n'),
          buttons:['仅检查内置工具','同时检查第三方服务'],defaultId:0,cancelId:0,noLink:true})
        if (response!==1) rows=rows.filter(builtInMcp)
      }
      return {data:await Promise.all(rows.map(async row=>
        manualTools.remember(id,row,cwd,await inspectMcp(runtime,row,cwd))))}
    } finally {
      operation = null
    }
  },
  async mcpContent({ id, name, method, parameters }) {
    const entry = registeredServers().find(
      (row) => row.name === name && row.enabled,
    )
    if (!entry || !['readResource', 'getPrompt'].includes(method))
      throw new Error('请选择可用的 MCP 资源或提示。')
    return withMcp(
      runtime,
      entry,
      sessionFor(id)?.workspace ?? statePath,
      (client, options) => client[method](parameters, options),
    )
  },
  async mcpLogin({ name, id }) {
    const server = data.servers.find(
      (row) =>
        row.name === name && row.enabled && row.transport === 'streamable-http',
    )
    if (!server || activeRun || operation)
      throw new Error('请先启用该远程服务，并等待当前任务完成。')
    operation = 'oauth'
    let client, timer, loginId
    const notifications = []
    let receive
    const matching = (event) =>
      event.name === name &&
      (!loginId || !event.loginId || event.loginId === loginId)
    try {
      client = await openCodex({
        runtime,
        directory: join(statePath, 'codex'),
        endpoint: 'http://127.0.0.1:1/v1',
        context: 24576,
        servers: [server],
        workspace: sessionFor(id)?.workspace ?? statePath,
        ask: () => false,
        notify: (event) => {
          if (event.method !== 'mcpServer/oauthLogin/completed') return
          notifications.push(event.data)
          if (matching(event.data)) receive?.(event.data)
        },
      })
      oauthClient = client
      const login = await client.oauth(name)
      loginId = login.loginId
      const url = new URL(login.authorizationUrl)
      if (
        url.username ||
        url.password ||
        (url.protocol !== 'https:' &&
          !(
            url.protocol === 'http:' &&
            ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
          ))
      )
        throw new Error('服务器返回了不受支持的浏览器授权地址。')
      await shell.openExternal(url.href)
      const done =
        notifications.find(matching) ??
        (await new Promise((resolve, reject) => {
          receive = resolve
          timer = setTimeout(
            () => reject(new Error('浏览器授权超时。')),
            115_000,
          )
        }))
      if (!done.success) throw new Error(done.error ?? 'OAuth 连接未成功。')
      return { success: true }
    } finally {
      clearTimeout(timer)
      await client?.close()
      oauthClient = null
      operation = null
    }
  },
  async visit({ href,id }) {
    if (sessionFor(id)?.offline) throw Error('当前对话已关闭外部访问。')
    const url = new URL(href)
    if (
      url.username ||
      url.password ||
      !['http:', 'https:'].includes(url.protocol)
    )
      throw Error('不支持该地址。')
    if (url.hostname==='github.com') return openChrome(url.href)
    await shell.openExternal(url.href)
  },
  revealData() {
    return shell.openPath(statePath)
  },
  copyText({ text }) {
    if (typeof text === 'string' && text.length <= 200000)
      clipboard.writeText(text)
  },
}

async function startDesktop() {
  await mkdir(statePath, { recursive: true })
  try {
    data = JSON.parse(await readFile(settingsFile, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    data = structuredClone(initial)
  }
  data = { ...structuredClone(initial), ...data, version: 7 }
  if (platform.windowsIntegrations) {
    for (const [id,file] of Object.entries(data.clientFiles ?? {})) {
      try { setClientFile(id,file) } catch { delete data.clientFiles[id] }
    }
  }
  // Never grant an existing third-party server the new built-in's identity.
  const collision = data.servers.find((r) => r.name === 'studio_local')
  if (collision) {
    collision.name = 'custom_' + randomUUID().slice(0, 12)
    collision.enabled = false
    for (const s of data.sessions)
      if (s.tools) s.tools = s.tools.filter((n) => n !== 'studio_local')
  }
  data.servers = data.servers.map((row) =>
    row.transport === 'stdio' &&
    row.env?.npm_config_cache &&
    /[\\/]node[\\/](?:lib[\\/])?node_modules[\\/]npm[\\/]bin[\\/]npx-cli\.js$/i.test(
      row.args?.[0],
    )
      ? npxServer(row, row.args.slice(1))
      : row,
  )
  for (const s of data.sessions) {
    s.workspace = resolve(s.workspace ?? join(statePath, 'projects', 'scratch'))
    if (s.queue?.length) s.queuePaused=true
    s.runtime = 'studio'
    delete s.nativeId
    s.provider ??= 'local'
    s.reply ??= { style: 'balanced', length: 'auto' }
    Object.assign(s, teamConfig(s, s.provider))
    s.tools ??= registeredServers()
      .filter((x) => x.enabled)
      .map((x) => x.name)
    s.policy ??= 'plan'
    if (!['read','ask','default'].includes(s.access)) s.access='default'
    s.location = s.offline || s.location==='local' ? 'local' : 'auto'
    s.budget ??= 12
  }
  for (const s of data.sessions)
    for (const m of s.messages)
      if (m.state === 'running') {
        interruptTools(m,null)
        m.state = 'interrupted'
        if (m.flow) {
          m.flow.phase = 'interrupted'
          for (const t of m.flow.tasks)
            if (['waiting', 'running'].includes(t.status))
              t.status = 'interrupted'
        }
      }
  await reconcileModels(data)
  snapshots=new GraphCache(statePath,snapshotKey(statePath,safeStorage))
  engine = new AscendCore(runtime, statePath, broadcast,snapshots)
  helperEngine = new AscendCore(runtime, join(statePath, 'helper'), (e) => {
    if (e.type === 'engine:stopped')
      broadcast({ type: 'studio:state', data: snapshot() })
  },snapshots)
  ipcMain.handle('studio:invoke', (event, method, payload) => {
    if (
      event.sender !== win?.webContents ||
      event.senderFrame !== event.sender.mainFrame ||
      !Object.hasOwn(actions, method)
    )
      throw new Error('操作不可用。')
    if (!platform.mtpConverter && ['importDraft','toggleDraft'].includes(method))
      throw Error('MTP 需要支持 NVFP4 的 CUDA 显卡和配套转换组件。')
    if (!platform.windowsIntegrations && ['chooseAgent', 'registerAgent', 'mcpLogin', 'chooseClient'].includes(method))
      throw Error('此功能仅适用于 Windows。')
    if (['mcpTest','mcpInspect','mcpContent','mcpLogin'].includes(method)) {
      const s=payload?.id==null?null:getSession(payload.id)
      if (!canUseMcp(s,method,payload))
        throw Error('本对话的权限不允许启动该 MCP 服务。')
    }
    return actions[method](payload ?? {})
  })
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    show: false,
    backgroundColor: '#fafbff',
    ...platform.windowOptions(titleOverlay(false)),
    title: 'Ascend Studio',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  win.once('ready-to-show', () => win.show())
  setupPreview(win)
  win.on('closed', () => {
    if (!quit) app.quit()
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('render-process-gone',closeDesktop)
  win.webContents.on('did-start-loading',closeDesktop)
  win.on('closed',closeDesktop)
  await win.loadFile(join(here, '../ui/index.html'))
  app.on('window-all-closed', () => app.quit())
  let cleaned = false
  app.on('before-quit', (event) => {
    if (cleaned) return
    event.preventDefault()
    if (quit) return
    quit = true
    apiProbe?.controller.abort()
    closeDesktop()
    encoder.close()
    comparison?.controller.abort()
    for (const pending of approvals.values()) pending.finish(false)
    const run = activeRun
    if(run)run.cancelled=true
    Promise.allSettled([
      undoJob,
      run?.finished.promise,
      downloads.pause(),
      manualTools.close(),
      browsers.close(),
      draftChange,
      comparison?.task,
      run?.client?.close(),
      helperEngine.close(),
      oauthClient?.close(),
      engine.close(),
      persistQueue,
    ]).finally(() => { cleaned = true; app.quit() })
  })
}

mkdirSync(join(statePath, 'desktop'), { recursive: true, mode: 0o700 })
app.setPath('userData', join(statePath, 'desktop'))
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app
    .whenReady()
    .then(startDesktop)
    .catch((error) => {
      console.error(error)
      dialog.showErrorBox('Ascend Studio 启动失败', error.message)
      app.exit(1)
    })
}
