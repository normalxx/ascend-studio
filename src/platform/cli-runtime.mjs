import {basename,dirname,relative,resolve} from 'node:path'
import {platform} from './index.mjs'

// In the installer the app and runtime are siblings. Only use a sibling
// runtime when the caller is that exact bundled Node executable. Never
// look up providers in a project directory or through PATH.
export function cliRuntime(root=resolve(import.meta.dirname,'../..'),node=process.execPath) {
  const parent=dirname(root)
  if(basename(root)==='app' && basename(parent).toLowerCase()==='resources'){
    const packaged=resolve(parent,'runtime')
    if(relative(platform.nodePath(packaged),node)==='')return packaged
  }
  return resolve(root,'runtime')
}
