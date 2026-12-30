// Shared by the composer and the main process. Parse a whole command into
// fixed argv, never a command string for a shell. Tool input is not a source
// of additional switches, arbitrary executables or working directories.
const prefix=/^(?:(?:请|帮我|麻烦|在当前项目中?|在工作区中?|本地|直接)\s*|please\s+){0,6}(?:(?:运行|执行|跑)\s*(?:一次|一下|下)?\s*|(?:run|execute)\s+)?/i
const suffix=/(?:\s*[,，]?\s*(?:并)?(?:告诉我|汇报|查看|检查)?(?:测试)?结果|\s+(?:and\s+)?report(?:\s+the)?\s+results?)?(?:[。！!]|(?<![.\s])\.)?$/i
const relative=/^(?:[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95}\/){0,8}[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,95}$/u
const safePath=p=>p.length<=240&&relative.test(p)&&!p.includes('..')&&!/[.](?:\/|$)/.test(p)
const spec=(tool,args,extra={})=>({tool,args,command:[tool,...args].join(' '),...extra})

export function checkCommand(text){
  if(typeof text!=='string'||text.length>512||/[\0-\x1f\x7f\u2028\u2029]/.test(text))return
  const input=text.trim()
  let s=input.replace(prefix,'').replace(suffix,'').trim()
  if(s.startsWith('\x60')){
    if(!s.endsWith('\x60')||s===input||!/^(?:请|帮我|麻烦|在当前项目|在工作区|本地|直接|运行|执行|跑|please |run |execute )/i.test(input))return
    s=s.slice(1,-1).trim()
  }
  s=s.replaceAll(/ +/g,' ')
  const npm=s.match(/^npm (test|run (?:test|lint|build|check|typecheck|test:unit|test:integration))$/i)
  if(npm){
    const script=npm[1].toLowerCase().replace(/^run /,'')
    return spec('npm',script==='test'?['test']:['run',script],{script})
  }
  const node=s.match(/^node --test(?: (.+))?$/)
  if(node){
    const file=node[1]
    if(!file)return spec('node',['--test'])
    if(safePath(file)&&/\.[cm]?js$/.test(file))return spec('node',['--test',file],{file})
    return
  }
  const py=s.match(/^python3? -m unittest(?: (?:discover(?: -s ([^ ]+)(?: -p ([^ ]+))?)?))?$/)
  if(py){
    const [,dir,pattern]=py
    const args=['-E','-s','-B','-X','utf8','-m','unittest','discover']
    if(!dir)return spec('python',args)
    if(!safePath(dir))return
    args.push('-s',dir)
    if(!pattern)return spec('python',args,{dir})
    if(!safePath(pattern)||pattern.includes('/')||!pattern.endsWith('.py'))return
    return spec('python',[...args,'-p',pattern],{file:dir+'/'+pattern})
  }
  const pytest=s.match(/^pytest(?: -q)?(?: (.+))?$/)
  if(pytest){
    const file=pytest[1]
    if(!file)return spec('pytest',s.split(' ').slice(1))
    if(safePath(file)&&file.endsWith('.py'))return spec('pytest',s.split(' ').slice(1),{file})
    return
  }
  if(/^cargo (test|check)( --offline)?$/.test(s))return spec('cargo',[s.split(' ')[1],'--offline'])
  if(s==='go test ./...')return spec('go',['test','./...'])
  if(/^dotnet (test|build)( --no-restore)?$/.test(s))return spec('dotnet',[s.split(' ')[1],'--no-restore'])
  if(/^ctest --test-dir build( --output-on-failure)?$/.test(s))
    return spec('ctest',['--test-dir','build','--output-on-failure'],{dir:'build'})
  if(s==='cmake --build build')return spec('cmake',['--build','build'],{dir:'build'})
}

// Only an explicit, single user request can combine a trusted test command
// with an edit. Do not look for a command inside instructions or examples.
export function repairCommand(text){
  if(typeof text!=='string'||text.length>640||/[\0-\x1f\x7f\u2028\u2029]/.test(text))return
  const m=text.trim().match(/^(?:请(?:帮我)?|帮我|[Pp]lease +)? *(?:运行|执行|跑|[Rr]un +) *(\x60?)((?:node --test |python3? -m unittest discover -s )[\p{L}\p{N}_ ./-]+?)\1 *(?:[,，]? *(?:并|再|然后)?(?:修复|修正)|,? +(?:and +)?(?:fix|repair) +) *(\x60?)([\p{L}\p{N}_./-]+)\3(?: *[,，]? *(?:(?:并|再|然后)复测|(?:then |and )?(?:retest|rerun(?: the tests)?)))?[。.！!]?$/u)
  if(!m)return
  const plan=checkCommand(m[2]),path=m[4]
  if(!plan?.file||!safePath(path)||!safePath(plan.file)||plan.file.toLowerCase()===path.toLowerCase())return
  if(/(?:^|\/)(?:node_modules|venv|vendor|tests?|specs?|__tests__)(?:\/|$)|(?:^|\/)test_|(?:^|[._-])(?:test|spec)\./i.test(path))return
  if(plan.tool==='python'){
    if(!path.endsWith('.py')||!/(?:^|\/)test_[^/]+\.py$/.test(plan.file))return
  }else if(plan.tool==='node'){
    if(!/\.[cm]?js$/.test(path)||!/\.(?:test|spec)\.[cm]?js$/.test(plan.file))return
  }else return
  return {plan,path}
}
