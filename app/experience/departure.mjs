// Local presentation only. The server owns the deadlines and never extends them on edits.
const minute=60_000
const beijing=ms=>new Date(ms+480*minute).toISOString()
const label=ms=>beijing(ms).slice(5,16).replace('T',' ')

// Only the preview needs a future minute. The server stamps the final journey.
export function departurePolicy({mode,date,depart},instant,now=Date.now()){
  const rolling=mode==='quick'&&instant===true
  const deadline=rolling?Infinity:Date.parse(date+'T'+depart+':00+08:00')
  return {rolling,deadline,expired:!(deadline>now)}
}
export function quickDeparture(now=Date.now()){
  const local=beijing(Math.ceil((now+30000)/minute)*minute)
  return {date:local.slice(0,10),depart:local.slice(11,16)}
}
export function durationRepair(draft,issue){
  const {overSeconds:over,totalSeconds:total}=issue??{}
  if(![over,total].every(n=>Number.isSafeInteger(n)&&n>0)||total<over)return null
  const seconds=t=>{
    const [h,m]=t.slice(-5).split(':').map(Number)
    return (t.startsWith('+1 ')?86400:0)+h*3600+m*60
  }
  const deadline=!!draft.latest&&(total-over<draft.minutes*60||seconds(draft.latest)<seconds(draft.depart)+total)
  return {over:Math.ceil(over/60),minutes:Math.ceil(total/60),deadline}
}

export function nextDeparture(now=Date.now()){
  const local=beijing(now+5*minute)
  return {date:local.slice(0,10),depart:local.slice(11,16)}
}

function routeDeadline(app,now){
  const cap=app.capabilities
  const duration=Number.isSafeInteger(cap?.walkMs)&&cap.walkMs>0?cap.walkMs:120*minute
  return Math.min(app.expiresAt??Infinity,cap?.until??Infinity,cap?.mode==='live'?now+duration:Infinity)
}
export function previewOnly(draft,app,now=Date.now(),route,instant=false){
  if(app.capabilities?.mode!=='live')return false
  const {rolling,deadline}=departurePolicy(draft,instant,now)
  const duration=app.capabilities.continuous&&Number.isFinite(route?.total)?route.total*1000:0
  return (rolling?now:deadline)+duration>=routeDeadline(app,now)
}

export function departureNotice(draft,app,route,now=Date.now(),instant=false){
  const {date,depart}=draft
  const {rolling,deadline}=departurePolicy(draft,instant,now)
  const start=rolling?now:deadline
  if(!Number.isFinite(start)||!rolling&&beijing(start).slice(0,16)!==date+'T'+depart)
    return '请填写有效的北京日期和出发时间。'
  if(app.capabilities?.mode==='live'&&app.capabilities.enabled===false)
    return '本次授权已停止，临时路线不可用。'
  const until=routeDeadline(app,now)
  const confirmBy=Math.min(until,app.ref?.expires??Infinity)
  if(confirmBy<=now)return '本次规划已到期，请重新规划。'
  if(!rolling&&start<=now)return '所选出发时间已过，请调整日期或时刻。'
  if(!Number.isFinite(until))return '路线仅在本次会话内临时保留，无法跨会话保存。'
  const confirmation=app.ref?.expires?'请在 '+label(confirmBy)+' 前确认。':''
  const limit=confirmation+'临时路线最晚保留至北京时间 '+label(until)+'。'
  if(start>=until)return (app.ref?.expires?'当前结果可查看至北京时间 '+label(confirmBy)+'。':'')+
    '本次可用时段最晚到北京时间 '+label(until)+'，路线仅供预览，无法跨会话保存。出发前请重新核验。'
  if(Number.isFinite(route?.total)&&start+route.total*1000>=until)
    return limit+'预计结束时间超出可用范围，请缩短行程或临近出发时重新核验。'
  return limit+'服务重启后需重新规划。'
}
