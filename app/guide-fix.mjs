import {validateBrowserLocation} from './geo/location.mjs'
import {check,id} from './db/guards.mjs'

// Only the server-confirmed route defines the tier. Browser timing (16 s)
// leaves a margin under the session gate of one conversion every 15 s.
const tiers = [30,45,60,90,120]
export function guideLimit(seconds){
  if(!Number.isSafeInteger(seconds)||seconds<=0)return 0
  const minutes=tiers.find(value=>seconds<=value*60)??tiers.at(-1)
  return minutes*60/15
}

// The browser may sample frequently. Only a confirmed, fresh and metered fix
// reaches the converter, never the planner, the LLM, the route cache or SQLite.
export async function fixForWalk({store,gateway,ctx,entry,bid,now,data,disconnect}){
  const {tripId,op,version,station,consent,location}=data
  check(gateway.h5&&ctx.audience==='live'&&gateway.capability().guide&&consent===true,
    'LIVE_DISABLED','本次未启用前台定位引导。',403)
  check(entry?.tripId===id(tripId)&&entry.sid===ctx.sid&&entry.uid===ctx.uid&&entry.expires>now()&&
    entry.verified&&!entry.fix&&!disconnect?.aborted,'STALE','行程已变化，请查看当前站序。',409)
  const sample=validateBrowserLocation(location,{now:now()})
  check(sample.ok&&now()-location.capturedAtMs<45000&&location.capturedAtMs>(entry.lastFix??0),
    'GUIDE_SAMPLE','定位样本已过期、精度不足或重复。',422)
  check((entry.samples??0)<guideLimit(entry.guideSeconds)&&gateway.available?.('coord_convert')!==false&&gateway.available?.('location')!==false,
    'LIVE_LIMIT','本场引导额度暂不可用。',429)
  const ref={bid,tripId,op,version,station}
  const capture=store.reserveFix(ctx,ref,'location')
  entry.samples=(entry.samples??0)+1
  let conversion
  const current=new AbortController()
  entry.fix=current
  entry.lastFix=location.capturedAtMs
  const signal=AbortSignal.any([current.signal,disconnect,AbortSignal.timeout(Math.max(1,Math.min(entry.expires-now(),8000)))].filter(Boolean))
  let provider,permitted=false,dispatched=false,captured=false,completed=false
  const settle=(key,status,code)=>{
    try{gateway.finish?.(key,status,code)}finally{store.settle(ctx,key,status)}
  }
  try{
    try{captured=gateway.permit('location',capture,ctx)}
    finally{settle(capture,captured?'ok':'failed')}
    check(captured,'LIVE_LIMIT','前台取点额度不足。',429)
    conversion=store.reserveFix(ctx,ref,'coord_convert')
    const bound=gateway.providers(kind=>permitted&&!signal.aborted&&kind==='coord_convert',entry.mode)
    provider=bound.provider
    permitted=gateway.permit('coord_convert',conversion,ctx)
    check(permitted&&!signal.aborted,'LIVE_LIMIT','转换未获准。',429)
    dispatched=true
    const result=await bound.convert(sample.location,{signal})
    if(!result.ok)throw Object.assign(Error(result.message),{status:result.status,code:result.code,unknown:result.unknown})
    check(!signal.aborted&&gateway.capability().guide&&now()<entry.expires,'LIVE_UNKNOWN','定位结果已失效。',410)
    const r=store.walkMapRef(ctx,bid,tripId)
    check(r.version===version&&r.station===station&&r.walkState==='WALKING'&&entry.fix===current,'STALE','当前站序已改变。',409)
    check(now()-location.capturedAtMs<45000,'GUIDE_SAMPLE','定位结果已过期。',422)
    const limit=Math.min(entry.expires,location.capturedAtMs+45000)
    if(entry.expiryFix)clearTimeout(entry.expiryFix)
    entry.latestFix={lng:result.point.lng,lat:result.point.lat,accuracyM:location.accuracyM,
      capturedAtMs:location.capturedAtMs,version,station,until:limit}
    entry.expiryFix=setTimeout(()=>{delete entry.latestFix;delete entry.expiryFix},Math.max(1,limit-now()))
    entry.expiryFix.unref?.()
    completed=true
    return {lng:result.point.lng,lat:result.point.lat,crs:'GCJ-02',capturedAtMs:location.capturedAtMs}
  }catch(e){
    const unknown=dispatched&&(e.unknown||signal.aborted||e.code==='LIVE_UNKNOWN'||!e.code)
    if(permitted)settle(conversion,unknown?'unknown':'failed',e.code)
    else if(conversion)store.settle(ctx,conversion,'failed')
    throw e
  }finally{
    if(entry.fix===current)entry.fix=null
    provider?.stop()
    if(completed)settle(conversion,'ok')
  }
}

// One volatile fix per confirmed walk, never a history. A reset also invalidates
// in-flight results. Counters survive stops, navigation changes and retries.
export function stopGuide(entry){
  clearTimeout(entry.expiryFix)
  delete entry.latestFix
  delete entry.expiryFix
  entry.fix?.abort()
  entry.recalculating?.abort()
}

export async function rerouteForWalk({store,gateway,ctx,entry,bid,now,data,disconnect,target}){
  const {tripId,op,version,station,consent,capturedAtMs}=data
  const permitted=()=>gateway.h5&&ctx.audience==='live'&&gateway.capability().guide&&gateway.capability().navigation
  check(permitted()&&consent===true,'LIVE_DISABLED','当前未授权重新规划。',403)
  const current=()=>{
    const ref=store.walkMapRef(ctx,bid,tripId)
    check(entry?.tripId===tripId&&entry.sid===ctx.sid&&entry.uid===ctx.uid&&entry.expires>now()&&entry.verified&&
      ref.version===version&&ref.station===station&&ref.walkState==='WALKING'&&target?.id,
      'STALE','站序已变更，请查看当前路段。',409)
  }
  current()
  const fix=entry.latestFix
  check(fix&&fix.version===version&&fix.station===station&&fix.capturedAtMs===capturedAtMs&&fix.until>now()&&fix.accuracyM<=50,
    'GUIDE_SAMPLE','请先获取本段的有效位置。',422)
  check(!entry.fix&&!entry.recalculating&&!disconnect?.aborted&&now()-(entry.lastReroute??-Infinity)>=60000,
    'GUIDE_RATE','距离上次重算不足一分钟或位置正在更新。',429)
  check((entry.reroutes??0)<3&&gateway.available?.('walk')!==false,'LIVE_LIMIT','本次行程的重算次数已用完。',429)
  const token=store.reserveReroute(ctx,{tripId,op,version,station,bid})
  entry.lastReroute=now()
  entry.reroutes=(entry.reroutes??0)+1
  const lock=entry.recalculating=new AbortController()
  const signal=AbortSignal.any([lock.signal,disconnect,AbortSignal.timeout(Math.max(1,Math.min(12000,fix.until-now())))].filter(Boolean))
  let provider,allowed=false,dispatched=false,status='failed',code
  try{
    provider=gateway.providers(k=>allowed&&k==='walk'&&!signal.aborted,entry.mode).provider
    allowed=gateway.permit('walk',token,ctx)
    check(allowed&&!signal.aborted,'LIVE_LIMIT','未能取得本段步行核验额度。',429)
    dispatched=true
    const leg=await provider.walk({lng:fix.lng,lat:fix.lat,id:'current',coordinate_system:'GCJ-02'},
      {id:target.id,lng:target.lng,lat:target.lat,coordinate_system:'GCJ-02'},signal)
    current()
    check(permitted()&&!signal.aborted&&entry.latestFix===fix&&now()<fix.until&&leg.to===target.id,
      'STALE','位置或路线已变化，请查看当前路段。',409)
    status='ok'
    return {leg}
  }catch(e){
    code=e.code
    if(dispatched&&(e.unknown||signal.aborted||code==='LIVE_UNKNOWN'||!code))status='unknown'
    throw e
  }finally{
    if(entry.recalculating===lock)delete entry.recalculating
    provider?.stop()
    try{if(allowed)gateway.finish?.(token,status,code)}
    finally{store.settle(ctx,token,status)}
  }
}
