import {join} from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'

export function ownedProcess(file, args, options = {}) {
  const child = spawn(file, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  })
  const finished = new Promise((resolve) => {
    child.once('error', (error) => resolve({ error }))
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  return {
    child,
    finished,
    async close() {
      child.kill()
      return finished
    },
  }
}

export async function capture(file, args, options = {}) {
  const job = ownedProcess(file, args, options)
  let stdout = '',
    stderr = ''
  job.child.stdout.setEncoding('utf8').on('data', (chunk) => {
    stdout = (stdout + chunk).slice(-2_000_000)
  })
  job.child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-35_000)
  })
  const timeout = setTimeout(() => job.child.kill(), 20_000)
  const result = await job.finished
  clearTimeout(timeout)
  if (result.error) throw result.error
  if (result.code !== 0) {
    const error = new Error(
      stderr || stdout || `${file} exited (${result.code ?? result.signal})`,
    )
    error.stdout = stdout
    throw error
  }
  return stdout
}

export async function loopbackPort(requested=0) {
  const probe = createServer().listen(requested, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  )
  return port
}

// The caller creates a dedicated process group on POSIX.
export async function stopTree(child) {
  if (!child.pid || child.exitCode!==null || child.signalCode!==null) return
  if (process.platform==='win32') {
    const kill=ownedProcess(join(process.env.SystemRoot,'System32/taskkill.exe'),
      ['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'})
    await kill.finished
  } else {
    try {process.kill(-child.pid,'SIGKILL')} catch {}
  }
  if (child.exitCode===null) child.kill()
}
