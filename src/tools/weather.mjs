const offline = /(?:不要|不用|别|禁止|无需)\s*(?:上网|联网|搜索|查询|查)|离线|\b(?:offline|without (?:internet|search)|do not browse)\b/i
const other = /https?:\/\/|浏览器|教程|原理|解释|代码|网页|翻译|怎么(?:说|写|读|拼|翻)|(?:英语|英文|中文|日语|法语)|什么意思|是什么(?:意思)?|定义|词汇|造句|写一|创作|文件|应用|接口|项目|程序|开发|制作|生成|实现|设计|\b(?:api|app|website|code|translate|explain|write|build|browser|meaning|pronounce|spell|define|how (?:do|to) (?:you )?say|in (?:english|chinese))\b/i
const topic = /天气|气温|气象预报|降雨概率|下[雨雪]|带伞|\b(?:weather|forecast|temperature outside|rain|snow)\b/i
const query = /查[询一下查看]|预报一下|怎么样|如何|多少度|会下[雨雪]|要带伞|下[雨雪]吗|气温多少|天气.*[吗呢]$|\b(?:today|tomorrow|tonight|current|this week|check|will it|what(?:'s| is) the weather|how(?:'s| is) the weather|(?:weather|forecast) (?:in|for|at))\b/i
const shortRequest = /^(?:[\p{Script=Han}]{0,10}(?:天气(?:预报)?|气温|降雨概率)|(?:[\p{Script=Latin} .'-]+ )?weather(?: forecast)?)$/iu
const statement = /喜欢|讨厌|这种|好天气|赞美|形容|关于|讨论|描写|这句话|这个词|含义|意思|\b(?:love|hate|like the|about|describe|what is a|means?)\b/i

function liveRequest(q) {
  return topic.test(q) && !other.test(q) && !offline.test(q) && !statement.test(q) &&
    (query.test(q) || shortRequest.test(q))
}

// Only a short answer to a specific pending city question can continue it.
// Don't route a new topic, translation or cancellation into the forecast flow.
const changeTopic = /算了|谢谢|不用|不查|不必|不需要|取消|停[止下]|换个|别[了查]|再见|你好|讲个|请|帮我|什么|怎么|为什么|今天|明天|后天|好的|不想|再说|聊聊|\b(?:cancel|stop|thanks?|thank you|never ?mind|no|skip|instead|hello|bye|tell|what|why|how|please|tomorrow|today)\b/i
const cityReply = /^(?:[\p{Script=Han}]{2,7}|[\p{Script=Latin}][\p{Script=Latin}.'-]+(?: [\p{Script=Latin}.'-]+){0,3})$/u
export function weatherIntent(text, history = []) {
  const q = text.trim().replace(/[？?。!！.]+$/u,'').trim()
  if (!q || q.length > 160 || offline.test(q) || other.test(q)) return false
  if (liveRequest(q)) return true
  if (q.length > 48 || changeTopic.test(q) || !cityReply.test(q)) return false
  const previous = history.at(-2), reply = history.at(-1)
  return reply?.role === 'assistant' && (!reply.state || reply.state === 'completed') &&
    previous?.role === 'user' && !previous.localOnly && !previous.privateContext &&
    !reply.localOnly && !reply.privateContext && liveRequest(previous.text.replace(/[？?。!！.]+$/u,'')) &&
    /(?:哪[个座]?(?:城市|地区|地方)|请.*(?:城市|地点|地区|位置)|哪[里儿]|which (?:city|location)|what city)/i.test(reply.text)
}

const conditions = new Map([
  [[0], 'clear'], [[1,2], 'partly cloudy'], [[3], 'overcast'], [[45,48], 'fog'],
  [[51,53,55], 'drizzle'], [[56,57], 'freezing drizzle'], [[61,63,65], 'rain'],
  [[66,67], 'freezing rain'], [[71,73,75,77], 'snow'], [[80,81,82], 'rain showers'],
  [[85,86], 'snow showers'], [[95,96,99], 'thunderstorm'],
].flatMap(([codes,label]) => codes.map(code => [code,label])))

async function json(url, signal, request) {
  const response = await request(url, {signal, redirect:'error', credentials:'omit'})
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('Weather service returned HTTP ' + response.status)
  }
  let text = '', bytes = 0
  const decoder = new TextDecoder()
  for await (const part of response.body) {
    if ((bytes += part.byteLength) > 65536) throw Error('Weather response too large')
    text += decoder.decode(part,{stream:true})
  }
  return JSON.parse(text + decoder.decode())
}

export async function getWeather(city, {ask, signal}, request = fetch) {
  if (typeof city !== 'string' || !/^[\p{L}][\p{L}\p{M} .'-]{0,62}$/u.test(city.trim()))
    throw Error('Specify a city name only.')
  const name = city.trim().replace(/(?<=[\u3400-\u9fff]{2})市$/u,'')
  signal.throwIfAborted()
  if (!await ask({title:'联网查询天气', detail:'Open-Meteo · ' + name +
    '\ngeocoding-api.open-meteo.com → api.open-meteo.com'}))
    throw Error('Weather lookup declined. Do not try another provider.')
  signal.throwIfAborted()
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(12000)])
  const search = new URL('https://geocoding-api.open-meteo.com/v1/search')
  search.search = new URLSearchParams({name, count:'1', language:/\p{Script=Han}/u.test(name)?'zh':'en'})
  const location = (await json(search,timeout,request)).results?.[0]
  if (!location) throw Error('City not found. Ask for a different city name or spelling.')
  const {latitude, longitude} = location
  if (![latitude,longitude].every(Number.isFinite) || Math.abs(latitude)>90 || Math.abs(longitude)>180)
    throw Error('Invalid weather location')
  const forecast = new URL('https://api.open-meteo.com/v1/forecast')
  forecast.search = new URLSearchParams({
    latitude, longitude, timezone:'auto', forecast_days:'7',
    current:'temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m',
    daily:'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  })
  const {current, daily, timezone} = await json(forecast,timeout,request)
  if (!Number.isFinite(current?.temperature_2m) || !current.time || !Array.isArray(daily?.time))
    throw Error('Incomplete weather data')
  return {
    source:'https://open-meteo.com/', place:[location.name, location.admin1, location.country]
      .filter((value,i,all)=>value && all.indexOf(value)===i).join(', '),
    timezone, localTime:current.time, temperatureC:current.temperature_2m,
    conditions:conditions.get(current.weather_code), humidityPercent:current.relative_humidity_2m,
    windKmh:current.wind_speed_10m,
    forecast:daily.time.slice(0,7).map((date,i)=>({
      date, conditions:conditions.get(daily.weather_code?.[i]),
      minC:daily.temperature_2m_min?.[i], maxC:daily.temperature_2m_max?.[i],
      rainOrSnowPercent:daily.precipitation_probability_max?.[i],
    })),
  }
}
