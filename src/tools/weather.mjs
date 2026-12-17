const weather = /天气|气温|气象预报|(?:会|要|在|是否|今天|明天)下[雨雪]|降雨概率|要带伞|\b(?:weather|temperature outside|will it (?:rain|snow))\b/i
const offline = /(?:不要|不用|别|禁止|无需)\s*(?:上网|联网|搜索)|离线|\b(?:offline|without (?:internet|search)|do not browse)\b/i
const other = /https?:\/\/|浏览器|教程|原理|解释|代码|网页|翻译|写一|创作|文件|应用|接口|项目|程序|(?:开发|制作|生成|实现|设计)|\b(?:api|app|website|code|translate|explain|write|build|browser)\b/i

// Only the latest complete turn can supply a missing weather intent, e.g.
// "今天天气怎么样" -> "上海". A location must still be approved before use.
export function weatherIntent(text, history = []) {
  const q = text.trim()
  if (q.length > 160 || offline.test(q) || other.test(q)) return false
  if (weather.test(q)) return true
  const previous = history.at(-2), reply = history.at(-1)
  return reply?.role === 'assistant' && (!reply.state || reply.state === 'completed') &&
    previous?.role === 'user' && !previous.localOnly && !previous.privateContext &&
    !reply.localOnly && !reply.privateContext && weather.test(previous.text) &&
    !offline.test(previous.text) && !other.test(previous.text) &&
    /^(?:[\p{L} .'-]{2,40}|明天|后天|今天)[？?。!！]?$/u.test(q) &&
    /城市|地点|地区|位置|哪[里儿]|which (?:city|location)|what city/i.test(reply.text)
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
