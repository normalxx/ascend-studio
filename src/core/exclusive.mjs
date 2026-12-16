import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// A Windows named pipe is exclusive across processes. The OS releases it on
// exit, including a crash, so a partial download stays resumable.
export async function exclusiveTarget(path, action) {
  const parent = await realpath(dirname(path))
  const key = join(parent,basename(path)).toLowerCase()
  const hash = createHash('sha256').update(key).digest('hex')
  const pipe = process.platform === 'win32' ? '\\\\.\\pipe\\ascend-'+hash : '\0ascend-'+hash
  const lock = createServer(socket=>socket.destroy())
  try {
    lock.listen({path:pipe,exclusive:true})
    await once(lock,'listening')
  } catch (error) {
    if (['EADDRINUSE','EACCES','EPERM'].includes(error.code)) throw Error('conflict')
    throw error
  }
  try { return await action() }
  finally { await new Promise(resolve=>lock.close(resolve)) }
}
