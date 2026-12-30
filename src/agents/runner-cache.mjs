import {GraphCache} from '../models/graph-cache.mjs'

// Hold only the first prompt snapshot. Never write a tool result, a
// rejected edit or a cancelled turn to the session's disk cache. A grant
// can outlive the loopback gateway only until the CLI commits the turn.
export function sessionCache(dir,id,key){
  const cache=new GraphCache(dir,key,{budget:512*1024*1024})
  let pending,requested=false
  return {
    id,
    worker(...args){
      const store=cache.worker(...args)
      let active
      return {
        grant(scope,owner){
          if(owner!==id)return
          const revoke=store.grant(scope,id)
          if(!revoke)return
          active={scope,revoke}
          const current=active
          return ()=>{
            if(active===current)active=undefined
            if(pending?.owner!==current)revoke()
          }
        },
        async begin(scope,cold){
          const owner=active
          if(!owner||owner.scope!==scope||requested)return
          requested=true
          const slot=await store.begin(scope,cold)
          if(owner!==active)return
          if(!slot?.save)return slot
          const save=slot.save
          return {...slot,save:async(bytes,signal)=>{
            if(signal?.aborted||active!==owner||pending)return 'cancelled'
            pending={owner,save,bytes}
            return 'staged'
          }}
        },
      }
    },
    async finish(commit,signal){
      const item=pending
      pending=undefined
      requested=false
      if(!item)return
      try{
        if(commit&&!signal?.aborted)return await item.save(item.bytes,signal)
        return 'cancelled'
      }finally{item.owner.revoke()}
    },
    async clear(){await this.finish(false);await cache.clear(id)},
  }
}
