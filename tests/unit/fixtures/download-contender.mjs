import assert from 'node:assert/strict'
import { downloadModel } from '../../../src/models/download.mjs'

const [dir, content] = process.argv.slice(2)
await assert.rejects(downloadModel(JSON.parse(content),dir,{
  fetcher:async ()=>{ throw Error('Second writer entered the download') },
}),/conflict/)
