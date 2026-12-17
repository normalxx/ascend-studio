import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

// A Windows named pipe is exclusive across processes. The OS releases it on
// exit, including a crash, so a partial download stays resumable.
export async function exclusiveTarget(path, action) {
  const parent = await realpath(dirname(path))
  if (process.platform === 'darwin') {
    // macOS lacks abstract Unix sockets. Lock the model directory itself.
    // Darwin's O_EXLOCK (sys/fcntl.h) is not exported by Node.
    const O_EXLOCK = 0x20
    const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NONBLOCK | O_EXLOCK
    const lock = await open(parent, flags).catch(error => {
      if (error.code === 'EAGAIN' || error.code === 'EWOULDBLOCK') throw Error('conflict')
      throw error
    })
    try { return await action() }
    finally { await lock.close() }
  }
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
