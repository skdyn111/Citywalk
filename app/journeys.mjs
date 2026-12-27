// Persistent progress is minimal. Stops and paths live only in this process.
import {config} from './config.mjs'
const active=new Set(['CONFIRMED','WALKING','ARRIVED'])
const error=(code,message,status=409)=>{throw Object.assign(new Error(message),{code,status})}
const valid=(x,keys)=>x&&Object.getPrototypeOf(x)===Object.prototype&&Object.keys(x).every(k=>keys.includes(k))
const presentation=state=>state==='ENDED_EARLY'?'EARLY':state
const authorized=(cap,now)=>cap.mode==='demo'||(
  cap.mode==='live'&&cap.enabled===true&&Number.isSafeInteger(cap.until)&&cap.until>now)

const completed=new Set(['FINISHED','ENDED_EARLY'])
const recapLimit=256
// A null session is allowed only for the same guest with device retention enabled.
const recapScope=(ctx,until)=>({sid:until?null:ctx.sid,expiresAt:until??ctx.expiresAt})
// Only the confirmed simulation. Leave out identifiers, user text and execution permissions.
function recap({simulated,validation,checked,feasible,meters,walk,stay,wait,total,timeline,legs}){
  return {simulated,validation,checked,feasible,meters,walk,stay,wait,total,
    timeline:timeline.map(({name,kind,lng,lat,arrival,begin,finish,stay,wait})=>
      ({name,kind,lng,lat,arrival,begin,finish,stay,wait})),
    legs:legs.map(({meters,seconds,path})=>({meters,seconds,path}))}
}

export class Journeys{
  #routes=new Map()
  #recaps=new Map()
  constructor(store,clock,capability){
    this.store=store;this.clock=clock;this.capability=capability
  }
  sweep(){
    if(!this.#routes.size&&!this.#recaps.size)return
    const now=this.clock(),cap=this.capability()
    for(const [id,r] of this.#recaps)if(cap.mode!=='demo'||now>=r.expiresAt)this.#recaps.delete(id)
    if(!authorized(cap,now))return this.#routes.clear()
    for(const [id,r] of this.#routes)if(now>=r.expiresAt)this.#routes.delete(id)
  }
  drop(ctx,erase=false){
    for(const [id,r] of this.#routes)if(r.sid===ctx.sid)this.#routes.delete(id)
    for(const [id,r] of this.#recaps)if(r.sid===ctx.sid||erase&&r.uid===ctx.uid)this.#recaps.delete(id)
  }
  retention(ctx,until){
    for(const r of this.#recaps.values())if(r.uid===ctx.uid)Object.assign(r,recapScope(ctx,until))
  }
  forget(ctx,tripId){
    this.store.forget(ctx,tripId)
    this.#recaps.delete(tripId)
  }
  close(){this.#routes.clear();this.#recaps.clear()}
  current(ctx){return this.serialize(ctx,this.store.latestExecution(ctx))}
  guard(ctx){
    const latest=this.store.latestExecution(ctx)
    if(latest&&active.has(latest.state))error('WALK_ACTIVE','请先继续、结束或取消当前行程。')
  }
  confirm(ctx,params,route,allowDemoRecap=false,confirmedGuides){
    this.guard(ctx)
    const cap=this.capability()
    if(!authorized(cap,this.clock()))error('LIVE_STOP','本次授权已停止，不能确认行程。',403)
    const real=cap.mode==='live'
    const transport=route?.transport??'walk'
    if(transport==='transit'&&(!route.legs?.some(l=>l.parts?.some(p=>p.mode==='transit'))||
      route.legs.some(l=>!l.parts?.length)))error('TRANSPORT','缺少完整乘车及接驳信息。')
    if(transport!==(params.snapshot?.draft?.transport??'walk')||
      route?.legs?.some(leg=>(leg.transport??'walk')!==transport))
      error('TRANSPORT','路线与已选出行方式不一致，请重新核验。')
    if(!route?.checked||route.feasible!==true||route.simulated!==!real||
       route.validation!==(real?'amap_checked':'mock_checked')||
       !route.timeline?.length||!route.legs?.length||route.legs.length!==route.timeline.length-1)
      error('UNVERIFIED','没有完整的核验结果，不能确认。')
    const now=this.clock()
    const expiresAt=Math.min(ctx.expiresAt,now+(cap.continuous?cap.walkMs:config.walkMs),cap.until??Infinity)
    if(expiresAt<=now)error('EXPIRED','授权已过期。',410)
    if(cap.continuous){
      const d=params.snapshot?.draft
      const start=params.startNow?now:Date.parse(d?.date+'T'+d?.depart+':00+08:00')
      if(!(Number.isFinite(start)&&Number.isFinite(route.total)&&route.total>0&&start+route.total*1000<expiresAt))
        error('WALK_WINDOW','预计行程超出本次可用时段，请调整出发时间或临近出发时重新核验。',422)
    }
    const receipt=this.store.confirm(ctx,{...params,walk:{stopCount:route.timeline.length-1,expiresAt}})
    const canRecap=allowDemoRecap===true&&cap.mode==='demo'&&ctx.audience==='demo'&&
      params.snapshot?.located===false&&!!params.snapshot.draft?.start
    let refreshGuides
    try{if(real&&confirmedGuides)refreshGuides=confirmedGuides(route.stops)}catch{/* Optional reading cannot roll back a paid route. */}
    const selected=params.snapshot?.preference
    const preference=selected?{id:selected.id,version:selected.version}:null
    this.#routes.set(receipt.tripId,{sid:ctx.sid,expiresAt,route:structuredClone(route),canRecap,refreshGuides,preference})
    return {receipt,journey:this.serialize(ctx,this.store.execution(ctx,receipt.tripId))}
  }
  serialize(ctx,row){
    if(!row)return null
    const {tripId,index,state,...rest}=row
    const tmp=this.#routes.get(tripId)
    const cap=this.capability(),now=this.clock()
    const allowed=tmp&&tmp.sid===ctx.sid&&active.has(state)&&now<tmp.expiresAt&&authorized(cap,now)
    if(!allowed)this.#routes.delete(tripId)
    const route=allowed?structuredClone(tmp.route):null
    if(route&&tmp.refreshGuides)try{tmp.refreshGuides(route)}catch{/* Preserve the confirmed directions. */}
    // Keep directions if the original choice expired. A currently selected
    // manual DIY profile remains valid without any rating-history access.
    if(route?.diy&&!this.#canShowPreference(ctx,tmp.preference)){
      delete route.diy
      route.title='已确认路线'
      delete route.reason
    }
    const simulated=cap.mode!=='live'
    // Reuse the receipt's count of accepted arrive operations, including
    // after a refresh. The last target index alone overcounts early stops.
    const receipt=rest.canRate&&!simulated?this.store.myTrips(ctx).find(t=>t.tripId===tripId):null
    const tripMode=route??receipt?.draft
    return {...rest,tripId,station:index,state:presentation(state),simulated,route,
      ...(receipt?{arrivedCount:receipt.arrivedCount}:{}),
      ...(tripMode?{transport:tripMode.transport??'walk',reserveMinutes:tripMode.reserveMinutes??0}:{}),
      canNavigate:!!(route&&(route.transport??'walk')==='walk'&&cap.navigation&&!simulated&&route.validation==='amap_checked'&&state==='WALKING')}
  }
  #canShowPreference(ctx,ref){
    if(!ref)return false
    try{return !!this.store.preference(ctx,ref)}
    catch(e){
      if(['OWNER','VERSION','PERSONALIZATION'].includes(e.code))return false
      throw e
    }
  }
  history(ctx){
    return this.store.history(ctx,{progress:true}).map(row=>({...row,state:presentation(row.state)}))
  }
  trips(ctx){
    const rows=this.store.myTrips(ctx)
    if(ctx.audience!=='demo'||this.capability().mode!=='demo')return rows
    const now=this.clock()
    for(const row of rows){
      const entry=this.#recaps.get(row.tripId)
      if(completed.has(row.state)&&row.draft?.start&&entry?.uid===ctx.uid&&
          (entry.sid===null||entry.sid===ctx.sid)&&entry.expiresAt>now)
        row.demoRoute=structuredClone(entry.route)
    }
    return rows
  }
  handle(ctx,action,data){
    if(action==='current'){
      if(!valid(data,[]))error('INPUT','请勿传递行程详情。',400)
      return {journey:this.current(ctx)}
    }
    if(!['start','arrive','next','finish','early','cancel'].includes(action)||
       !valid(data,['op','tripId','version','station'])||!Number.isSafeInteger(data.version)||
       !Number.isSafeInteger(data.station))error('INPUT','请核对当前站序和操作版本。',400)
    const before=this.store.execution(ctx,data.tripId)
    if(before.version===data.version&&before.index!==data.station)error('STATION','站点已改变，请刷新。')
    this.sweep()
    if(active.has(before.state)&&action!=='cancel'&&action!=='early'&&!this.#routes.has(data.tripId))
      error('ROUTE_EXPIRED','本次路线已清除，请取消或提前结束。',410)
    const tmp=this.#routes.get(data.tripId)
    const ending=tmp?.canRecap&&tmp.sid===ctx.sid&&['early','finish'].includes(action)
    const until=ending?this.store.memory(ctx).expiresAt:null
    const row=this.store.advance(ctx,{tripId:data.tripId,op:data.op,version:data.version,action})
    if(ending&&completed.has(row.state)){
      this.#recaps.set(row.tripId,{uid:ctx.uid,...recapScope(ctx,until),route:recap(tmp.route)})
      if(this.#recaps.size>recapLimit)this.#recaps.delete(this.#recaps.keys().next().value)
    }
    return {journey:this.serialize(ctx,row)}
  }
}
