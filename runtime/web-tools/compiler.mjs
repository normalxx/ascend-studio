// Only read virtual source and the bundled declaration library. Never
// resolve a workspace plugin, configuration file, package or declaration.
import ts from 'typescript'
import {readFileSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {join} from 'node:path'

function compile(source,entry) {
  if(![source,entry].every(s=>typeof s==='string'&&s.trim()&&Buffer.byteLength(s)<=65536&&!s.includes('\0')))
    throw Error('Expected a self-contained component up to 64 KiB.')
  if(/@ts-(?:ignore|nocheck|expect-error)|@jsx(?:ImportSource|Runtime|Frag)?\b|^\s*\/\/\/\s*<reference/im.test(source))
    throw Error('Do not override TypeScript checks, declarations or JSX settings.')
  const app='/src/App.tsx',main='/src/main.tsx'
  const files=JSON.parse(gunzipSync(readFileSync(join(__dirname,'types.gz'))))
  files[app]=source
  files[main]=entry
  const options={
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,
    moduleResolution:ts.ModuleResolutionKind.Bundler,
    jsx:ts.JsxEmit.ReactJSX,strict:true,skipLibCheck:true,types:[],noEmit:true,
    esModuleInterop:true,allowSyntheticDefaultImports:true,resolveJsonModule:false,
    lib:['lib.es2022.d.ts','lib.dom.d.ts','lib.dom.iterable.d.ts'],
  }
  const host={
    fileExists:name=>Object.hasOwn(files,name),
    readFile:name=>Object.hasOwn(files,name)?files[name]:undefined,
    getSourceFile(name,language){
      if(Object.hasOwn(files,name))return ts.createSourceFile(name,files[name],language,true)
    },
    getDefaultLibFileName:()=>'/lib/lib.es2022.full.d.ts',
    getCurrentDirectory:()=>'/',
    getDirectories:()=>[],getCanonicalFileName:name=>name,
    useCaseSensitiveFileNames:()=>true,getNewLine:()=>'\n',
    writeFile(){throw Error('Unexpected write')},
  }
  const program=ts.createProgram([main,app],options,host)
  const unit=program.getSourceFile(app)
  const visit=node=>{
    if(ts.isImportDeclaration(node)){
      if(!ts.isStringLiteral(node.moduleSpecifier)||node.moduleSpecifier.text!=='react')
        throw Error('Only React imports are supported in App.tsx.')
    }
    if(ts.isImportEqualsDeclaration(node)||ts.isImportTypeNode(node)||
       ts.isExportDeclaration(node)&&node.moduleSpecifier ||
       node.kind===ts.SyntaxKind.ImportKeyword||ts.isModuleDeclaration(node)||
       ts.isMetaProperty(node)||ts.isIdentifier(node)&&node.text==='require')
      throw Error('Do not import other files, declare modules or load code at runtime.')
    ts.forEachChild(node,visit)
  }
  visit(unit)
  const diagnostics=ts.getPreEmitDiagnostics(program)
  if(diagnostics.length){
    const messages=diagnostics.slice(0,5).map(d=>{
      const point=d.file?.getLineAndCharacterOfPosition(d.start??0)
      const label=d.file?.fileName===main?'main.tsx':'App.tsx'
      return label+(point?'('+[1+point.line,1+point.character]+')':'')+' TS'+d.code+
        ' '+ts.flattenDiagnosticMessageText(d.messageText,' ').slice(0,300)
    })
    throw Error(messages.join('\n'))
  }
  // Transform only after a real type check against the fixed entry point.
  // The parent embeds this code in the isolated preview, never in Node.
  const output=ts.transpileModule(source,{fileName:app,compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,
    esModuleInterop:true,removeComments:true,
  }})
  return {js:output.outputText,version:ts.version}
}

async function run(){
  let payload=''
  process.stdin.setEncoding('utf8')
  for await(const chunk of process.stdin){
    payload+=chunk
    if(payload.length>512*1024)throw Error('Input too large')
  }
  const {source,entry}=JSON.parse(payload)
  process.stdout.write(JSON.stringify(compile(source,entry)))
}
run().catch(e=>{
  process.stdout.write(JSON.stringify({error:String(e.message).slice(0,2000)}))
})
