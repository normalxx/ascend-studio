// A native worker has a single command channel. Keep an interrupted active
// request in the channel until its final frame has been drained. A cancelled
// waiter, on the other hand, must release its slot immediately.
export class InferenceQueue {
  #waiting=new Set()
  #busy=false
  #closed=false

  constructor(limit=8) {
    if(!Number.isSafeInteger(limit)||limit<1)throw Error('Invalid queue limit')
    this.limit=limit
  }

  run(signal,task) {
    return new Promise((resolve,reject)=>{
      signal?.throwIfAborted()
      if(this.#closed)throw Error('Inference queue closed')
      if(this.#waiting.size>=this.limit)
        throw Object.assign(Error('Local inference queue full'),{code:'ASCEND_BUSY'})
      const item={signal,task,resolve,reject}
      item.cancel=()=>{
        if(this.#waiting.delete(item))reject(signal.reason)
      }
      signal?.addEventListener('abort',item.cancel,{once:true})
      this.#waiting.add(item)
      if(!this.#busy)void this.#drain()
    })
  }

  async #drain() {
    this.#busy=true
    for(const item of this.#waiting) {
      this.#waiting.delete(item)
      item.signal?.removeEventListener('abort',item.cancel)
      try {
        item.signal?.throwIfAborted()
        item.resolve(await item.task())
      }catch(error){item.reject(error)}
    }
    this.#busy=false
  }

  close() {
    this.#closed=true
    for(const item of this.#waiting) {
      item.signal?.removeEventListener('abort',item.cancel)
      item.reject(Error('Inference queue closed'))
    }
    this.#waiting.clear()
  }
}
