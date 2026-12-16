import { basename, join } from 'node:path'
import { describeCatalog, resolveDownload } from '../models/catalog.mjs'
import { downloadModel } from '../models/download.mjs'
import { modelGroup } from '../models/gguf.mjs'

export class ModelDownloads {
  constructor({directory, models, register, broadcast, cacheRoot, packed = () => false}) {
    Object.assign(this, {directory, models, register, broadcast, cacheRoot, packed})
  }

  async list(devices) {
    const dir = this.directory()
    const catalog = await describeCatalog(dir, devices, this.cacheRoot, this.packed())
    for (const model of catalog.models) {
      const {parts} = resolveDownload(model.id,'huggingface')
      const key = modelGroup(join(dir, model.id, parts[0].name)).key
      const registered = model.complete && this.models().find(row => {
        try { return modelGroup(row.path).key === key } catch { return false }
      })
      model.registered = Boolean(registered)
      model.registeredId = registered?.id
    }
    return {...catalog, folder: basename(dir) || dir, transfer: this.status}
  }

  update(status) {
    this.status = status
    this.broadcast({type:'model:download', data:status})
  }

  start({id, source}) {
    if (this.controller) throw Error('A download is already running.')
    const model = resolveDownload(id, source)
    const directory = this.directory()
    const base = {id, source}
    this.controller = new AbortController()
    const {signal} = this.controller
    this.update({...base, phase:'starting', active:true})
    let last = 0
    const progress = event => {
      const now = Date.now()
      if (event.phase === this.status.phase && event.part === this.status.part && now-last < 250) return
      last = now
      this.update({...base, ...event, active:true})
    }
    this.pending = downloadModel(model, directory, {signal, progress}).then(async paths => {
      signal.throwIfAborted()
      await this.register(paths, model.draft)
      return 'done'
    }).catch(error => {
      if (signal.aborted) return 'paused'
      const known = ['source','network','disk','conflict','checksum']
      return known.includes(error.message) ? error.message : 'failed'
    }).then(phase => {
      this.controller = null
      this.update({...base, phase, active:false})
    })
    return this.status
  }

  pause() {
    this.controller?.abort()
    return this.pending
  }
}
