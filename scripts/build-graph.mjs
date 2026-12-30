// Build the local worker from reviewed sources. Uses the caller's native SDK,
// CMake and compiler. The runtime contains no Python or HTTP server dependency.
import {execFileSync} from 'node:child_process'
import {copyFileSync, existsSync, mkdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {homedir} from 'node:os'
import {createHash} from 'node:crypto'
import {graphAdapters,graphPath,graphOptions} from '../src/platform/graph.mjs'
import {platform} from '../src/platform/index.mjs'

const root = resolve(import.meta.dirname,'..')
const backend = process.argv[2] ?? (process.platform==='darwin'?'metal':'vulkan')
if (!platform.backends.includes(backend)) throw Error('Choose one of '+platform.backends.join(', '))
const flags=process.argv.slice(3)
if(flags.some(f=>backend!=='hip' || !['--gfx1151','--skip-probe'].includes(f)))throw Error('Unknown graph option')
const variant=flags.includes('--gfx1151')?'gfx1151':''
const skipProbe=flags.includes('--skip-probe')
const hipArgs=[]
if(backend==='hip'){
  hipArgs.push('-DASCEND_HIP_STRIX='+(variant?'ON':'OFF'))
  if(!variant && process.env.GPU_TARGETS)hipArgs.push('-DGPU_TARGETS='+process.env.GPU_TARGETS)
  if(process.platform==='win32'){
    const sdk=process.env.ROCM_PATH || process.env.HIP_PATH
    if(!sdk)throw Error('Set ROCM_PATH to the Windows HIP SDK')
    const root=resolve(sdk).replaceAll('\\','/')
    process.env.HIP_PATH=process.env.ROCM_PATH=root
    process.env.HIP_PLATFORM='amd'
    process.env.HIP_DEVICE_LIB_PATH??=root+'/lib/llvm/amdgcn/bitcode'
    const compiler=[root+'/lib/llvm/bin',root+'/bin'].find(dir=>existsSync(dir+'/clang++.exe'))
    if(!compiler)throw Error('HIP clang++ unavailable')
    hipArgs.push('-G',process.env.CMAKE_GENERATOR||'Ninja','-DCMAKE_PREFIX_PATH='+root,
      '-DCMAKE_C_COMPILER='+compiler+'/clang.exe','-DCMAKE_CXX_COMPILER='+compiler+'/clang++.exe')
  }
}
// Nested Vulkan shader builds can exceed the Windows linker path limit.
const shortKey=createHash('sha256').update(root).digest('hex').slice(0,12)
const base = process.env.ASCEND_GRAPH_BUILD_DIR ? resolve(process.env.ASCEND_GRAPH_BUILD_DIR)
  : process.platform==='win32' ? join(homedir(),'.ascend-build',shortKey,backend) : join(root,'.test-output','graph-'+backend)
const build = variant ? base+'-'+variant : base
const destination = join(root,'runtime/ascend',backend)
const cmake = (...args)=>execFileSync('cmake',args,{stdio:'inherit',cwd:root})
const override = process.env.ASCEND_GRAPH_SOURCE
const source = override ? resolve(override) : ''
const localArchive=variant?process.env.ASCEND_STRIX_ARCHIVE:process.env.ASCEND_GRAPH_ARCHIVE
const archive=localArchive ? resolve(localArchive) : ''
if (archive && source) throw Error('Specify only one graph source')
cmake('-S',join(root,'src/models/native'),'-B',build,
  '-DCMAKE_BUILD_TYPE=Release','-DASCEND_BACKEND='+backend,'-DASCEND_GRAPH_SOURCE='+source,
  '-DASCEND_GRAPH_ARCHIVE='+archive,...hipArgs,
  ...(backend==='opencl'?['-DASCEND_OPENCL_ADRENO='+(process.env.ASCEND_OPENCL_ADRENO==='1'?'ON':'OFF')]:[]),
  ...(backend==='metal'?['-DCMAKE_OSX_ARCHITECTURES=arm64']:[]))
cmake('--build',build,'--config','Release','--target','ascend-graph','--parallel',process.env.CMAKE_BUILD_PARALLEL_LEVEL || '4')
const staging = join(build,'runtime/ascend',backend)
cmake('--install',build,'--prefix',staging,'--config','Release','--component','StudioGraph')
const bin = graphPath(join(build,'runtime'),backend,variant)
let devices=[]
if(!skipProbe){
  let result
  try{
    result=JSON.parse(execFileSync(bin,['--probe'],{...graphOptions(bin,backend),encoding:'utf8',timeout:30000}))
  }catch(error){
    if(backend==='hip' && (error.status>>>0)===0xc0000135)
      throw Error('Missing Windows HIP runtime dependency. Check ROCM_PATH, hipBLAS, rocSOLVER and rocBLAS.')
    throw error
  }
  devices=graphAdapters(result,backend)
  if(result.type!=='devices' || result.protocol!==1 || result.backend!==backend ||
     (variant && devices.some(d=>d.hip_profile!==variant || d.wave_size!==32)))
    throw Error('Unrecognized worker protocol')
}
const licenses=variant?['strix-LICENSE.txt','strix-json-LICENSE.txt']:
  ['llama.cpp-LICENSE.txt','json-LICENSE.txt','vision-LICENSE.txt']
for(const license of licenses)
  if(!existsSync(join(staging,license))) throw Error('Missing '+license)
mkdirSync(destination,{recursive:true})
for(const license of licenses) copyFileSync(join(staging,license),join(destination,license))
copyFileSync(bin,graphPath(join(root,'runtime'),backend,variant))
console.log('Installed '+backend+(variant?' '+variant:'')+' graph worker. Devices:',devices.map(d=>d.description))
if(!devices.length)console.warn((skipProbe?'Probe skipped.':'No matching device was detected.')+' Hardware acceptance is still required.')
