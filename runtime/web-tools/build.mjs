import {createRequire} from 'node:module'
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'

const here=import.meta.dirname
const {build}=createRequire(join(here,'../studio-tools/package.json'))('esbuild')
const bundle=join(here,'bundle')
await mkdir(bundle,{recursive:true})
const read=path=>readFile(join(here,path),'utf8')
const types={}
const packages=JSON.parse(await read('package-lock.json')).packages
let notices=''
for(const [dir,meta] of Object.entries(packages)){
  if(!dir)continue
  const entries=await readdir(join(here,dir))
  const licenses=entries.filter(s=>/^(?:LICENSE(?:\.txt)?|ThirdPartyNoticeText\.txt)$/i.test(s))
  if(!licenses.length)throw Error('No license for '+dir)
  notices+='\n'+dir.slice(13)+' '+meta.version+'\n'
  for(const name of licenses)notices+=await read(join(dir,name))+'\n'
  if(dir==='node_modules/typescript'){
    for(const file of await readdir(join(here,dir,'lib'))){
      if(/^lib[.].+\.d\.ts$/.test(file))types['/lib/'+file]=await read(join(dir,'lib',file))
    }
  }else{
    for(const file of entries){
      if(file.endsWith('.d.ts'))types['/'+dir+'/'+file]=await read(join(dir,file))
    }
  }
}
await writeFile(join(bundle,'notices.txt'),notices)
await writeFile(join(bundle,'types.gz'),gzipSync(JSON.stringify(types)))
const shared={absWorkingDir:here,bundle:true,minify:true,legalComments:'linked',logLevel:'warning'}
await build({...shared,entryPoints:['compiler.mjs'],platform:'node',target:'node24',format:'cjs',
  outfile:join(bundle,'compiler.cjs')})
await build({...shared,entryPoints:['client.mjs'],platform:'browser',target:'es2022',format:'iife',
  globalName:'StudioPreview',define:{'process.env.NODE_ENV':'"production"'},outfile:join(bundle,'client.js')})
