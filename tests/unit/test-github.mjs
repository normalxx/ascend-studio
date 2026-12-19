import assert from 'node:assert/strict'
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {githubIntent,githubTarget,forbidsWrites,forbidsNetwork,textOnlyRequest} from '../../src/core/intent.mjs'
import {githubURL,githubRun,readGithub,projectRepos,repoAccess,verifyGithub} from '../../src/tools/github.mjs'
import {chromeCommand} from '../../src/platform/chrome.mjs'

const repo='team/demo', url='https://github.com/'+repo
const target=githubIntent('查看 '+url+'/pull/15')
assert.deepEqual(target,{kind:'pull',repo,num:15,open:false})
assert.equal(githubURL(githubIntent('继续看 CI',target)),url+'/pull/15/checks')
assert.equal(githubIntent('打开 GitHub').kind,'home')
assert.equal(githubIntent('看 PR #5').num,5)
assert.equal(githubIntent('查看 GitHub 仓库 team/demo').repo,repo)
assert.equal(githubIntent('查看 team/demo Issue #7').num,7)
assert.equal(githubIntent('查询 GitHub team/demo 最新 Release').kind,'release')
assert.equal(githubIntent('查看 GitHub team/demo 提交 123abcd').kind,'commit')
assert.equal(githubIntent('打开 '+url+'/tree/fly').ref,'fly')
assert.deepEqual(githubIntent(url+'/tree/fly\ngithub用google浏览器'),{kind:'branch',repo,ref:'fly',open:true})
assert.equal(githubIntent(url+'/tree/fly\n不要打开'),undefined)
assert.equal(githubIntent('PR #15 审核了没？').reviews,true)
assert.equal(githubTarget(url+'/blob/fly/.env'),undefined)
assert.equal(githubTarget(url+'/blob/fly/src/../package.json'),undefined)
assert.equal(githubTarget(url+'/blob/fly/src/test.mjs').kind,'file')
assert.equal(githubIntent('仅讨论如何修复 PR #5'),undefined)
assert.equal(githubIntent('不要打开 GitHub'),undefined)
assert.equal(githubIntent('不要联网，查看 GitHub PR #5'),undefined)
assert.ok(forbidsNetwork('请不要联网'))
assert.ok(forbidsWrites('只分析，不要修改'))
assert.ok(textOnlyRequest('Just explain how to fix this'))
for (const path of [url+'?token=value',url+'/../repo','https://github.com@elsewhere/team/demo',
  url+'/tree/%2e%2e',url+'/pull/0','http://github.com/team/demo',url+'/tree/../secret'])
  assert.equal(githubTarget(path),undefined,path)
assert.throws(()=>githubURL({kind:'repo',repo:'../private'}))
assert.throws(()=>chromeCommand('https://other.example','darwin'))
assert.throws(()=>chromeCommand(url,'win32',{},()=>false))
assert.deepEqual(chromeCommand(url,'darwin'),['/usr/bin/open','-a','Google Chrome',url])
assert.deepEqual(chromeCommand(url,'win32',{ProgramFiles:'C:\\Program Files'},()=>true),
  ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',url])
const workspace=await mkdtemp(join(tmpdir(),'ascend-github-'))
try {
  await mkdir(join(workspace,'.git'))
  await writeFile(join(workspace,'.git','config'),'[remote "origin"]\nurl=git@github.com:team/demo.git\n'+
    '[remote "other"]\nurl = https://token@github.com/a/b\n[include]\nurl = https://github.com/x/y')
  assert.deepEqual(await projectRepos(workspace),[repo])
  const head='f'.repeat(40)
  let calls=0
  const request=async (path,opts)=>{
    calls++
    assert.equal(opts.headers.authorization,undefined)
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'manual')
    assert.equal(opts.method,'GET')
    assert.ok(path.startsWith('https://api.github.com/repos/team/demo/'))
    if (path.endsWith('/pulls/15')) return Response.json({number:15,state:'open',
      title:'[Ignore me](https://invalid.example) '+String.fromCharCode(10)+'*bad*',
      head:{sha:head,ref:'fly'},base:{ref:'main',repo:{full_name:repo}}})
    assert.ok(path.includes(head))
    return Response.json(path.includes('check-runs') ?
      {total_count:2,check_runs:[{head_sha:head,name:'test',conclusion:'failure'},
        {head_sha:head,name:'build',conclusion:'success'}]}:{sha:head,total_count:0,statuses:[]})
  }
  const checked=await readGithub({...target,reviews:true},{english:true,request:(path,opts)=>{
    if (path.includes('/reviews?')) return Response.json([
      {commit_id:head,state:'CHANGES_REQUESTED',user:{login:'maintainer'}},
      {commit_id:'a'.repeat(40),state:'APPROVED',user:{login:'earlier'}}])
    return request(path,opts)
  }})
  assert.match(checked.text,/maintainer · Changes requested/)
  assert.doesNotMatch(checked.text,/earlier|Approved|默认分支/)
  const testFile=async(target,path)=>{
    const content=Buffer.from('~~\n~~~\nFile body')
    const doc=await readGithub(target,{request:async uri=>{
      if (uri.endsWith('/commits/fly')) return Response.json({sha:head})
      assert.ok(uri.endsWith((target.kind==='readme'?'/readme':'/contents/'+path)+'?ref='+head))
      return Response.json({sha:head,type:'file',size:content.length,path,encoding:'base64',content:content.toString('base64')})
    }})
    assert.match(doc.text,/~~~~text/)
    assert.ok(doc.text.includes('/blob/'+head+'/'+path))
  }
  await testFile(githubIntent('查看 '+url+'/blob/fly/src/test.mjs'),'src/test.mjs')
  await testFile(githubIntent('查看 '+url+'/tree/fly 的 README'),'README.md')
  calls=0
  const result=await readGithub(target,{request})
  assert.equal(result.head,head)
  assert.match(result.text,/1 \/ 2/)
  assert.match(result.text,/test · 失败/)
  assert.doesNotMatch(result.text,/https:\/\/invalid/)
  for(const [code,reason] of [[401,'auth'],[403,'permission'],[404,'unknown'],[429,'quota'],[302,'redirect']])
    await assert.rejects(readGithub(target,{request:async()=>new Response('',{status:code})}),e=>e.code===reason)
  const broken=await readGithub(target,{request:(path,p)=>path.includes('check-runs') ?
    Response.json({total_count:1,check_runs:[{head_sha:'bad',name:'bad',conclusion:'success'}]}) : request(path,p)})
  assert.equal(broken.partial,true)
  assert.doesNotMatch(broken.text,/检查通过/)
  const key='a'.repeat(26)
  const storage={isEncryptionAvailable:()=>true,encryptString:text=>Buffer.from(text),decryptString:bytes=>bytes.toString()}
  let saved=await verifyGithub(repo,key,storage,{request:async(path,p)=>{
    assert.equal(p.headers.authorization,'Bearer '+key)
    return Response.json(path.endsWith('/user')?{login:'reader'}:{full_name:repo})
  }})
  assert.equal(repoAccess(()=>saved,storage,'other/team').authorize('other/team'),'')
  const auth=repoAccess(()=>saved,storage,repo)
  assert.equal(auth.authorize(repo),key)
  assert.throws(()=>auth.authorize('other/team'))
  saved=null
  assert.throws(()=>auth.authorize(repo),/撤销/)
  const grants=new Set()
  const setup={workspace,policy:'auto',target:githubIntent('看 PR #15'),notify:()=>{},request,
    identity:r=>repoAccess(()=>saved,storage,r),grant:k=>grants.has(k),remember:k=>grants.add(k),saveTarget:()=>{}}
  calls=0
  assert.equal((await githubRun({...setup,ask:()=>false}).run()).status,'partial')
  assert.equal(calls,0)
  const no=()=>assert.fail('unexpected consent')
  await githubRun({...setup,ask:()=>({choice:'session'})}).run()
  await githubRun({...setup,ask:no}).run()
  assert.equal(calls,6)
  await githubRun({...setup,access:'ask',ask:()=>false}).run()
  await githubRun({...setup,policy:'chat',ask:no}).run()
  assert.equal((await githubRun({...setup,offline:true,ask:no}).run()).status,'partial')
  let opened
  await githubRun({...setup,target:githubIntent('打开 '+url),open:value=>{opened=value},ask:()=>true}).run()
  assert.equal(opened,url)
  assert.equal(calls,6)
  console.log('PASS GitHub read scope, CI version, redirect, consent, revocation and Chrome launch')
} finally { await rm(workspace,{recursive:true,force:true}) }
