// Build the local worker from reviewed sources. Uses the caller's native SDK,
// CMake and compiler. The runtime contains no Python or HTTP server dependency.
import {execFileSync} from 'node:child_process'
import {copyFileSync, existsSync, mkdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {homedir} from 'node:os'
import {createHash} from 'node:crypto'
import {graphAdapters,graphPath} from '../src/platform/graph.mjs'
import {platform} from '../src/platform/index.mjs'

const root = resolve(import.meta.dirname,'..')
const backend = process.argv[2] ?? (process.platform==='darwin'?'metal':'vulkan')
if (!platform.backends.includes(backend)) throw Error('Choose one of '+platform.backends.join(', '))
// Nested Vulkan shader builds can exceed the Windows linker path limit.
const shortKey=createHash('sha256').update(root).digest('hex').slice(0,12)
const build = process.env.ASCEND_GRAPH_BUILD_DIR ? resolve(process.env.ASCEND_GRAPH_BUILD_DIR)
  : process.platform==='win32' ? join(homedir(),'.ascend-build',shortKey,backend) : join(root,'.test-output','graph-'+backend)
const destination = join(root,'runtime/ascend',backend)
const cmake = (...args)=>execFileSync('cmake',args,{stdio:'inherit',cwd:root})
const override = process.env.ASCEND_GRAPH_SOURCE
const source = override ? resolve(override) : ''
const archive=process.env.ASCEND_GRAPH_ARCHIVE ? resolve(process.env.ASCEND_GRAPH_ARCHIVE) : ''
if (archive && source) throw Error('Specify only one graph source')
cmake('-S',join(root,'src/models/native'),'-B',build,
  '-DCMAKE_BUILD_TYPE=Release','-DASCEND_BACKEND='+backend,'-DASCEND_GRAPH_SOURCE='+source,
  '-DASCEND_GRAPH_ARCHIVE='+archive,
  ...(backend==='opencl'?['-DASCEND_OPENCL_ADRENO='+(process.env.ASCEND_OPENCL_ADRENO==='1'?'ON':'OFF')]:[]),
  ...(backend==='metal'?['-DCMAKE_OSX_ARCHITECTURES=arm64']:[]))
cmake('--build',build,'--config','Release','--target','ascend-graph','--parallel',process.env.CMAKE_BUILD_PARALLEL_LEVEL || '4')
const staging = join(build,'runtime/ascend',backend)
cmake('--install',build,'--prefix',staging,'--config','Release','--component','StudioGraph')
const bin = graphPath(join(build,'runtime'),backend)
const result = JSON.parse(execFileSync(bin,['--probe'],{encoding:'utf8',timeout:30000}))
const devices = graphAdapters(result,backend)
if (result.type !== 'devices' || result.protocol!==1 || result.backend!==backend)
  throw Error('Unrecognized worker protocol')
const licenses = ['llama.cpp-LICENSE.txt','json-LICENSE.txt','vision-LICENSE.txt']
for(const license of licenses)
  if(!existsSync(join(staging,license))) throw Error('Missing '+license)
mkdirSync(destination,{recursive:true})
for(const license of licenses) copyFileSync(join(staging,license),join(destination,license))
copyFileSync(bin,graphPath(join(root,'runtime'),backend))
console.log('Installed '+backend+' graph worker. Devices:',devices.map(d=>d.description))
if (!devices.length) console.warn('No matching device was detected. Hardware acceptance is still required.')
