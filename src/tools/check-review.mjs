import {createHash} from 'node:crypto'
import {readdir,readFile,realpath,stat} from 'node:fs/promises'
import {join} from 'node:path'
import {excludedEntry,projectPath} from '../core/project.mjs'
import {checkProgram,cleanOutput} from './check-process.mjs'

const digest=data=>createHash('sha256').update(data).digest('hex')
const manifests={
  node:['package.json','package-lock.json','tsconfig.json'],
  python:['pyproject.toml','setup.cfg','pytest.ini','conftest.py','tox.ini'],
  cargo:['Cargo.toml','Cargo.lock','build.rs'],go:['go.mod','go.sum','go.work'],
  dotnet:['Directory.Build.props','Directory.Build.targets','global.json','NuGet.Config'],
  cmake:['CMakeLists.txt','build/CMakeCache.txt','build/CTestTestfile.cmake'],
}
const key={npm:'node',pytest:'python',ctest:'cmake'}
const extensions={
  node:/\.(?:[cm]?[tj]sx?|json)$/i,python:/\.pyw?$/i,
  go:/\.go$/i,cargo:/\.rs$/i,dotnet:/\.(?:slnx?|[fc]sproj|vbproj|cs|fs|vb|targets|props)$/i,cmake:/\.(?:c(?:pp|xx)?|h(?:pp)?|cmake)$/i,
}

// Bind the approval to the exact manifest, any named file and an inventory
// of first-party source metadata. Packages, toolchains and arbitrary effects
// of project code cannot be verified by this guard. Require a trusted project.
export async function inspectCheck({workspace,runtime,plan,signal,editable}){
  signal.throwIfAborted()
  const cwd=await realpath(workspace)
  const root=await stat(cwd,{bigint:true})
  if(!root.isDirectory())throw Error('workspace')
  const program=await checkProgram(runtime,cwd,plan.tool)
  const family=key[plan.tool]??plan.tool
  const input=[cwd,String(root.dev),String(root.ino),plan.command,program.app,program.npm,program.helper,digest(JSON.stringify(program.env))]
  if(plan.dir){
    const path=await projectPath(cwd,plan.dir)
    const s=await stat(path,{bigint:true})
    if(!s.isDirectory())throw Error('directory')
    input.push([path,String(s.dev),String(s.ino)])
  }
  let hooks=''
  for(const path of new Set([...manifests[family],plan.file].filter(Boolean))){
    signal.throwIfAborted()
    const required=path===plan.file||(plan.script&&path==='package.json')
    const file=await projectPath(cwd,path,true)
    const s=await stat(file,{bigint:true}).catch(e=>{if(required||e.code!=='ENOENT')throw e})
    if(!s)continue
    if(!s.isFile()||s.size>16n*1024n*1024n)throw Error('file')
    const content=await readFile(file,{signal})
    input.push([path,digest(content)])
    if(plan.script&&path==='package.json'){
      const {scripts}=JSON.parse(content.toString('utf8').replace(/^\uFEFF/,''))
      if(!scripts||typeof scripts[plan.script]!=='string'||!scripts[plan.script].trim())throw Error('script')
      hooks=['pre'+plan.script,plan.script,'post'+plan.script]
        .filter(k=>typeof scripts[k]==='string')
        .map(k=>k+'  '+scripts[k]).join('\n')
      if(hooks.length>8000||/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(hooks))throw Error('script')
      // Approval must show every hook verbatim. A masked or invisible part
      // could otherwise hide what npm is about to execute.
      if(cleanOutput(hooks)!==hooks.trimEnd()||/[\u200b-\u200f\u2060\ufeff\u2028\u2029]/u.test(hooks))
        throw Error('script')
    }
  }
  const dirs=['']
  let count=0
  for(let i=0;i<dirs.length;i++){
    signal.throwIfAborted()
    const folder=dirs[i]
    const entries=await readdir(folder?await projectPath(cwd,folder):cwd,{withFileTypes:true})
    entries.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
    for(const e of entries){
      if(excludedEntry(e.name)||e.isSymbolicLink())continue
      const name=folder?folder+'/'+e.name:e.name
      if(e.isDirectory()){
        if(/^(?:\.cache|__pycache__|\.pytest_cache|\.next|bin|obj|target|coverage|dist|build|vendor|venv|out)$/i.test(e.name))continue
        if(dirs.length>=4096)throw Error('scope')
        dirs.push(name)
      }else if(e.isFile()&&name!==editable&&extensions[family].test(e.name)){
        signal.throwIfAborted()
        if(++count>20000)throw Error('scope')
        const s=await stat(join(cwd,name),{bigint:true})
        input.push([name,String(s.ino),String(s.size),String(s.ctimeNs),String(s.mtimeNs)])
      }
    }
  }
  return {cwd,program,count,hooks,fingerprint:digest(JSON.stringify(input))}
}
