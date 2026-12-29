import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {platform} from '../platform/index.mjs'
import {ownedProcess} from './process.mjs'

export const component='src/App.tsx'
const main="import {createRoot} from 'react-dom/client'\nimport App from "+JSON.stringify('./App')+"\n\ncreateRoot(document.getElementById('root')!).render(<App />)\n"
const json=o=>JSON.stringify(o,null,2)+'\n'

// Project glue only. All interface code and behavior come from the model.
export function reactFiles(source,language='en') {
  const lang=language==='zh'?'zh-CN':'en'
  const deps={"react":"19.3.1","react-dom":"19.3.1","@types/react":"19.3.4","@types/react-dom":"19.3.0","typescript":"6.0.3"}
  const {react,'react-dom':dom,...types}=deps
  return new Map([
    ['package.json',json({
      name:'local-react-app',private:true,version:'0.1.0',type:'module',
      scripts:{dev:'vite --host 127.0.0.1',check:'tsc --noEmit',build:'tsc --noEmit && vite build'},
      dependencies:{react,'react-dom':dom},
      devDependencies:{...types,vite:'8.4.6','@vitejs/plugin-react':'6.4.0'},
    })],
    ['tsconfig.json',json({compilerOptions:{target:'ES2022',lib:['ES2022','DOM','DOM.Iterable'],
      module:'ESNext',moduleResolution:'bundler',jsx:'react-jsx',strict:true,
      esModuleInterop:true,skipLibCheck:true,noEmit:true},include:['src']})],
    ['vite.config.mjs',"import {defineConfig} from 'vite'\nimport react from '@vitejs/plugin-react'\n\n"+
      "export default defineConfig({plugins:[react()]})\n"],
    ['index.html','<!doctype html>\n<html lang="'+lang+'">\n<head>\n'+
      '  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n'+
      '  <title>React App</title>\n</head>\n<body>\n  <div id="root"></div>\n'+
      '  <script type="module" src="/src/main.tsx"></script>\n</body>\n</html>\n'],
    ['src/main.tsx',main],
    [component,source],
  ])
}

// No project file is run in this process. The compiler sees only two
// in-memory strings and the bundled React and DOM declarations.
export async function compileComponent(runtime,source,signal) {
  signal?.throwIfAborted()
  if(typeof source!=='string'||!source.trim()||Buffer.byteLength(source)>65536||source.includes('\0'))
    throw Error('Expected one nonempty component up to 64 KiB.')
  const cwd=join(runtime,'web-tools','bundle')
  const library=await readFile(join(cwd,'client.js'),'utf8')
  signal?.throwIfAborted()
  const job=ownedProcess(platform.nodePath(runtime),[
    '--permission','--allow-fs-read='+cwd,'--max-old-space-size=224',join(cwd,'compiler.cjs'),
  ],{cwd,env:process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{},
    stdio:['pipe','pipe','ignore']})
  const {child}=job
  let data='',tooLarge=false
  const stop=()=>child.kill()
  const timer=setTimeout(stop,18000)
  signal?.addEventListener('abort',stop,{once:true})
  try{
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',chunk=>{
      if(data.length+chunk.length>512*1024){tooLarge=true;stop()}
      else data+=chunk
    })
    child.stdin.on('error',()=>{})
    child.stdin.end(JSON.stringify({source,entry:main}))
    const result=await job.finished
    signal?.throwIfAborted()
    if(result.code!==0||tooLarge||!data)throw Error('Offline TypeScript compiler unavailable or limit exceeded.')
    const {js,version,error}=JSON.parse(data)
    if(error)throw Error(error)
    if(typeof js!=='string'||!js.trim()||typeof version!=='string')throw Error('No compiled component.')
    const script=library+'\n;(()=>{const mod={};(function(exports,require){\n'+js+
      '\n})(mod,StudioPreview.load);StudioPreview.render(mod.default)})()'
    const html='<!doctype html><meta charset="utf-8">'+
      '<meta name="viewport" content="width=device-width,initial-scale=1">'+
      '<div id="root"></div><script>'+script.replace(/<\/script/gi,s=>'<\\/'+s.slice(2))+'</script>'
    if(Buffer.byteLength(html)>512*1024)throw Error('Compiled preview exceeds 512 KiB.')
    return {html,version}
  }finally{
    signal?.removeEventListener('abort',stop)
    clearTimeout(timer)
  }
}
