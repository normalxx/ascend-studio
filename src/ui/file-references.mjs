import { diagnostic, displayText } from '../core/privacy.mjs'
import { filePrompt } from '../core/file-references.mjs'
import { english, tr } from './locale.mjs'

export function fileReferences({input, el, ico, button, invoke, toast, onChange}) {
  const strip = el('div', 'file-refs')
  strip.id = 'draft-files'
  strip.hidden = true
  input.before(strip)
  let owner, files = []
  const key = id => 'draft-files:' + id
  const iconCache = new Map()

  function loadIcon(holder, extension) {
    if (!/^[a-z0-9][a-z0-9_+-]{0,24}$/.test(extension)) return
    if (!iconCache.has(extension)) {
      if (iconCache.size >= 128) iconCache.delete(iconCache.keys().next().value)
      iconCache.set(extension, window.studio.invoke('fileTypeIcon', {extension}).catch(() => null))
    }
    iconCache.get(extension).then(url => {
      if (!url?.startsWith('data:image/png;base64,') || !holder.isConnected) return
      const img = el('img')
      img.alt = ''
      img.draggable = false
      img.src = url
      holder.replaceChildren(img)
    })
  }

  function preview(file, editable) {
    const dialog = el('dialog', 'file-preview')
    const title = el('h2', '', diagnostic(file.name))
    title.id = 'file-preview-title'
    dialog.setAttribute('aria-labelledby', title.id)
    const head = el('div', 'section-head')
    head.append(title, ico('X', tr('关闭'), () => dialog.close()))
    const pre = el('pre', '', displayText(file.text))
    dialog.append(head)
    if (file.pages) {
      const description = english ? 'Only the chosen section is sent.' : '仅发送选中的片段。'
      const size = (file.size / 1048576).toLocaleString(undefined, {maximumFractionDigits:2})
      dialog.append(el('p', '', size + ' MB · ' + description))
      if (editable) {
        const session = owner
        const controls = el('div', 'file-pages')
        const field = el('input')
        field.type = 'number'
        field.min = 1
        field.max = file.pages
        field.ariaLabel = english ? 'Section number' : '片段编号'
        let shown = file, loading = false
        const prev = ico('ChevronRight', english ? 'Previous' : '上一段', () => load(shown.page - 1))
        const next = ico('ChevronRight', english ? 'Next' : '下一段', () => load(shown.page + 1))
        const apply = button(english ? 'Use this section' : '引用此段', () => {
          const index = files.indexOf(file)
          if (owner !== session || index < 0 || loading) return
          if (save(files.with(index, shown))) dialog.close()
        }, 'primary')
        function update() {
          field.value = shown.page
          field.disabled = loading
          prev.disabled = loading || shown.page === 1
          next.disabled = loading || shown.page === file.pages
          apply.disabled = loading || shown.page === file.page
        }
        async function load(page) {
          if (loading || !Number.isInteger(page) || page < 1 || page > file.pages || page === shown.page) {
            update()
            return
          }
          loading = true
          update()
          const part = await invoke('attachmentPage', {id:session.id,token:file.token,page})
          if (!dialog.open || owner !== session) return
          if (part) {
            shown = part
            pre.textContent = displayText(part.text)
            pre.scrollTop = 0
          }
          loading = false
          update()
        }
        field.onchange = () => load(field.valueAsNumber)
        field.onkeydown = e => {
          if (e.key === 'Enter') { e.preventDefault(); load(field.valueAsNumber) }
        }
        controls.append(prev, field, el('span', '', '/ ' + file.pages), next, apply)
        dialog.append(controls)
        update()
      } else dialog.append(el('p', '', file.page + ' / ' + file.pages))
    }
    dialog.append(pre)
    dialog.onclose = () => dialog.remove()
    document.body.append(dialog)
    dialog.showModal()
  }

  function icons(items, remove) {
    return items.map((file, i) => {
      const tile = el('div', 'file-ref')
      const name = diagnostic(file.name)
      const base = name.split(/[\\/]/).pop()
      const dot = base.lastIndexOf('.')
      const suffix = dot > 0 ? base.slice(dot) : ''
      const extension = suffix.slice(1).toLowerCase()
      const code = /^(?:[cm]?[jt]sx?|json|py|html?|css|rs|go|cpp|cs|java|sh)$/.test(extension)
      const open = ico(code ? 'FileCode2' : 'FileText', name, () => preview(file, !!remove))
      open.classList.add('file-open')
      open.ariaLabel = (english ? 'Preview ' : '预览文件 ') + name
      const symbol = el('span', 'file-symbol')
      symbol.append(open.firstChild)
      loadIcon(symbol, extension)
      const label = el('span', 'file-name')
      label.append(el('span','file-stem',suffix ? base.slice(0,dot) : base))
      if (suffix) label.append(el('span', 'file-suffix', suffix))
      open.append(symbol, label)
      if (file.pages || file.excerpt) {
        const range = file.pages ? (english ? 'Section ' : '片段 ') + file.page + '/' + file.pages :
          file.excerpt==='selection' ? (english ? 'Selection' : '选中片段') : file.excerpt
        open.append(el('span', 'file-range', range))
        open.title += ' · ' + range
        open.ariaLabel += ' · ' + range
      }
      tile.append(open)
      if (remove) {
        const close = ico('X', (english ? 'Remove ' : '移除文件 ') + name, () => remove(i))
        close.classList.add('file-remove')
        tile.append(close)
      }
      return tile
    })
  }

  function render() {
    strip.hidden = !files.length
    strip.replaceChildren(...icons(files, i => {
      if (save(files.filter((_, index) => index !== i))) input.focus()
    }))
    onChange()
  }

  function save(next) {
    try {
      filePrompt('', next)
      if (next.length) localStorage.setItem(key(owner.id), JSON.stringify({workspace:owner.workspace, files:next}))
      else localStorage.removeItem(key(owner.id))
    } catch {
      toast(english ? 'File draft is too large. Add fewer files.' : '附件草稿过大，请分批添加。', true)
      return false
    }
    files = next
    render()
    return true
  }

  function sync(session) {
    if (owner?.id === session?.id && owner?.workspace === session?.workspace) return
    owner = session && {id:session.id, workspace:session.workspace}
    files = []
    if (owner) {
      try {
        const saved = JSON.parse(localStorage.getItem(key(owner.id)))
        if (saved?.workspace === owner.workspace && Array.isArray(saved.files)) {
          filePrompt('', saved.files)
          files = saved.files
        } else localStorage.removeItem(key(owner.id))
      } catch {
        localStorage.removeItem(key(owner.id))
      }
    }
    render()
  }

  return {
    sync,
    get files() { return files },
    add(items) {
      if (!owner || !save([...files, ...items])) return false
      strip.scrollLeft = strip.scrollWidth
      input.focus()
      return true
    },
    clear() { save([]) },
    restore(session, items) {
      if (!items.length || localStorage.getItem(key(session.id))) return
      if (session.id === owner?.id) {
        if (session.workspace === owner.workspace) save(items)
      } else {
        localStorage.setItem(key(session.id), JSON.stringify({workspace:session.workspace, files:items}))
      }
    },
    row(items) {
      const row = el('div', 'file-refs')
      row.append(...icons(items))
      return row
    },
  }
}
