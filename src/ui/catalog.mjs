import {english, tr} from './locale.mjs'

const capacity = n => (n / 2**30).toFixed(1) + ' GiB'
const size = n => (n / 1e9).toFixed(2) + ' GB'
const fit = {
  vision:'仅用于图片输入，不能作为主模型运行。',
  missingPack:'加载需要配套的 DFlash2 运行时。',
  device:'此版本需要支持的 Blackwell 显卡。',
  partial:'部分层在 GPU 运行，其余使用内存。', recommended:'推荐', runtime:'未检测到本地推理后端，下载后需另行安装。',
  busy:'当前内存或显存较紧张，建议先释放资源。', memory:'内存或显存可能不足。',
  unknown:'显存或后端兼容性待确认。',
}
const status = {
  starting:'准备中', checking:'正在校验', receiving:'下载中', paused:'已暂停',
  checksum:'校验失败，已丢弃损坏的分片，请重试。', network:'连接中断，可继续下载。',
  conflict:'文件冲突，已保留原文件，请更改目录。', disk:'磁盘空间不足，请更改目录。',
  source:'下载源不支持该请求，请切换来源。', failed:'请检查下载目录和网络后重试。',
  done:'已完成校验并导入本地模型。',
}

export function setupCatalog({$, root, el, button, toast, invoke}) {
  const toggle = $('catalog-toggle'), panel = $('catalog'), all = $('catalog-all')
  const source = $('catalog-source'), folder = $('catalog-folder'), rows = $('catalog-rows')
  const main = $('catalog-main'), draft = $('catalog-draft'), vision=$('catalog-vision')
  let data, task, ticket = 0, generation = 0, kind='main'
  const kindOf=m=>m?.draft?'draft':m?.vision?'vision':'main'
  const note=$('catalog-note'), draftNote=$('catalog-draft-note')
  const originalNote=note.textContent, originalDraftNote=draftNote.textContent
  const supportsPack=hw=>hw?.cuda && hw.gpu?.capability>=12 && hw.gpu.capability<13
  const saved = localStorage.getItem('model-source')
  const china = Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Shanghai'
  source.value = ['mirror','huggingface'].includes(saved) ? saved
    : (china || !english) ? 'mirror' : 'huggingface'
  function selectKind(value) {
    if (root.macOS) return
    kind=value
    main.setAttribute('aria-pressed',String(kind==='main'))
    draft.setAttribute('aria-pressed',String(kind==='draft'))
    vision.setAttribute('aria-pressed',String(kind==='vision'))
    $('catalog-variants').hidden = $('catalog-note').hidden = kind!=='main'
    $('catalog-cache').hidden = kind!=='main' || !supportsPack(data?.hw)
    $('catalog-draft-note').hidden = kind!=='draft'
    $('catalog-vision-note').hidden = kind!=='vision'
    render()
  }
  main.onclick = () => selectKind('main')
  draft.onclick = () => selectKind('draft')
  vision.onclick = () => selectKind('vision')
  if (root.macOS) {
    $('catalog-kinds').hidden = true
    $('catalog-open').hidden = false
    $('catalog-open').onclick = () => invoke('openModelFolder', {}, $('catalog-open'))
    $('catalog-note').textContent = tr('在 Apple 芯片上使用 Metal 加载 GGUF。下载前请确认统一内存余量。')
    $('catalog-cache').hidden = true
  }
  source.onchange = () => localStorage.setItem('model-source',source.value)
  toggle.onclick = () => {
    panel.hidden = !panel.hidden
    toggle.setAttribute('aria-expanded',String(!panel.hidden))
    if (!panel.hidden) refresh()
  }
  all.onchange = render
  $('catalog-refresh').onclick = refresh
  folder.onclick = async () => {
    if (await invoke('chooseModelFolder', {}, folder)) refresh()
  }

  async function refresh() {
    const seq = ++ticket, before = generation
    try {
      const result = await root.invoke('modelCatalog')
      if (ticket !== seq) return
      data = result
      if (generation === before) task = result.transfer
      if (task?.active) {
        source.value = task.source
        if (seq === 1) selectKind(kindOf(data.models.find(m=>m.id===task.id)))
      }
      const {hw} = result
      const original=hw.cuda && !supportsPack(hw)
      $('catalog-cache').hidden = !supportsPack(hw) || kind!=='main'
      if (!root.macOS) {
        note.textContent=tr(originalNote)
        draftNote.textContent=tr(originalDraftNote)
      }
      if(original) {
        $('catalog-note').textContent=tr('本机使用原始 GGUF，跳过 NVFP4 转换。优先选择 Q4_K_M。')
        $('catalog-draft-note').textContent=tr('本机直接使用 GGUF 主模型，已跳过草稿头。')
      }
      if (!hw.cuda && !root.macOS) $('catalog-note').textContent = tr('GGUF 使用 Vulkan 加载，自动检测可用设备。')
      if (hw.vulkan && !root.macOS && !hw.shared && data.models.some(m=>m.id===data.suggested && m.graph))
        note.textContent=tr('根据当前空闲显存推荐模型，Vulkan 会自动分配模型层。')
      const memory = (title,free,total) => tr(title) + ' ' + capacity(free) + ' / ' + capacity(total)
      $('catalog-hardware').textContent = [
        root.macOS ? tr('统一内存') + ' ' + capacity(hw.ram) : memory('可用内存',hw.available,hw.ram),
        !hw.shared && hw.gpu && memory('可用显存',hw.gpu.free,hw.gpu.total),
        tr('可用磁盘') + ' ' + capacity(hw.disk),
      ].filter(Boolean).join(' · ')
      folder.textContent = tr('更改目录') + ' · ' + result.folder
      render()
    } catch {
      if (seq !== ticket) return
      $('catalog-hardware').textContent = tr('找不到可用的下载目录。')
      rows.replaceChildren()
      folder.disabled = false
    }
  }

  function updateProgress() {
    if (!task?.active) return
    const bar = rows.querySelector('progress')
    if (!bar || !task.total || bar.closest('[data-model]')?.dataset.model !== task.id) return
    bar.max = task.total
    bar.value = task.bytes
    const text = [tr(status[task.phase]), task.part + '/' + bar.dataset.count,
      size(task.bytes) + ' / ' + size(task.total), (task.bytes / task.total * 100).toFixed(1) + '%'].join(' · ')
    bar.setAttribute('aria-label',text)
    bar.nextElementSibling.textContent = text
  }

  function render() {
    if (!data) return
    source.disabled = folder.disabled = Boolean(task?.active)
    const primary=data.models.find(m=>m.id===data.suggested)
    const transfer = task?.active && data.models.find(m=>m.id===task.id)
    main.classList.toggle('downloading',Boolean(transfer && kindOf(transfer)==='main'))
    vision.classList.toggle('downloading',Boolean(transfer?.vision))
    draft.classList.toggle('downloading',Boolean(transfer?.draft))
    rows.replaceChildren()
    for (const m of [...data.models].sort((a,b)=>Number(b===primary)-Number(a===primary))) {
      if (kindOf(m)!==kind) continue
      const current = task?.id === m.id && task
      if (!m.packed && !m.draft && m !== primary && m !== data.models[0] && !m.name.includes('Qwen3.5') && !all.checked && !current && !m.saved) continue
      const row = el('div','catalog-line catalog-model')
      const body = el('div')
      body.append(el('strong','',m.name+' · '+m.quant),
        el('small','',`${m.packed?'INT8 KV':'GGUF'} · ${size(m.size)} · ${m.count === 1 ? tr('单文件') : m.count + ' ' + tr('分片')} · ${m.packed?'jesdga':'Unsloth'} · Apache-2.0`))
      const reason = m.conflict ? status.conflict : !m.enough ? status.disk :
        !m.room ? '缓存空间可能不足，请先释放磁盘空间。' :
        m.draft && m.fit==='recommended' ? '可选草稿模型，仅适配 Qwen4 GGUF，需 CUDA 转换组件。' : fit[m.fit]
      const ok = m === primary && reason === fit.recommended
      const summary = !ok && reason === fit.recommended ? tr('可用') : tr(reason)
      if (!m.registered&&reason!==fit.vision) {
        const memory = !m.draft && m.fit === 'memory' && reason !== fit.memory
        body.append(el('small',ok?'recommended':'', (ok && m.packed ? tr('高速模式 · ') : '') + (memory ? tr(fit.memory) + ' ' : '') + summary))
      }
      if (current?.active) {
        const bar = el('progress')
        bar.dataset.count = m.count
        body.append(bar,el('small','',tr('准备中')))
      } else if (!m.registered) {
        if (m.saved) body.append(el('small','',tr('已保存') + ' ' + size(m.saved)))
        if (current && current.phase!=='done' && reason!==status[current.phase])
          body.append(el('small','',tr(status[current.phase])))
      }
      const label = current?.active ? '暂停下载' : m.registered ? '已导入'
        : m.complete ? '校验并导入' : m.saved ? '继续下载' : '下载到本地'
      const action = button(tr(label), async () => {
        if (current?.active) await invoke('pauseDownload',{},action)
        else await invoke('downloadModel',{id:m.id,source:source.value},action)
      }, ok && !m.registered && !current?.active ? 'primary' : 'secondary')
      action.disabled = !current?.active && Boolean(m.conflict || !m.enough || m.registered || task?.active)
      row.dataset.model = m.id
      row.append(body,action)
      rows.append(row)
    }
    updateProgress()
  }

  root.onEvent(event => {
    if (event.type === 'studio:state' && !panel.hidden && data && !task?.active) {
      if (data.models.some(m => m.draft && m.registered && !event.data.draftName) ||
          data.models.some(m => !m.draft && !m.vision && m.registered &&
          !event.data.models.some(row => row.id === m.registeredId))) refresh()
    }
    if (event.type !== 'model:download') return
    generation++
    const wasActive = task?.active
    task = event.data
    if (task.active) {
      if (!wasActive) render()
      else updateProgress()
      return
    }
    toast(tr(status[task.phase]), !['paused','done'].includes(task.phase))
    if (!panel.hidden) refresh()
  })
}
