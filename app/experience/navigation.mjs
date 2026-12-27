// https://lbs.amap.com/api/uri-api/guide/travel/route
// Always send two explicit GCJ-02 points. Never fall back to automatic positioning.
const transportOf=data=>data?.route?.transport??data?.transport??data?.draft?.transport??'walk'
export const cycling=data=>['bike','shared'].includes(transportOf(data))
export const transit=data=>transportOf(data)==='transit'

// Execution timestamps are Unix milliseconds. A planned clock value is in
// seconds from midnight and must never be substituted for an execution time.
const recorded=ms=>Number.isSafeInteger(ms)&&ms>=0&&ms<=8640000000000000-28800000
export function beijingStamp(ms){
  return recorded(ms)?new Date(ms+28800000).toISOString().slice(0,19).replace('T',' '):''
}
export const beijingClock=ms=>beijingStamp(ms).slice(11)
export function elapsedText(startMs,endMs){
  if(!recorded(startMs)||!recorded(endMs)||endMs<startMs)return ''
  const seconds=Math.floor((endMs-startMs)/1000)
  const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds/60)%60
  return [hours?hours+' 小时':'',minutes?minutes+' 分':'',seconds%60||!seconds?seconds%60+' 秒':''].filter(Boolean).join(' ')
}
export function confirmedCount(j){
  if(!j||!Number.isInteger(j.stopCount)||j.stopCount<1)return null
  // The current target can still be unvisited at the time of an early stop.
  const n=j.arrivedCount??(j.state==='ARRIVED'?j.station:j.state==='WALKING'?j.station-1:
    j.state==='FINISHED'?j.stopCount:j.state==='CONFIRMED'?0:null)
  return Number.isInteger(n)&&n>=0&&n<=j.stopCount?n:null
}
export function timingFacts(j,now){
  const inProgress=['WALKING','ARRIVED'].includes(j?.state)
  if(!inProgress&&!['FINISHED','EARLY','ENDED_EARLY'].includes(j?.state))return null
  const end=inProgress?now:j.endedAt
  const count=confirmedCount(j)
  const elapsed=elapsedText(j.startedAt,end)
  return {inProgress,count,elapsed,start:beijingStamp(j.startedAt),end:beijingStamp(end),
    clock:beijingClock(end),progress:count==null?'未记录':count+' / '+j.stopCount+' 站'}
}

// Real elapsed time includes pauses. Do not infer distance or motion from
// station buttons. The clock stops only on an accepted terminal action.
export function renderTripClock(parent,j){
  const first=timingFacts(j,Date.now())
  if(!first)return
  const add=(root,tag,text,cls='')=>{
    const el=document.createElement(tag)
    el.className=cls;el.textContent=text;root.append(el)
    return el
  }
  const section=add(parent,'section','','trip-clock')
  section.dataset.testid='trip-clock'
  const grid=add(section,'div','','trip-clock-grid')
  function item(title,key){
    const column=add(grid,'div','')
    add(column,'small',title)
    const value=add(column,'strong','')
    value.dataset.testid=key
    return value
  }
  item('手动确认到达','progress-count').textContent=first.progress
  const elapsed=item(first.inProgress?'已用时':'实际用时','elapsed-time')
  elapsed.textContent=first.elapsed||'无法计时'
  if(!first.inProgress){
    item('结束时间','receipt-time').textContent=first.clock||'未记录'
    const crossDay=first.start.slice(0,10)!==first.end.slice(0,10)
    const start=crossDay?first.start:first.start.slice(11)
    const note=(!first.elapsed?'请核对时间记录':(j.simulated?'演示计时':'开始计时')+' '+start)+
      (crossDay&&first.end?' · '+first.end.slice(0,10):'')+' · 含途中停留和等待'
    add(section,'small',note,'clock-note')
    return
  }
  grid.classList.add('in-progress')
  const timer=setInterval(()=>{
    if(!section.isConnected){clearInterval(timer);return}
    if(!document.hidden)elapsed.textContent=elapsedText(j.startedAt,Date.now())||'无法计时'
  },1000)
  return ()=>clearInterval(timer)
}
export function hasTransitService(route){
 if(!transit(route))return true
 if(route.simulated!==false||!Array.isArray(route.legs))return false
 let service=false
 for(const leg of route.legs){
  if(!Array.isArray(leg?.parts)||!leg.parts.length||leg.parts.length>64)return false
  let ride=false
  for(const part of leg.parts){
   if(!Array.isArray(part?.path)||part.path.length<2||part.path.length>10000||
      !part.path.every(pt=>Array.isArray(pt)&&pt.length===2&&pt.every(Number.isFinite)))return false
   if(part.mode==='transit'){
    if(!part.line||!part.fromStop||!part.toStop)return false
    ride=service=true
   }else if(part.mode!=='walk')return false
  }
  if(!ride&&!leg.accessOnly||ride&&leg.accessOnly)return false
 }
 return service
}
export const walkOnly=data=>[data?.transport,data?.route?.transport,data?.draft?.transport].every(v=>v==null||v==='walk')
// Old shared plans retain their transport ID and tickets. New choices use bike.
const choices=[['walk','步行'],['bike','骑行'],['transit','公交·地铁']]
export function travelChoices(draft){
 const current=cycling(draft)?'bike':draft.transport
 return choices.map(([mode,title])=>[mode,title,mode===current])
}
export const travelMode=data=>cycling(data)?'骑行':transit(data)?'公交·地铁 + 步行接驳':transportOf(data)==='walk'?'步行':'出行'
export const travelVerb=data=>transit(data)?'公交接驳':cycling(data)?'骑行':'步行'
export const transitNotice='时刻均为预计，已计入候车时间。请现场确认班次、换乘和票价。'
export function travelLabel(data){
 const reserve=data?.route?.reserveMinutes??data?.reserveMinutes??data?.draft?.reserveMinutes
 return travelMode(data)+(cycling(data)&&Number.isInteger(reserve)?' · 全程预留 '+reserve+' 分钟':'')
}
export const cycleNotice='不查询车辆库存，不核实停车或还车资格。请自行确认沿途能否通行和停车。'
const budget=new WeakMap()
export const rideReserveDefault=5
const rideReserves=new WeakMap()
export function switchTravel(draft,transport,prior=null){
 if(cycling(draft)&&Number.isInteger(draft.reserveMinutes))rideReserves.set(draft,draft.reserveMinutes)
 if(!cycling(draft))prior=draft.maxWalk
 if(!transit(draft)&&transport==='transit'){
  budget.set(draft,{maxSpend:draft.maxSpend,avoidPaid:draft.avoidPaid})
  draft.maxSpend=null
  draft.avoidPaid=false
 }else if(transit(draft)&&transport!=='transit'&&budget.has(draft)){
  Object.assign(draft,budget.get(draft))
  budget.delete(draft)
 }
 draft.transport=transport
 draft.reserveMinutes=cycling(draft)?(rideReserves.get(draft)??rideReserveDefault):0
 draft.maxWalk=cycling(draft)?null:prior
 return prior
}
export function reserveError(draft){
 if(!cycling(draft))return ''
 const n=draft.reserveMinutes
 if(!Number.isInteger(n)||n<0||n>60)return '请填写全程预留时间，限 0–60 分钟的整数。'
 return n<draft.minutes?'':'预留时间必须少于本次可用的 '+draft.minutes+' 分钟。'
}
export function movement(data){
 const minutes=s=>Math.ceil(s/60)+' 分'
 if(transit(data))return '乘车（含候车）'+data.transitMeters+' 米 · '+minutes(data.transitSeconds)+'，步行 '+data.walkMeters+' 米 · '+minutes(data.walk)
 if(!cycling(data))return '步行 '+minutes(data.walk)
 return '骑行 '+data.rideMeters+' 米 · '+minutes(data.ride)+'，步行 '+data.walkMeters+' 米 · '+minutes(data.walk)
}
export function segment(leg,route){
 if(transit(route))return (leg.accessOnly?'全段步行':'公交接驳')+' '+leg.meters+' 米 · 预计 '+Math.ceil(leg.seconds/60)+' 分'
 const label=leg.transport==='walk'?'步行':travelVerb(route)
 const walking=label==='骑行'&&(leg.walkMeters||leg.walkSeconds)?
  '（含步行 '+leg.walkMeters+' 米 · '+Math.ceil(leg.walkSeconds/60)+' 分）':''
 return label+' '+leg.meters+' 米 · '+Math.ceil(leg.seconds/60)+' 分'+walking
}
export function transitParts(root,leg){
 if(!leg?.parts?.length)return
 const list=document.createElement('div')
 list.className='transit-parts'
 list.dataset.testid='transit-parts'
 let boarded=false
 for(const part of leg.parts){
  const row=document.createElement('div')
  row.dataset.mode=part.mode
  if(part.mode==='walk'){
   row.textContent='步行接驳 · '+part.meters+' 米'
  }else{
   row.textContent=(boarded?'换乘':'上车')+' · '+part.fromStop+' → '+part.toStop+' 下车'
   const line=document.createElement('strong')
   line.textContent=part.line
   row.append(line)
   boarded=true
  }
  const steps=part.steps?.map(step=>step.instruction).filter(Boolean)
  if(steps?.length){
   const details=document.createElement('details')
   const summary=document.createElement('summary')
   summary.textContent=part.mode==='walk'?'步行指引':'乘车指引'
   details.append(summary)
   for(const instruction of steps){
    const step=document.createElement('div')
    step.textContent=instruction
    details.append(step)
   }
   row.append(details)
  }
  list.append(row)
 }
 root.append(list)
}
const point = value => Number.isFinite(value?.lng) && Number.isFinite(value?.lat)
  && value.lng >= 115 && value.lng <= 118 && value.lat >= 39 && value.lat <= 42

export function stationLabel(timeline,i) {
  if (!i) return '起'
  const start = timeline[0], end = timeline[i]
  const back = i === timeline.length-1 && (end.id === start.id ||
    (point(start) && end.lng === start.lng && end.lat === start.lat))
  return back ? '终' : String(i)
}

// The 340 x 182 diagram uses 11-unit badges with a 1-unit border. Keep
// each badge near its endpoint and leave every checked path unchanged.
export function diagramBadges(anchors) {
  const placed = []
  for (const [x,y] of anchors) {
    let pick, best = Infinity
    for (let dy = -156; dy <= 156; dy += 26) {
      for (let dx = -312; dx <= 312; dx += 26) {
        const a = x+dx, b = y+dy, d = dx*dx+dy*dy+Math.abs(dy)/200
        if (d >= best || a < 12 || b < 12 || a > 328 || b > 170) continue
        if (placed.some(([u,v]) => Math.hypot(a-u,b-v) < 25)) continue
        pick = [a,b]
        best = d
      }
    }
    placed.push(pick || [x,y])
  }
  return placed
}

export function canNavigate(capabilities, journey, now = Date.now()) {
  if(!walkOnly(journey))return false
  const {route, station} = journey || {}
  if (capabilities?.mode !== 'live' || capabilities.navigation !== true
    || !Number.isFinite(capabilities.until) || now >= capabilities.until
    || journey?.simulated !== false || journey.canNavigate !== true || journey.state !== 'WALKING'
    || !Number.isFinite(journey.expiresAt) || now >= journey.expiresAt
    || route?.checked !== true || route.feasible !== true || route.simulated !== false || route.validation !== 'amap_checked'
    || !Number.isInteger(station) || station < 1 || !Array.isArray(route.timeline)
    || station >= route.timeline.length || route.legs?.length !== route.timeline.length - 1
    || journey.stopCount !== route.legs.length) return false
  const start = route.timeline[station - 1], end = route.timeline[station], leg = route.legs[station - 1]
  return Boolean(point(start) && point(end) && leg?.from && leg.to
    && leg.from === start.id && leg.to === end.id && Array.isArray(leg.path) && leg.path.length >= 2
    && leg.path.every(p => Array.isArray(p) && p.length === 2 && point({lng:p[0],lat:p[1]})))
}

export function openNavigation(event, capabilities, journey, native = true) {
  if (!canNavigate(capabilities, journey) || typeof MouseEvent === 'undefined' || !(event instanceof MouseEvent)
    || event.isTrusted !== true || event.type !== 'click'
    || navigator.userActivation?.isActive !== true) return false
  const {route, station} = journey
  const coords = p => {
    const name = typeof p.name === 'string' ? Array.from(p.name.replace(/,/g,'，')
      .replace(/[\u0000-\u001f\u007f]/g,' ').trim()).slice(0,100).join('') : ''
    return p.lng.toFixed(6) + ',' + p.lat.toFixed(6) + (name ? ','+name : '')
  }
  const uri = new URL('https://uri.amap.com/navigation')
  uri.search = new URLSearchParams({
    from: coords(route.timeline[station - 1]), to: coords(route.timeline[station]),
    mode: 'walk', src: 'citywalk', callnative: native ? '1' : '0',
  }).toString()
  if (typeof window.cwNavigate === 'function') {
    return Promise.resolve(window.cwNavigate(uri.href)).then(ok => ok === true, () => false)
  }
  window.open(uri.href, '_blank', 'noopener,noreferrer')
  return true
}
