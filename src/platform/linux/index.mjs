// Linux headless inference. A desktop installer and CLI account discovery are
// separate capabilities. Do not assume that macOS clients work on Linux.
import {join} from 'node:path'
import {graphDevices} from '../graph.mjs'
import {hostBackends} from '../backends.mjs'
export const managedInference=true
export const windowsIntegrations=false
export const backends=hostBackends('linux')
export const devices=runtime=>graphDevices(runtime,backends)
export const modelPathKey=file=>file
export const dataDirectory=home=>join(home,'.local','share','ascend-studio')
export const defaultBrowser='chrome'
export const executable=name=>name
export const pythonName='python3'
export const pythonPath=runtime=>join(runtime,'python/bin/python')
export const nodePath=runtime=>join(runtime,'node/bin/node')
export const npmRoot=runtime=>join(runtime,'node/lib/node_modules/npm')
export const windowOptions=()=>({titleBarStyle:'default'})
export function setTitleOverlay(){}
export const clientProgram=()=>null
