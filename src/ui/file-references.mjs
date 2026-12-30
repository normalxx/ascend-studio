import { diagnostic, displayText } from '../core/privacy.mjs'
import { filePrompt } from '../core/file-references.mjs'
import { english, tr } from './locale.mjs'

export function fileReferences({input, el, ico, toast, onChange}) {
  const strip = el('div', 'file-refs')
  strip.id = 'draft-files'
  strip.hidden = true
  input.before(strip)
  let owner, files = []
  const key = id => 'draft-files:' + id

  function preview(file) {
    const dialog = el('dialog', 'file-preview')
    const title = el('h2', '', diagnostic(file.name))
    title.id = 'file-preview-title'
    dialog.setAttribute('aria-labelledby', title.id)
    const head = el('div', 'section-head')
    head.append(title, ico('X', tr('关闭'), () => dialog.close()))
    dialog.append(head, el('pre', '', displayText(file.text)))
    dialog.onclose = () => dialog.remove()
    document.body.append(dialog)
    dialog.showModal()
  }

  function icons(items, remove) {
    return items.map((file, i) => {
      const tile = el('div', 'file-ref')
      const name = diagnostic(file.name)
      const code = /\.(?:[cm]?[jt]sx?|json|py|html?|css|rs|go|cpp|cs|java|sh)$/i.test(name)
      const open = ico(code ? 'FileCode2' : 'FileText', name, () => preview(file))
      open.classList.add('file-open')
      open.ariaLabel = (english ? 'Preview ' : '预览文件 ') + name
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
