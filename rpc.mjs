import { createInterface } from 'node:readline'
import { ownedProcess } from './process.mjs'

export class RpcProcess {
  constructor(command, args, options, receive, approve) {
    this.job = ownedProcess(command, args, {
      ...options,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.pending = new Map()
    this.next = 0
    this.stderr = ''
    this.job.child.stderr.setEncoding('utf8').on('data', (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-3500)
    })
    this.job.child.stdin.on('error', () => {})
    createInterface({ input: this.job.child.stdout }).on('line', (line) => {
      let data
      try {
        data = JSON.parse(line.replace(/^\uFEFF/, ''))
      } catch {
        return
      }
      if (data.method && data.id !== undefined) {
        Promise.resolve()
          .then(() => approve(data.method, data.params))
          .then(
            (result) => this.send({ id: data.id, result }),
            (error) =>
              this.send({
                id: data.id,
                error: { code: -32603, message: error.message },
              }),
          )
          .catch(() => {})
      } else if (data.method) receive(data.method, data.params)
      else if (this.pending.has(data.id)) {
        const { resolve, reject, timer } = this.pending.get(data.id)
        this.pending.delete(data.id)
        clearTimeout(timer)
        if (data.error) reject(new Error(data.error.message))
        else resolve(data.result)
      }
    })
    this.job.finished.then((result) => {
      this.closed = true
      const error =
        result.error ??
        new Error(
          this.stderr || `Agent 进程退出 (${result.code ?? result.signal})`,
        )
      for (const request of this.pending.values()) {
        clearTimeout(request.timer)
        request.reject(error)
      }
      this.pending.clear()
      this.onClose?.(error)
    })
  }
  send(frame) {
    if (this.closed || !this.job.child.stdin.writable)
      throw new Error('Agent 连接已关闭。')
    this.job.child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n',
    )
  }
  call(method, params, ms = 30_000) {
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`${method} 超时`))
      }, ms)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.send({ id, method, ...(params === undefined ? {} : { params }) })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error)
      }
    })
  }
  async close() {
    if (this.closed) return
    this.job.child.stdin.end()
    await Promise.race([
      this.job.finished,
      new Promise((resolve) => setTimeout(resolve, 2500)),
    ])
    if (!this.closed) await this.job.close()
  }
}
