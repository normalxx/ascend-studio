import {randomUUID} from 'node:crypto'
import {basename} from 'node:path'
import {readModelProfile,matchesVision,modelGroup} from '../models/gguf.mjs'

export async function addProjector(rows,path,source){
  const profile=await readModelProfile(path)
  const {projection}=profile
  if(!matchesVision({architecture:'qwen35',embedding:projection},profile)||
    (source && source.vision!==projection))throw Error('请选择与主模型匹配的视觉权重。')
  const asset={
    id:randomUUID(),path:profile.path,identity:profile.identity,projection,
    projector:true,architecture:profile.architecture,shards:profile.shards,
    label:source?.name||basename(profile.path),
  }
  const old=rows.findIndex(row=>modelGroup(row.path).key===modelGroup(profile.path).key)
  if(old>=0){
    // Reimporting a changed file must not silently re-enable it for old chats.
    if(rows[old].identity===profile.identity)return rows[old].id
    rows.splice(old,1)
  }
  rows.push(asset)
  return asset.id
}

export function projectorChoices(rows,profile){
  return rows.filter(row=>matchesVision(profile,row)).map(({id,label})=>({id,label}))
}

export function withProjector(rows,model,profile){
  if(!model.visionId)return model
  const asset=rows.find(row=>row.id===model.visionId)
  if(!asset || (profile&&!matchesVision(profile,asset)))throw Error('请重新选择视觉权重。')
  return {...model,projectorPath:asset.path,projectorIdentity:asset.identity}
}
