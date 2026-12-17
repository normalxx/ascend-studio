import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { clientProgram, nodePath } from '../../src/platform/windows/index.mjs'
import { getWeather, weatherIntent } from '../../src/tools/weather.mjs'

const base = await mkdtemp(join(tmpdir(),'studio-clients-'))
try {
  const create = async path => {
    const file = join(base,path)
    await mkdir(dirname(file),{recursive:true})
    await writeFile(file,'fixture')
    return file
  }
  const runtime = join(base,'runtime')
  const env = {Path:'.',LOCALAPPDATA:base,USERPROFILE:base}
  const codex = await create('OpenAI/Codex/bin/3a467a8bc84a3da0/codex.exe')
  const buddy = 'Programs/WorkBuddy/versions/'
  const script = 'resources/app.asar.unpacked/cli/bin/codebuddy'
  const code = await create(buddy+'5.10.1/'+script)
  await create(buddy+'5.9.1/'+script)
  await create(buddy+'.5.11.0.stub/'+script)
  await mkdir(join(base,buddy,'5.12.0'),{recursive:true})
  const dsh = await create('.local/bin/dsh.exe')
  const find = (name,vars=env) => clientProgram(runtime,name,'pkg/bin.js',vars)
  assert.deepEqual(find('codex'),[codex])
  assert.deepEqual(find('codebuddy'),[nodePath(runtime),code])
  assert.deepEqual(find('dsh'),[dsh])
  const npm = await create('npm/node_modules/pkg/bin.js')
  assert.deepEqual(find('dsh',{npm_config_prefix:dirname(dirname(dirname(npm)))}),[nodePath(runtime),npm])
  const path = await create('bin/codex.exe')
  assert.deepEqual(find('codex',{Path:'"'+dirname(path)+'"'}),[path])
  for (const value of [base, await create('codex.cmd'), await create('codex.ps1'), './codex.exe'])
    assert.equal(find('codex',{...env,ASCEND_CODEX_PATH:value}),null)
  const shim = await create('workspace/node_modules/.bin/codex.exe')
  assert.equal(find('codex',{Path:dirname(shim)}),null)
} finally {
  await rm(base,{recursive:true,force:true})
}
console.log('PASS versioned Windows clients, npm prefix and shell boundaries')

for (const q of ['今天天气','上海明天要带伞吗','Will it rain in London?', '北京天气预报', '天气怎么样？', 'Weather in Tokyo']) assert.ok(weatherIntent(q))
for (const q of ['写一个天气应用','不要联网，讲讲天气','explain weather patterns','天气 API', '天气预报用英语怎么说？',
  'How do you say weather in Chinese?', '我喜欢这种天气。','今天天气真好','What is a weather forecast?', '天气预报是什么意思？'])
  assert.ok(!weatherIntent(q),q)
const history=[{role:'user',text:'今天天气'},{role:'assistant',text:'请问是哪个城市？'}]
assert.ok(weatherIntent('上海',history))
for (const q of ['算了谢谢','不用了','换个话题','讲个笑话','never mind','no thanks','今天天气用英语怎么说'])
  assert.ok(!weatherIntent(q,history),q)
assert.ok(!weatherIntent('上海',[history[0],{...history[1],localOnly:true}]))
const requests=[], permissions=[]
const opts={signal:new AbortController().signal,ask:async a=>{permissions.push(a);return true}}
const mock=async(url,options)=>{
  requests.push(url)
  assert.equal(options.credentials,'omit')
  assert.equal(options.redirect,'error')
  return Response.json(requests.length===1 ?
    {results:[{name:'上海',latitude:31.2,longitude:121.4,country:'中国'}]} :
    {timezone:'Asia/Shanghai',current:{time:'2026-01-01T12:00',weather_code:61,temperature_2m:0},
      daily:{time:['2026-01-01'],temperature_2m_min:[-2],precipitation_probability_max:[0]}})
}
const actual=await getWeather('上海市',opts,mock)
assert.equal(permissions.length,1)
assert.match(permissions[0].detail,/上海/)
assert.deepEqual(requests.map(r=>r.host),['geocoding-api.open-meteo.com','api.open-meteo.com'])
assert.equal(requests[0].searchParams.get('name'),'上海')
assert.equal(requests[1].searchParams.get('latitude'),'31.2')
assert.equal(actual.temperatureC,0)
assert.equal(actual.conditions,'rain')
assert.equal(actual.forecast[0].minC,-2)
assert.equal(actual.forecast[0].rainOrSnowPercent,0)
await assert.rejects(getWeather('Shanghai',{...opts,ask:async()=>false},mock),/declined/)
await assert.rejects(getWeather('Shanghai',{...opts,signal:AbortSignal.abort()},mock),/abort/i)
await assert.rejects(getWeather('https://invalid.test',opts,mock),/city name/)
assert.equal(requests.length,2)
await assert.rejects(getWeather('Shanghai',opts,async()=>Response.json({})),/not found/)
await assert.rejects(getWeather('Shanghai',opts,async()=>new Response('',{status:429})),/429/)
await assert.rejects(getWeather('Shanghai',opts,async()=>new Response('x'.repeat(65537))),/too large/)
console.log('PASS weather routing, consent, cancellation, service errors and bounded responses')
