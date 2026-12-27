import {QUICK_WALK_LIMIT} from './walk-budget.mjs'
// V9.3 pure planner. mock_reference uses the original strict evidence and
// timing checks with synthetic input. Only the caller may spend quota.
import {pointDistanceMeters} from './protocol.mjs'
import {coverage,diversePool,diyFeatures,qualityBonus,themeEvidence} from './preference.mjs'
import {rankDistance} from './guide-evidence.mjs'
import {chooseDiyOptions,compareDiy,diyRank} from './diy-score.mjs'
export {chooseDiyOptions}
import {quickReserve} from './validate.mjs'
import {validQuickMinutes,quickDurationHint,quickProfile,TRANSIT_HINT_METERS} from './client.mjs'
const DAY=86400, RESERVE=90, WIDTH=32, MAX_STOPS=4
const TAGS=['history','water','quiet','market','craft','garden']
const LABEL={history:'历史',water:'滨水',quiet:'安静',market:'市井',craft:'手作',garden:'园林'}
const empty=v=>v===null||v===undefined||v===''
const textOrder=(a,b)=>a<b?-1:a>b?1:0
const validNumber=n=>Number.isFinite(n)&&n>=0
const fail=(code,message,details)=>{throw Object.assign(new Error(message),{code},details)}
// The provider's elapsed seconds already include access walking and waits.
// Only an independently verified service section can confirm a transit trip.
export function transitTotals(travel,meters,walk,walkMeters,services){
  if(!(services>0&&travel>walk&&meters>walkMeters))fail('NO_TRANSIT','本次没有核实到公交或地铁乘车段，仅有接驳步行。')
  return {transitSeconds:travel-walk,transitMeters:meters-walkMeters}
}
export function travelBudget(duration,reserve,travel=0,stay=0,wait=0){
  return duration-RESERVE-reserve-travel-stay-wait
}
export function checkWalkLimit(limit,walkMeters){
  if(!Number.isSafeInteger(walkMeters)||walkMeters<0)fail('LEG','无法核对步行距离。')
  if(!empty(limit)&&walkMeters>limit)fail('WALK_LIMIT','已核验路段比步行上限多 '+(walkMeters-limit)+' 米。',{overMeters:walkMeters-limit})
}
function clock(v, fallback=null) {
  if(empty(v)) return fallback
  const m=/^(\+1 )?([01]\d|2[0-3]):([0-5]\d)$/.exec(v)
  if(!m)fail('TIME_FORMAT','请按小时和分钟填写时间，次日时刻加前缀 +1。')
  return (m[1]?DAY:0)+Number(m[2])*3600+Number(m[3])*60
}
function openingTime(v){
  if(v==='24:00')return DAY
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)?clock(v):null
}

// Interpret only unambiguous, complete ranges. Date-limited coverage must never
// be stretched to the next day. Repetition is reserved for the synthetic town.
function windows(p, outside, draft, strict, reference=false){
  const hours=outside&&(reference||p.outsideOpen!==undefined)?p.outsideOpen:p.open
  const admission=outside?null:p.lastEntry
  const last=empty(admission)?null:openingTime(admission)
  if(typeof hours!=='string'||!hours.trim()||(!empty(admission)&&last===null))return null
  if(strict&&(!p.openDate||(outside&&!p.outsideOpen)))return null
  if(p.openDate&&p.openDate!==draft.date)return null
  if(strict&&!reference&&!outside&&p.kind==='culture'&&last===null)return null
  if(!p.openDate&&last===null&&hours==='00:00-24:00')return [{start:0,last:DAY*2,close:DAY*2}]
  const out=[]
  for(const interval of hours.trim().split(/\s+/)){
    const pair=interval.split('-')
    if(pair.length!==2)return null
    const a=openingTime(pair[0]), b=openingTime(pair[1])
    if(a===null||a===DAY||b===null||a===b)return null
    const close=b+(b<a?DAY:0)
    const cutoff=last===null?close:last+(b<a&&last<a?DAY:0)
    const nextDay=[draft.latest,...draft.activities.flatMap(act=>[act.from,act.to])].some(x=>typeof x==='string'&&x.startsWith('+1 '))
    const offsets=p.openDate?[0]:nextDay?[-DAY,0,DAY]:[-DAY,0]
    for(const d of offsets)out.push({start:a+d,close:close+d,last:cutoff+d})
  }
  return out.sort((x,y)=>x.start-y.start)
}
// Use the very same dated ranges and admission cutoffs when considering
// indoor category candidates, before any walking requests are made.
export function indoorWindows(p,draft){
  return windows(p,false,draft,true,true)
}
function slot(ctx,activity,p,arrival,issues){
  if(ctx.reference&&(p.inaccessible===true||p.closed===true||activity.visit==='inside'&&p.closedToday&&p.openDate===ctx.draft.date))fail('CLOSED',p.name+' 与已知通行或开放条件冲突。')
  const earliest=clock(activity.from,0), deadline=clock(activity.to,Infinity)
  const start=Math.max(arrival,earliest), duration=activity.stay*60
  if(start+duration>deadline)fail('WINDOW',p.name+' 的停留超出你指定的时段。')
  if(activity.visit==='pass'&&!ctx.integrated&&(!ctx.strict||ctx.quick))return start
  if(activity.visit==='unknown')issues.add(p.name+' 尚未确认入内或外观。')
  const key=activity.visit+'|'+p.id
  if(!ctx.windows.has(key)){
    const place=activity.visit==='pass'?{...p,outsideOpen:p.passOpen}:p
    ctx.windows.set(key,windows(place,activity.visit==='outside'||activity.visit==='pass',ctx.draft,ctx.strict,ctx.reference))
  }
  const spans=ctx.windows.get(key)
  if(!spans){
    issues.add(p.name+(ctx.reference&&activity.visit==='outside'?' 的公众站位、可见性及通行时段未知。':' 的开放时段或最晚入场资料待核。'))
    return start
  }
  for(const w of spans){
    if(w.start>ctx.deadline)break
    const begin=Math.max(start,w.start)
    if(begin<=w.last&&begin<w.close&&begin+duration<=Math.min(w.close,deadline))return begin
  }
  fail('WINDOW',p.name+' 抵达后无法在有效开放时段和入场限制内完成停留。')
}

function context({draft:d,points,environment,weights={},costs,integrated=false,waitThreshold=60,reference=false,preference=null,departSecond=0}){
  const strict=environment==='mock_reference'||environment==='amap_live', quick=d.mode==='quick'
  if(!strict&&environment!=='synthetic_demo')fail('ENVIRONMENT','研究数据不能进入推荐。')
  if(!quick&&d.mode!=='itinerary')fail('MODE','请确认行程模式。')
  if(!quick&&d.transport!=='walk')fail('TRANSPORT','本轮仅支持步行。已保留原交通要求。')
  if(!['return','fixed','free'].includes(d.endMode))fail('END_MODE','请选择结束方式。')
  if(!/^\d{4}-\d\d-\d\d$/.test(d.date)||!Number.isFinite(Date.parse(d.date))||
    new Date(d.date).toISOString().slice(0,10)!==d.date)fail('DATE','请确认有效的出发日期。')
  const minute=clock(d.depart)
  if(minute===null||minute>=DAY||!Number.isInteger(departSecond)||departSecond<0||departSecond>=60)
    fail('TIME_FORMAT','请确认当天出发时间。')
  // Only the server-side confirmation path supplies seconds. The public
  // form and saved conditions still have their original HH:mm contract.
  const depart=minute+departSecond
  if(quick&&!validQuickMinutes(d.minutes))fail('TIME_LIMIT',quickDurationHint)
  const reserve=quick?quickReserve(d)*60:0
  const activityLimit=quick?d.minutes*60:(d.durationMinutes??1440)*60
  const deadline=Math.min(depart+activityLimit,clock(d.latest,Infinity))
  const earliest=clock(d.earliest,0), target=clock(d.target)
  if(deadline-RESERVE<Math.max(earliest,depart+reserve))fail('TIME_LIMIT',reserve?
    '起止时间与骑行预留和 90 秒机动时间冲突，请确认截止时间和跨日标记。':'起止时间与 90 秒预留冲突，请确认截止时间和跨日标记。')
  if([d.maxSpend,d.maxWalk].some(v=>!empty(v)&&!validNumber(v)))fail('LIMIT','请检查消费和步行上限。')
  if(!Array.isArray(points)||points.length>100)fail('PLACE','候选地点数量超出首轮处理范围。')
  const byId=new Map(points.map(p=>[p.id,p]))
  if(byId.size!==points.length)fail('PLACE','地点标识重复，请重新匹配。')
  const end=d.endMode==='return'?d.start:d.endMode==='fixed'?d.end:null
  if(!byId.has(d.start)||(d.endMode!=='free'&&!byId.has(end)))fail('PLACE','请先确认起点和终点。')
  if(!Array.isArray(d.activities)||d.activities.length>MAX_STOPS)fail('ACTIVITY_LIMIT','一次最多安排四项活动，请自行调整后确认。')
  const ids=new Set()
  for(const a of d.activities){
    if(!a.id||ids.has(a.id))fail('ACTIVITY_ID','活动编号重复或为空。')
    ids.add(a.id)
    if(!byId.has(a.place))fail('PLACE','活动地点未选定，请先消除同名歧义。')
    if(!Number.isInteger(a.stay)||a.stay<0||a.stay>1440||
       !['inside','outside','pass','unknown'].includes(a.visit)||typeof a.required!=='boolean'||
       (a.visit!=='pass'&&a.stay===0))fail('ACTIVITY','需确认活动、访问方式和停留分钟数。')
    if(clock(a.from,0)>clock(a.to,Infinity))fail('WINDOW','活动时间倒置。若跨午夜，请显式标明次日。')
  }
  const eligible=p=>p.id!==d.start&&p.id!==end&&
    (['culture','leisure'].includes(p.kind)||reference&&p.referenceCandidate===true&&p.features?.includes('food'))&&
    (!strict||p.approved===true||reference&&p.referenceCandidate===true)
  const scores=new Map(),history=new Map()
  for(const p of points){
    if(!eligible(p))continue
    let sum=0,match=0,theme=0
    for(const tag of TAGS){
      const strength=p.tags?.[tag]
      if(!(strength>0&&strength<=1&&Number.isFinite(strength)))continue
      if(tag===d.theme)theme=strength
      match+=strength*(weights[tag]??0);sum+=strength
    }
    if(quick&&preference){
      const learned=sum?Math.max(-1,Math.min(1,match/sum)):0
      const {score}=coverage(preference,[p])
      if(!score&&!d.activities.some(a=>a.place===p.id))continue
      scores.set(p.id,score)
      history.set(p.id,learned)
    }else scores.set(p.id,Math.max(1,Math.round(5000+2600*theme+4800*(sum?match/sum:0)))+(quick?qualityBonus(p):0))
  }
  if((strict||d.transport!=='walk')&&costs)fail('COST_SOURCE','逐段核验模式不接受预设耗时矩阵。')
  const index=costs?new Map(costs.ids.map((id,i)=>[id,i])):null
  return {draft:d,strict,quick,byId,end,depart,earliest,target,deadline,reserve,windows:new Map(),scores,history,costs,index,integrated,waitThreshold,reference,preference}
}
function countable(ctx,order){
  return new Set(order.filter(a=>a.visit!=='pass'&&ctx.scores.has(a.place)).map(a=>a.place))
}

// No movement duration is invented for sparse candidates. A lower-bound check
// can reject an impossible window, but it cannot make a candidate selectable.
function trace(ctx,order,legs=null,partial=false) {
  const {draft:d,byId,strict,depart,deadline,costs,index,reserve}=ctx
  const transit=d.transport==='transit',cycling=d.transport==='bike'||d.transport==='shared'
  const mode=transit?'公交地铁':cycling?'骑行':'步行'
  let services=0
  const visits=[],issues=new Set(), warnings=[]
  let from=d.start, time=depart, n=0, walk=0,walkMeters=0,travel=0,stay=0,wait=0,meters=0,spend=0
  function move(to){
    if(from===to)return
    let m,t,leg
    if(legs){
      leg=legs[n++]
      if(!leg||leg.from!==from||leg.to!==to)fail('LEG',mode+'路段缺失或方向不一致，无法拼接完整行程。')
      if(ctx.quick&&(leg.transport??'walk')!==d.transport)fail('LEG','路段的交通方式与本次选择不一致。')
      m=leg.meters;t=leg.seconds
    }else if(costs){
      const a=index.get(from), b=index.get(to)
      t=costs.travel_time_s[a]?.[b];m=costs.travel_distance_m[a]?.[b]
    }else{
      from=to
      return
    }
    if(!Number.isSafeInteger(t)||t<=0||t>DAY||!Number.isSafeInteger(m)||m<=0||m>1000000){
      fail('LEG',byId.get(from).name+' 到 '+byId.get(to).name+' 缺少可靠'+mode+'路径。')
    }
    const wm=cycling||transit?leg.walkMeters:m,ws=cycling||transit?leg.walkSeconds:t
    if(!Number.isSafeInteger(wm)||wm<0||wm>m||!Number.isSafeInteger(ws)||ws<0||ws>t)
      fail('LEG','路段内的步行距离或时间无法核对。')
    if(transit){
      if(leg.accessOnly===true){
        if(wm!==m||ws!==t)fail('LEG','接驳步行必须按实际核验的完整距离和耗时计入。')
      }else{
        if(!Array.isArray(leg.parts)||!leg.parts.some(p=>p?.mode==='transit')||wm>=m||ws>=t)
          fail('NO_TRANSIT','该段没有可核实的公交或地铁乘车记录。')
        services++
      }
    }
    time+=t; travel+=t; walk+=ws; walkMeters+=wm; meters+=m; from=to
    checkWalkLimit(d.maxWalk,walkMeters)
  }
  for(const a of order){
    const p=byId.get(a.place)
    move(a.place)
    const arrival=time
    if(p.hasEntrance===false||(strict&&p.hasEntrance!==true))issues.add(p.name+' 缺少可靠的入口或观察位置。')
    if(a.visit==='inside'){
      if(ctx.reference&&d.avoidPaid&&p.paid!==false)fail('PAID',p.name+' 无法满足已明确的免费入内要求。')
      if(ctx.reference&&!empty(d.maxSpend)&&!validNumber(p.price))fail('SPEND_LIMIT',p.name+' 消费上限未知，无法满足硬预算。')
      if(d.avoidPaid&&p.paid===true)fail('PAID',p.name+' 入内与不进收费场馆冲突。')
      if(d.avoidPaid&&p.paid!==false)issues.add(p.name+' 的入场收费条件待核。')
      if(!empty(d.maxSpend)){
        if(!validNumber(p.price))issues.add(p.name+' 的消费上界未知。')
        else spend+=Math.round(p.price*100)
      }
    }
    if(!empty(d.maxSpend)&&spend>Math.round(d.maxSpend*100))fail('SPEND_LIMIT','已知消费上界超过本人设置的预算。')
    const begin=slot(ctx,a,p,arrival,issues)
    time=begin+a.stay*60
    const pause=begin-arrival
    wait+=pause;stay+=a.stay*60
    if(legs){
      if(pause>=ctx.waitThreshold*60)warnings.push(p.name+' 前需等待 '+Math.floor(pause/60)+' 分钟，请确认是否调整时段。')
      const {id,name,kind,content,tags,x,y,quietNote,open,lastEntry}=p
      const waitReason=!pause?'':begin===clock(a.from,-1)?'等待指定活动开始时间':p.kind==='food'?'等待分店开始供餐':a.visit==='outside'?'等待公共观察时段':'等待可进入或通行时段'
      visits.push({id:a.id,point:{id,name,kind,content,tags,x,y,quietNote,open,lastEntry},arrival,begin,finish:time,wait:pause,stay:a.stay*60,visit:a.visit,...(ctx.integrated?{waitReason}:{})})
    }
  }
  if(!partial&&ctx.end!==null)move(ctx.end)
  if(legs&&n!==legs.length)fail('LEG',mode+'路段和活动数量不符。')
  const service=transit&&legs&&!partial?transitTotals(travel,meters,walk,walkMeters,services):null
  // Hold one user-specified allowance for the trip. Do not assign guessed
  // lock/unlock minutes to individual legs, waiting or time on the bike.
  const remaining=travelBudget(deadline-depart,reserve,travel,stay,wait)
  time+=reserve
  if(remaining<0)fail('TIME_LIMIT',(reserve?'计入骑行预留和 90 秒机动时间':'计入 90 秒预留')+'后超出截止时间 '+(-remaining)+' 秒。',
    legs?{overSeconds:-remaining,totalSeconds:time-depart+RESERVE,
      ...(ctx.quick?{issue:{field:'minutes',overSeconds:-remaining,totalSeconds:time-depart+RESERVE}}:{})}:undefined)
  if(!partial&&(legs||costs)&&time<ctx.earliest)fail('EARLY_RETURN','预计结束比最早要求提前 '+(ctx.earliest-time)+' 秒，未擅自增加等待。')
  const targetDelta=ctx.target===null?null:time-ctx.target
  return {feasible:ctx.reference||!issues.size,issues:[...issues,...warnings],visits,walk,stay,wait,meters,total:time-depart,finish:time,remaining,targetDelta,
    ...(ctx.quick?{transport:d.transport,travel,walkMeters,ride:cycling?travel-walk:0,
      rideMeters:cycling?meters-walkMeters:0,reserve,...service}:{})}
}
// Only the already validated prefix may influence the next timetable query.
// An empty prefix yields the original departure. With a return leg, all
// visits have finished before that last query. Preserve day rollover in seconds.
export function nextLegDeparture(input){
  const {candidate,legs}=input
  if(!Array.isArray(legs)||!Array.isArray(candidate?.order)||legs.length>candidate.order.length)
    fail('LEG','缺少有效的公交接驳前序路段。')
  const ctx=context(input)
  if(!ctx.quick||ctx.draft.transport!=='transit')fail('TRANSPORT','本次没有选择公交地铁。')
  const prefix=candidate.order.slice(0,legs.length)
  if(prefix.some(a=>!ctx.byId.has(a?.place)))fail('ORDER','公交接驳站点已发生变化。')
  return trace(ctx,prefix,legs,true).finish
}
function autoStop(p) {
  return {id:'auto-'+p.id,place:p.id,stay:Number.isInteger(p.stay)&&p.stay>0?p.stay:5,
    from:'',to:'',visit:p.visit==='inside'?'inside':'outside',required:false}
}
function makeOption(ctx,order,diy=null){
  const checked=trace(ctx,order)
  const set=countable(ctx,order)
  let reward=diy?.score??0
  if(!diy)for(const id of set)reward+=ctx.scores.get(id)
  const omitted=ctx.draft.activities.filter(a=>!order.some(b=>a.id===b.id)).map(a=>ctx.byId.get(a.place).name)
  // For tied strict quick candidates only. Never substitute this sorting hint
  // for walked metres, a duration, a feasibility check, or route geometry.
  let proximity=0,key=JSON.stringify(order.map(a=>a.place)),transitHint=false
  if(ctx.reference&&ctx.strict&&ctx.quick&&!ctx.costs){
    const ids=[ctx.draft.start,...order.map(a=>a.place),...(ctx.end?[ctx.end]:[])]
    const points=ids.map(id=>ctx.byId.get(id))
    if(points.every(p=>p.coordinate_system==='GCJ-02'&&Number.isFinite(p.lng)&&Number.isFinite(p.lat))){
      const spans=points.slice(1).map((p,i)=>pointDistanceMeters(points[i],p))
      const direct=spans.reduce((sum,m)=>sum+m,0)
      transitHint=ctx.draft.transport==='transit'&&spans.some(m=>m>=TRANSIT_HINT_METERS)
      proximity=diy?direct:Math.round(direct)
      // UUIDs are local to a search. Keep search order for equal-length loops.
      const rank=[...ctx.byId.keys()]
      key=ids.map(id=>String(rank.indexOf(id)).padStart(3,'0')).join('/')
    }
  }
  if(diy){
    const rank=diyRank(ctx.preference,[...set].map(id=>ctx.byId.get(id)),ctx.history)
    return {...result({order,reward,omitted},'interest','兴趣优先','优先满足本次兴趣。'),proximity,rank,
      ...(ctx.draft.transport==='transit'?{transitHint}:{})}
  }
  const evidence=ctx.quick?Math.max(0,...[...set].map(id=>themeEvidence(ctx.byId.get(id),ctx.draft.theme))):0
  return {order,omitted,set,reward,checked,key,proximity,transitHint,evidence}
}
function best(a,b){
  return Number(b.checked.feasible)-Number(a.checked.feasible)||Number(b.transitHint)-Number(a.transitHint)||b.reward-a.reward||
    Math.abs(a.checked.targetDelta??0)-Math.abs(b.checked.targetDelta??0)||
    a.checked.walk-b.checked.walk||a.checked.total-b.checked.total||
    rankDistance(a.proximity,a.evidence)-rankDistance(b.proximity,b.evidence)||
    b.evidence-a.evidence||textOrder(a.key,b.key)
}
function result(option,id,title,reason){
  const {order,reward,omitted}=option
  return {id,title,reason,order,reward,omitted}
}
function distinct(a,b) {
  let shared=0
  for(const id of a.set)if(b.set.has(id))shared++
  return shared<=0.8*(a.set.size+b.set.size-shared)
}
function sequences(activities) {
  let rows=[[]]
  for(const a of activities){
    const keep=rows.map(row=>[...row,a])
    rows=a.required?keep:keep.concat(rows)
  }
  return rows
}
function extras(ctx){
  const reserved=new Set(ctx.draft.activities.map(a=>a.place))
  return [...ctx.byId.values()].filter(p=>ctx.scores.has(p.id)&&!reserved.has(p.id)).map(autoStop)
}

const meal=p=>diyFeatures(p).includes('food')
const multipleMeals=(preference,points)=>preference.criteria.length>1&&points.filter(meal).length>1
function requireDiy(preference,points){
  const info=coverage(preference,points)
  const labels=keys=>preference.criteria.filter(c=>keys.includes(c.key)).map(c=>c.label??c.key).join('、')
  if(info.missingRequired.length){
    const found=preference.criteria.filter(c=>info.matched.includes(c.key)).map(c=>{
      if(c.key!=='food')return c.label??c.key
      const cafe=points.some(p=>meal(p)&&/咖啡|coffee|café/i.test([p.name,p.type].join(' ')))
      return cafe?'咖啡餐饮（有咖啡候选）':'咖啡餐饮（仅核实餐饮类别）'
    })
    const matched=found.length?'候选已覆盖'+found.join('、')+'。':''
    fail('INSUFFICIENT',matched+'本次未找到能核实必选兴趣“'+labels(info.missingRequired)+'”的游览站。'+
      (info.missingRequired.includes('bookstore')?'普通书店不一定是独立书店。':'')+'可更改本次必选或起点。')
  }
  if(!info.ok){
    const gaps=preference.criteria.filter(c=>!info.matched.includes(c.key)).map(c=>c.key)
    fail('INSUFFICIENT','本次至少需要覆盖 '+info.minimum+' 项兴趣，还缺 '+(info.minimum-info.matched.length)+' 项。可补充的兴趣有'+labels(gaps)+'。')
  }
  if(points.length<2)fail('INSUFFICIENT','当前不足两处独立看点。起点、返程和仅经过的地点不计入。')
  if(preference.criteria.length>1&&points.every(meal))
    fail('INSUFFICIENT','还缺少一处符合本次其他兴趣的独立看点。混合兴趣最多安排一处餐饮。')
  return info
}
const diyLimit=ctx=>ctx.preference.pace==='slow'?2:quickProfile(ctx.draft.minutes,ctx.draft.transport).stopLimit

// DIY needs every order of two or three distinct stops. An optional user
// activity may be omitted, but locked activities retain their relative order.
function* diyOrders(ctx,points,limit){
  const reserved=new Set(ctx.draft.activities.map(a=>a.place))
  const extra=points.filter(p=>!reserved.has(p.id)).map(autoStop)
  function* extend(order,base){
    if(!base.length&&order.length>=2)yield order
    if(order.length+base.length>limit||order.length===limit)return
    if(base.length)yield* extend([...order,base[0]],base.slice(1))
    if(order.length+base.length===limit)return
    for(const a of extra){
      if(!order.some(o=>o.place===a.place))yield* extend([...order,a],base)
    }
  }
  for(const base of sequences(ctx.draft.activities))yield* extend([],base)
}
function quickDiy(ctx,{twoStopFallback,reconsider,canTry}){
  const limit=twoStopFallback?2:diyLimit(ctx)
  const all=[...ctx.scores.keys()].map(id=>ctx.byId.get(id))
  requireDiy(ctx.preference,all)
  // A closed gallery or a known budget conflict must not displace an
  // eligible stop before the shortlist is even built. No travel estimate.
  const available=all.filter(p=>{
    const activity=ctx.draft.activities.find(a=>a.place===p.id)??autoStop(p)
    try{trace(ctx,[activity],null,true);return true}
    catch(error){if(!error.code)throw error;return false}
  })
  const viable=coverage(ctx.preference,available)
  if(available.length<2||!viable.ok){
    const gaps=ctx.preference.criteria.filter(c=>viable.missingRequired.includes(c.key)).map(c=>c.label??c.key)
    fail('NO_SOLUTION',gaps.length?'在本次开放时段、停留和消费限制下，无法安排必选兴趣“'+gaps.join('、')+'”。':
      '在本次开放时段、停留和消费限制下，无法安排两个满足最低覆盖的独立看点。')
  }
  const selected=diversePool(available,ctx.preference,8,limit)
  if(ctx.draft.transport==='transit'){
    const start=ctx.byId.get(ctx.draft.start)
    const distant=p=>pointDistanceMeters(start,p)>=TRANSIT_HINT_METERS
    // Keep the best complete interest combination at the head of the
    // shortlist. The last remaining slot can bring in a longer hop.
    const far=available.find(distant)
    if(far&&!selected.some(distant)&&selected.length>limit)selected[selected.length-1]=far
    // The engine routes every short link on foot. If even the full pool has
    // no longer pair, another local permutation cannot create a service leg.
    if(canTry&&!far&&!available.some((a,i)=>available.slice(i+1).some(b=>pointDistanceMeters(a,b)>=TRANSIT_HINT_METERS)))
      fail('NO_TRANSIT','现有看点之间只适合接驳步行，未找到可核验的公交地铁路段。')
  }
  let covered=false
  function* feasible(sites,swap=false){
    for(const order of diyOrders(ctx,sites,limit)){
      const ids=countable(ctx,order)
      if(ids.size<2)continue
      const stops=[...ids].map(id=>ctx.byId.get(id))
      if(swap&&stops.every(p=>selected.includes(p)))continue
      const info=coverage(ctx.preference,stops)
      if(!info.ok||multipleMeals(ctx.preference,stops))continue
      covered=true
      let option
      try{option=makeOption(ctx,order,info)}
      catch(error){if(!error.code)throw error;continue}
      if(!canTry||canTry(option))yield option
    }
  }
  let options=[...feasible(selected)]
  if(!options.length&&available.length>selected.length&&(covered||ctx.draft.activities.length)){
    // Find one local witness beyond the current eight before another lookup.
    // Only the rebuilt pool participates in the full ranking.
    const witness=feasible(available,true).next().value
    if(witness){
      const keep=witness.order.map(a=>ctx.byId.get(a.place))
      options=[...feasible([...new Set([...keep,...selected])].slice(0,8))]
    }
  }
  if(!options.length)fail('NO_SOLUTION','现有看点无法在 '+limit+' 站内同时满足必选兴趣、最低覆盖、开放时间和出行时长限制。')
  options.sort((a,b)=>compareDiy(a,b))
  return reconsider?options:chooseDiyOptions(options)
}

// Bounded beam for the partial orders. Fixed activities can only be consumed
// in their original order. The required-only sequence is generated separately.
function quickOptions(ctx,base,extra,shortlist){
  let layer=[{order:[],next:0,gain:0}]
  const pool=[]
  const depthLimit=ctx.reference&&ctx.strict?(shortlist?2:quickProfile(ctx.draft.minutes,ctx.draft.transport).stopLimit):MAX_STOPS
  for(let depth=1;depth<=depthLimit&&layer.length;depth++){
    const next=new Map()
    for(const state of layer){
      const locked=base[state.next],room=MAX_STOPS-depth+1
      const choices=locked?(room===base.length-state.next?[locked]:[locked,...extra]):extra
      for(const a of choices){
        if(state.order.some(v=>v.place===a.place))continue
        const order=[...state.order,a], ix=state.next+Number(a===locked)
        let t
        try{ t=trace(ctx,order,null,true) }catch(err){if(!err.code)throw err;continue}
        const gain=state.gain+(a.visit==='pass'?0:(ctx.scores.get(a.place)??0))
        // In a reference search, equal stop times say nothing about walking.
        // At the final depth let makeOption compare all surviving orders.
        if(depth<depthLimit||!ctx.strict||!ctx.reference){
          const key=JSON.stringify([ix,order.map(s=>s.place).sort(),a.place])
          const value={order,next:ix,gain,score:gain/(1+t.total/(ctx.deadline-ctx.depart)),total:t.total,known:t.feasible}
          const old=next.get(key)
          if(old&&old.total<=value.total)continue
          next.set(key,value)
        }
        if(ix===base.length&&countable(ctx,order).size>=2){
          try{pool.push(makeOption(ctx,order))}catch(err){if(!err.code)throw err}
        }
      }
    }
    layer=[...next.values()].sort((a,b)=>Number(b.known)-Number(a.known)||b.score-a.score||a.total-b.total).slice(0,WIDTH)
  }
  return pool
}
function quick(ctx,shortlist,reconsider) {
  if(ctx.scores.size<2)fail('INSUFFICIENT',ctx.reference?'附近缺少两个可区分的'+LABEL[ctx.draft.theme]+'主题候选。可改用智能行程自选地点。':'缺少两个独立且已准入的文化体验，请改用自选行程。')
  const extra=extras(ctx)
  const pool=sequences(ctx.draft.activities).flatMap(base=>quickOptions(ctx,base,extra,shortlist))
  pool.sort(best)
  if(!pool.length)fail('NO_SOLUTION','未找到同时满足途经顺序、开放时间、出行与停留限制的两站漫步。')
  if(ctx.draft.transport==='walk'&&ctx.reference&&ctx.strict&&!ctx.costs&&!shortlist&&ctx.draft.minutes>=45){
    // First take the compact order for each tied set. Only compare sets
    // afterwards: never add a detour to hit a distance or a utilization target.
    const profiles=new Map()
    for(const candidate of pool){
      const key=JSON.stringify([...candidate.set].sort())
      if(!profiles.has(key)){
        const free=Math.max(0,ctx.draft.minutes-candidate.checked.stay/60-1.5)
        const cap=Math.min(ctx.draft.maxWalk??Infinity,free*60)
        // A soft preference for another equally useful set, with margin for
        // street detours. Reaching this band is never a feasibility condition.
        profiles.set(key,Math.abs(candidate.proximity-cap*0.43))
      }
      candidate.spread=profiles.get(key)
    }
    pool.sort((a,b)=>b.reward-a.reward||rankDistance(a.spread,a.evidence)-rankDistance(b.spread,b.evidence)||best(a,b))
  }
  // After a confirmed overrun the engine can rank the bounded, eligible
  // two-stop pool with its directed measurements. No walking estimate escapes.
  if(reconsider&&ctx.reference&&ctx.strict&&!ctx.costs&&shortlist)
    return pool.filter(c=>c.set.size===2&&c.reward*5>=pool[0].reward*4)
      .map(c=>result(c,'explore','两站漫步','改用另一组看点，选择后按原出行限制逐段核验。'))
  const top=pool[0], chosen=[top]
  const options=[result(top,'interest','兴趣优先','围绕'+(LABEL[ctx.draft.theme]??'本次主题')+'，结合个人偏好与停留要求。')]
  const eligible=c=>c.reward*5>=top.reward*4&&chosen.every(other=>distinct(c,other))&&(!top.checked.feasible||c.checked.feasible)
  // Each alternative must fit together with the main route under the quick-plan ceiling.
  const keys=c=>{
    const stops=[ctx.draft.start,...c.order.map(a=>a.place),...(ctx.end?[ctx.end]:[])]
    return stops.slice(1).flatMap((v,i)=>v===stops[i]?[]:[stops[i]+'/'+v])
  }
  const fits=c=>new Set([...keys(top),...keys(c)]).size<=QUICK_WALK_LIMIT
  if(ctx.costs){
    const easy=pool.filter(c=>fits(c)&&eligible(c)&&c.checked.walk<top.checked.walk&&c.checked.total+RESERVE<=ctx.draft.minutes*54)
      .sort((a,b)=>a.checked.walk-b.checked.walk||best(a,b))[0]
    if(easy){
      chosen.push(easy)
      options.push(result(easy,'easy','轻松优先','按合成路网估算可减少步行，选中后复核。'))
    }
  }
  while(options.length<3){
    const seen=new Set(chosen.flatMap(c=>[...c.set]))
    // Distinct stops are already required. On short walks do not reward
    // replacing every stop at the expense of a closer, equally relevant one.
    const novelty=ctx.strict&&ctx.reference&&ctx.draft.minutes<=45?0:1450
    const score=c=>c.reward+novelty*[...c.set].filter(id=>!seen.has(id)).length
    let explore=pool.filter(c=>fits(c)&&eligible(c)&&[...c.set].some(id=>!seen.has(id)))
      .sort((a,b)=>Number(b.transitHint)-Number(a.transitHint)||score(b)-score(a)||best(a,b))[0]
    const mix=!explore&&ctx.reference&&ctx.strict&&top.set.size===2
    // With three eligible sites A-B and A-C should not hide B-C. A pure
    // reversal of a previously offered pair still fails distinct().
    if(mix)explore=pool.find(c=>c.set.size===2&&fits(c)&&eligible(c))
    if(!explore)break
    const first=!options.some(r=>r.id==='explore')
    options.push(result(explore,first?'explore':'explore2',first?'探索优先':'换个视角',mix?'改用另一组看点，保留至少八成基础兴趣收益。':'加入前面路线没有的体验，保留至少八成基础兴趣收益。'))
    chosen.push(explore)
  }
  return options
}
function itinerary(ctx){
  const activities=ctx.draft.activities
  if(!activities.length)fail('ACTIVITY','请先添加活动。')
  if(ctx.strict||ctx.integrated){
    const fixed=makeOption(ctx,activities)
    if(!fixed.checked.feasible)fail('EVIDENCE',fixed.checked.issues.join(' '))
    return [result(fixed,'itinerary','活动清单','按清单顺序核验，保留所有活动。')]
  }
  const pool=[]
  let cause
  for(const seq of sequences(activities)){
    if(!seq.length)continue
    try{pool.push(makeOption(ctx,seq))}catch(e){if(!e.code)throw e;cause??=e}
  }
  if(!pool.length)throw cause
  pool.sort((a,b)=>Number(b.checked.feasible)-Number(a.checked.feasible)||a.omitted.length-b.omitted.length||best(a,b))
  const top=pool[0]
  const options=[result(top,'itinerary','按计划出发','保留必经点与先后关系。'+(top.omitted.length?'已列出省略的可选项，请确认。':'按指定时段安排停留。'))]
  if(top.order.length<MAX_STOPS&&top.checked.wait>0){
    const alternatives=[]
    for(let i=1;i<top.order.length;i++){
      if(!top.order[i].from)continue
      for(const a of extras(ctx)){
        const order=top.order.slice()
        order.splice(i,0,a)
        try{
          const c=makeOption(ctx,order)
          if(c.checked.feasible&&c.checked.wait<top.checked.wait&&c.checked.finish<=top.checked.finish)alternatives.push(c)
        }catch(e){if(!e.code)throw e}
      }
    }
    const pick=alternatives.sort(best)[0]
    if(pick)options.push(result(pick,'gap','空档漫步','在等待期间加入一处文化体验，确认前会复核所有路段。'))
  }
  const shorter=pool.find(c=>c!==top&&c.checked.feasible&&c.order.length<top.order.length)
  if(shorter)options.push(result(shorter,'short','精简行程','保留全部必经项，省去列出的可选项。'))
  return options
}

export function candidates(input){
  const ctx=context(input)
  if(ctx.quick&&ctx.preference)return quickDiy(ctx,input)
  return ctx.quick?quick(ctx,input.twoStopFallback===true,input.reconsider===true):itinerary(ctx)
}

function intact(ctx,order){
  if(!Array.isArray(order)||!order.length||order.length>MAX_STOPS)return false
  const requested=ctx.draft.activities
  let index=-1
  const seen=new Set()
  for(const a of order){
    if(!a||seen.has(a.id)||!ctx.byId.has(a.place))return false
    seen.add(a.id)
    const i=requested.findIndex(b=>b.id===a.id)
    let expected
    if(i>=0){
      if(i<=index&&(ctx.quick||ctx.draft.orderPolicy!=='flexible'))return false
      expected=requested[i];index=i
    }else{
      if(!ctx.scores.has(a.place)||requested.some(r=>r.place===a.place))return false
      expected=autoStop(ctx.byId.get(a.place))
    }
    if(['id','place','from','to','stay','visit','required'].some(k=>expected[k]!==a[k]))return false
  }
  return requested.every(a=>!a.required||seen.has(a.id))&&(!ctx.quick||countable(ctx,order).size>=(ctx.revised?1:2))
}

// Only the teaching graph has fixed leg times. Keep the original order, stops,
// durations and constraints and expose just the timing of each feasible example.
function compareDepartures(draft,points,order,legs,base,waitThreshold){
  const rows=[]
  for(const depart of [...new Set([draft.depart,'11:30','12:45','13:45'])].sort()){
    let schedule=base
    if(depart!==draft.depart){
      try{
        const ctx=context({draft:{...draft,depart},points,environment:'synthetic_demo',integrated:true,waitThreshold})
        schedule=trace(ctx,order,legs)
      }catch(err){
        if(['WINDOW','TIME_LIMIT','EARLY_RETURN'].includes(err.code))continue
        throw err
      }
    }
    if(!schedule.feasible)continue
    const {finish,total,wait,remaining,visits}=schedule
    rows.push({depart,finish,total,wait,remaining,waitShare:total?wait/total:0,savedWait:base.wait-wait,
      visits:visits.map(({id,arrival,begin,finish,wait})=>({id,arrival,begin,finish,wait}))})
  }
  return rows
}
export function evaluate({draft,points,candidate,legs,environment,integrated=false,waitThreshold,reference=false,preference=null,departSecond=0,keepStays=false}){
  const ctx=context({draft,points,environment,integrated,waitThreshold,reference,preference,departSecond})
  ctx.revised=ctx.quick&&candidate?.revised===true
  if(ctx.quick&&preference&&Array.isArray(candidate?.order)&&candidate.order.every(a=>a?.place)){
    const stops=[...countable(ctx,candidate.order)].map(id=>ctx.byId.get(id))
    const {score}=requireDiy(preference,stops)
    if(multipleMeals(preference,stops))fail('INSUFFICIENT','混合兴趣最多安排一处餐饮。')
    if(candidate.order.length>diyLimit(ctx))fail('NO_SOLUTION','站数超出本次时长或节奏允许的上限。')
    candidate={...candidate,reward:score}
  }
  if(!candidate||!intact(ctx,candidate.order))fail('ORDER','活动顺序、必经项或停留条件已变更，请重新计算。')
  if(!Array.isArray(legs))fail('LEG','缺少路径数据。')
  const {id,title,reason,reward,omitted}=candidate
  let order=candidate.order
  // Only generated quick-walk suggestions are flexible. Fit measured legs
  // first and retain at least six minutes for each proposed indoor visit.
  // Changing a prior stay invalidates every downstream transit departure.
  if(ctx.quick&&draft.transport!=='transit'&&!ctx.revised&&!keepStays&&ctx.strict&&ctx.reference&&!draft.activities.length){
    const movement=legs.reduce((seconds,leg)=>seconds+leg.seconds,0)
    const budget=Math.floor(travelBudget(ctx.deadline-ctx.depart,ctx.reserve,movement)/60)
    let excess=order.reduce((sum,a)=>sum+a.stay,0)-budget
    order=order.map(a=>({...a}))
    while(excess>0){
      const longest=order.filter(a=>!a.required&&a.stay>(a.visit==='inside'?6:3)).sort((a,b)=>b.stay-a.stay)[0]
      if(!longest)break
      longest.stay--
      excess--
    }
  }
  const data=trace(ctx,order,legs)
  if(integrated)Object.assign(data,{waitShare:data.total?data.wait/data.total:0,waitThreshold:ctx.waitThreshold,longWait:data.wait>=ctx.waitThreshold*60})
  if(integrated===true&&environment==='synthetic_demo'&&!ctx.quick&&data.feasible&&legs.length){
    data.timeComparison=compareDepartures(draft,points,candidate.order,legs,data,ctx.waitThreshold)
  }
  return {id,title,reason,reward,omitted,legs,validation:'mock_checked',...data}
}
