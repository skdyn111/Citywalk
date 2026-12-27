import {nextDeparture,quickDeparture,durationRepair,previewOnly,departureNotice,departurePolicy} from '/experience/departure.mjs'
import {departureDialog,rideReserveField} from './ui.mjs'
import {rideReserveDefault} from '../experience/navigation.mjs'
import {cycling,transit,hasTransitService,transitParts,transitNotice,travelLabel,travelVerb,cycleNotice,movement,segment,reserveError,switchTravel} from '../experience/navigation.mjs'
import {renderStopGuide,routeReading} from '../experience/stop-guide.mjs'
import {preferences,reasoning,spaceName,repairPreferences} from './diy.mjs'
import {createApi} from './api.mjs'
import {drawMap} from './street.mjs'
import {smartInput,smartReview,editStop,editTime} from './smart.mjs'
import {draftFor,themes,durations,validQuickMinutes,quickDurationHint} from '/planning/client.mjs'
import {locateOnce} from '/geo/location.mjs'
import {$,el,icon,button,glyph,row,field,picks,note,section,notice,modal,close,travelPicker} from './ui.mjs'
import {active,ending,stamp,isChecked as validateRoute,carry,cleanDraft,sameRef,visit,locks,canReuseWalk,preferenceGap,removeWalkIssue} from './state.mjs'

const api=createApi(),root=$('app'),main=$('main'),footer=$('footer'),map=$('map'),top=$('top')
const handset=!!document.querySelector('meta[name=cw-handset]')
const live=handset||!!document.querySelector('meta[name=cw-map]')
if(!live){
 main.textContent='请从已授权的实景入口打开 Citywalk。未连接真实地图服务，不会生成路线。'
 throw new Error('REAL_PROVIDER_REQUIRED')
}
const isChecked=r=>validateRoute(r,!live)&&hasTransitService(r)
const currentGrant=()=>flow.grant&&flow.grant.routeId===route()?.id&&sameRef(flow.grant,api.app.ref)&&current()
let realMap,expiryTimer,interruptionReason=''
const rolling=()=>quick()&&instant
const past=()=>live&&departurePolicy(d,instant).expired
const outside=()=>flow.windowIssue?.route===route()&&!!route()||previewOnly(d,api.app,Date.now(),route(),instant)
function releaseOldPlan(){
 if(!api.forgetExpired())return false
 const located=!!flow.located
 remembered=null;clearFlow()
 if(located)flow.located=true
 return true
}
function watchDeadline(){
 clearTimeout(expiryTimer)
 if(!live||!api.app.ref||!['choices','route','home','problem','review','smart','stale','recovery'].includes(page))return
 const departure=departurePolicy(d,instant)
 const deadline=Math.min(api.app.ref.expires,api.app.capabilities.until,api.app.expiresAt,fix?.expiresAtMs??Infinity,page==='route'&&!departure.expired?departure.deadline:Infinity)
 const expire=()=>{
  if(busy){expiryTimer=setTimeout(expire,500);return}
  if(api.app.capabilities.until<=Date.now()||api.app.expiresAt<=Date.now()){
   flow.grant=null;flow.routes=null;flow.groups=null;remembered=null
   return go('unknown')
  }
  if(releaseOldPlan()){
   if(['route','problem','choices','stale','recovery'].includes(page))go(!quick()&&!d.activities.length?'smart':form())
   else if($('layer').hidden)render()
   notice('上次规划已到期，填写的条件已保留。再次找路线会重新匹配地点。')
   return
  }
  if(fix?.expiresAtMs<=Date.now()){
   fix=null
   if(page==='home'||page==='smart')mapView()
   if(page==='review'&&$('layer').hidden)render()
   notice('本次位置已过期，请重新定位或手动选择起点。其他条件已保留。')
  }
  if(page==='route'&&past()&&$('layer').hidden)render()
  else watchDeadline()
 }
 expiryTimer=setTimeout(expire,Math.max(0,deadline-Date.now()+25))
}
const sampleDate=()=>new Date(Date.now()+32*3600000).toISOString().slice(0,10)
const seed=mode=>({...draftFor(mode),start:'什刹海地铁站',...(live?nextDeparture():{date:sampleDate()}),theme:'water',...(mode==='itinerary'?{orderPolicy:'flexible',durationMinutes:null}:{})})
const drafts={quick:{...seed('quick'),reserveMinutes:0},itinerary:seed('itinerary')}
let priorWalkLimit=null,instant=true,departurePicked=false
let d=drafts.quick,smart={},page='home',expanded=false,busy=false,flow={},issue=null,fix=null,paused=null
const visited=new Set(['quick'])
let index=0,focus=-1,planIndex=0,full=false,remembered=null,repair=null
const quick=()=>d.mode==='quick'
const form=()=>quick()?'home':'review'
const route=()=>flow.routes?.[planIndex]
const group=()=>flow.groups?.[index]
// A location replaces the draft's typed start only temporarily. If it is
// lost, keep asking for a start even when a preference change clears flow.
const locationDrafts=new WeakSet()
const needsOrigin=()=>locationDrafts.has(d)&&!fix&&!flow.located
const isMapDraft=()=>!!realMap?.previewOnly?.()
const diy=preferences({api,run,render:renderPreferences,previewOnly:isMapDraft,reset:async()=>{
 await reset()
 if(needsOrigin())go(quick()?'home':'smart')
}})
const snapshot=()=>JSON.stringify({...cleanDraft(d),...diy.payload(quick()),startNow:rolling()})
function renderPreferences(){
 if(quick()&&flow.snapshot&&flow.snapshot!==snapshot())flow.grant=null
 render()
}
const current=()=>!flow.incomplete&&sameRef(api.app.ref,flow.ref)&&!flow.originChanged&&flow.snapshot===snapshot()&&api.app.ref.expires>Date.now()
const primary=(p,t,k,f)=>button(p,t,k,f,'primary')
const link=(p,t,k,f)=>button(p,t,k,f,'link')
const bar=p=>el(p,'div','sheetbar')
const noteSmall=(p,t)=>el(p,'p','compact',t)
const showError=(p,t)=>{let n=p.querySelector('.problem')||el(p,'div','problem');n.setAttribute('role','alert');n.textContent=t;n.scrollIntoView({block:'nearest'})}
const action=(fn,label)=>()=>run(fn,label)
function legacy(target){
 if(target==='walk'&&realMap?.enterWalk?.()){remembered=null;clearFlow();clearTimeout(expiryTimer);return}
 realMap?.stop()
 location.assign((live?'/experience/index.html':'/experience/')+'#batch-'+target)
}
const oldPage=()=>legacy('walk')
const menu=(title,text,label,fn,key='proceed')=>modal(title,(p,end)=>{
 el(p,'p','',text)
 const b=bar(p);button(b,'返回','dismiss',end)
 primary(b,label,key,()=>{end();return fn()})
})
function changed(){issue=null;repair=null}
function go(screen){
 close();notice('');page=screen;expanded=false;focus=-1;full=false
 render()
}
function clearFlow(){
 flow={};paused=null;fix=null;issue=null;repair=null;planIndex=index=0;delete smart.quota
}
async function reset(){
 releaseOldPlan()
 await api.discard()
 clearFlow()
}
function restartPlan(){
 if(quick()||!issue?.quota?.canRestart)return
 if(flow.located||fix)return origin()
 menu('保留条件另开规划？','保留当前填写的起点、时间和全部活动。旧规划的地点选择、路线和确认资格会失效。新规划重新匹配地点，消耗剩余额度，无需再次调用 AI。','保留条件并继续',action(async()=>{
  await reset()
  remembered=null
  await resolve()
 }),'confirm-restart')
}
function directRepair(err){
 issue=err
 go('review')
 const i=d.activities.findIndex(a=>a.id===err.activityId)
 if(i>=0)return editStop(context(),i,err)
 if(err.field==='start')return origin(d.start,err)
 if(['end','endMode','date','depart','durationMinutes','latest','earliest','maxWalk','maxSpend'].includes(err.field))
  return editTime(context(),err)
}
function context(){
 return {main,footer,draft:d,state:smart,run,go,resolve,notice,modal,changed,capabilities:api.app.capabilities,issue,restart:restartPlan,origin:err=>origin(d.start,err),
  async turn(payload){
   releaseOldPlan()
   if(fix||flow.located||needsOrigin())throw Error('请先点顶部起点，改用手动地点后再整理。')
   // A cancelled or declined location may still have an outstanding server
   // reservation. It must never accompany a model turn.
   if(flow.locationReserved)await reset()
   await api.ensure(d.mode)
   const out=await api.business('turn',payload)
   if(out.recovery){paused=out.recovery;go('recovery');throw Error('整理中断，原话仍在。')}
   flow={carry:flow.carry||flow}
   return out
  }}
}
async function run(fn,label='正在核对行程…'){
 if(busy)return
 busy=true
 const wait=$('progress')
 root.setAttribute('aria-busy','true')
 const timer=setTimeout(()=>{wait.textContent=label;wait.hidden=false},180)
 try{await fn()}catch(e){
  if(e.api&&!e.editable&&!e.uncertain&&api.app.ref&&!['SESSION','NONCE','STALE','EXPIRED'].includes(e.code)){
   const before=api.app.ref
   try{
    const latest=await api.sync()
    if(!latest.connected||latest.ref&&!sameRef(before,latest.ref)||active(latest.journey))return go('unknown')
    if(!latest.ref){clearFlow();go(form())}
   }catch{return go('unknown')}
  }
  failure(e)
 }
 finally{clearTimeout(timer);wait.hidden=true;root.removeAttribute('aria-busy');busy=false;watchDeadline()}
}
document.addEventListener('click',e=>{if(busy){e.preventDefault();e.stopImmediatePropagation()}},true)
function failure(e){
 const code=e?.code
 const text=e?.message||'操作未完成，请核对条件。'
 if(e.uncertain||['STALE','SESSION','NONCE','EXPIRED','ACTIVE','LOCKED','STATE','VERSION','REF','PAUSED'].includes(code)){
  interruptionReason=code==='TIMEOUT'?'请求超时。':code==='NETWORK'?'网络连接中断。':''
  go('unknown');return
 }
 if(e.editable&&!sameRef(flow.ref,api.app.ref)){
  if(page==='route'&&api.app.ref?.state==='READY')flow.ref=api.app.ref
  else if(page==='choices')flow.ref=api.app.ref
 }
 const err=e.issues?.[0]||e.issue
 if(code==='WALK_WINDOW'&&page==='route'&&route()){
  flow.windowIssue={route:route(),message:text}
  return go('route')
 }
 if(code==='DATE_PAST')return quick()?askDeparture(true,'请重新确认本次出发时间。'):editTime(context(),{field:'depart',message:text})
 if(!quick()&&err&&page!=='smart'&&(err.activityId||err.quota||['start','end','endMode'].includes(err.field)))return directRepair(err)
 if(code==='MODEL_LIMIT'||code==='LIMIT'||code==='RATE'){
  modal(quick()&&page==='route'&&code==='LIMIT'?'剩余次数不足':'本次可用次数已用完',p=>{
   note(p,text,true)
   if(code==='MODEL_LIMIT')primary(bar(p),'继续手动填写','manual-fallback',()=>go('review'))
   else button(bar(p),'保留条件并返回','stay',close)
  });return
 }
 if(!quick()&&err&&page!=='smart'){
  issue=err;go('review');notice(err.message||text);return
 }
 if(!quick()&&page==='smart'){note(main,text,true);return}
 if(quick()&&transportIssue(code))return travelProblem(code,text)
 if(quick()&&diy.active()&&preferenceGap(code,err)){
  flow.grant=null
  if(page==='route'&&route()){
   return modal('这次调整未生效',p=>{
    note(p,text,true)
    button(bar(p),'保留原路线','diy-keep-route',close)
    link(p,'更改本次必选','diy-repair',()=>{go('home');diy.adjust()})
   })
  }
  issue=err||{field:'preference',message:text,code}
  repair={code,message:text}
  flow.incomplete=true
  return go('problem')
 }
 if(quick()&&code==='TIME_LIMIT')return timeProblem(text,err)
 if(quick()&&['TIME','TIME_FORMAT','DATE'].includes(code))return askDeparture(true,text)
 if(quick()&&['WALK_LIMIT','WINDOW','LENGTH','BUDGET','NO_ROUTE','RESERVE'].includes(code)){
  quickTime(text,code);return
 }
 if(!$('layer').hidden){showError($('layer').querySelector('.scrollbox'),text);return}
 modal('需要核对',p=>{
  note(p,text,true)
  if(['NO_MATCH','START_REF','LOCATION_RENEW','QUERY','START'].includes(code))
   primary(bar(p),'修改起点','repair-start',()=>origin())
  else button(bar(p),'返回修改','back-edit',()=>go(form()))
 })
}
function blockLocatedRetry(){
 d.start=''
 paused={...paused,blocked:'上次使用了临时定位，不能复用。请结束旧规划，手填起点或重新定位。'}
}
function restoreQuick(app){
 const {quickDraft:saved,choice,located}=app.resume
 const same=sameRef(app.ref,flow.ref)
 if(!same){
  clearFlow();remembered=null;priorWalkLimit=null
 }
 paused={...app.resume}
 if(located)return blockLocatedRetry()
 if(saved?.mode!=='quick'){
  paused.blocked='无法核对上次的出行条件。请结束旧规划，核对表单后重新规划。'
  return
 }
 const original=structuredClone(saved)
 instant=app.resume.startNow===true;departurePicked=true
 if(same)Object.assign(d,original)
 else d=drafts.quick={...draftFor('quick'),...original}
 if(!diy.restore(choice,app.diy)){
  paused.blocked='原偏好已更改或暂不可用。请结束旧规划，保留出发条件并重新选择偏好。'
 }else if(located!==false||!original.start?.trim()||!validQuickMinutes(original.minutes)||
   !['walk','bike','shared','transit'].includes(original.transport)||reserveError(original)){
  paused.blocked='无法核对完整的出行条件。请结束旧规划，核对表单后重新规划。'
 }else if(past()){
  paused.blocked='原出发时间已过。请结束旧规划，更新出发时间后重新规划。'
 }
 // A resumed plan/select returns routes without the original candidate groups.
 flow={...flow,ref:app.ref,snapshot:snapshot(),located,grant:null,reopen:true}
}
async function check(open=false){
 const before=api.app.ref
 const initial=!api.app.connected
 let app=await api.sync(open)
 diy.sync(app.diy)
 if(!app.connected){clearFlow();return go('expired')}
 if(app.capabilities.mode!==(live?'live':'demo')||live&&app.capabilities.enabled!==true)throw Error('行程服务暂不可用，请稍后重新连接。')
 if(live&&!realMap){
  const {createRealMap}=await import(handset?'./handset-map.mjs':'./real-map.mjs')
  realMap=createRealMap({api,run,container:map,homePoint,onPick:id=>{expanded=false;pick(id)},onStop:i=>{expanded=false;highlight(i)},
   onOrigin:()=>page==='route'?routePlace():origin(),onToggle:()=>{expanded=!expanded;root.classList.toggle('expanded',expanded);mapView()},notice})
 }
 if(active(app.journey)){clearFlow();return go('active')}
 // Only a fresh document may hydrate submitted public fields. A status read
 // after a lost reply must not overwrite edits made on this page.
 const saved=app.planningDraft
 if(initial&&app.ref&&saved?.mode===app.ref.mode&&saved.start?.trim()&&Array.isArray(saved.activities)){
  d=drafts[saved.mode]={...draftFor(saved.mode),...structuredClone(saved)}
  visited.add(d.mode)
  if(quick()){instant=app.planningStartNow===true;departurePicked=true}
  flow.profileChanged=!diy.restore(app.planningChoice??null,app.diy)
  flow.restored=true
 }
 if(app.resume){
  d=drafts[app.ref.mode];paused=app.resume
  if(quick())restoreQuick(app)
  return go('recovery')
 }
 if(!app.ref){
  clearFlow();return go(quick()?'home':d.activities.length?'review':'smart')
 }
 if(initial&&isMapDraft()){
  d=drafts[app.ref.mode]
  visited.add(d.mode)
  return go(quick()?'home':'smart')
 }
 if(before&&sameRef(before,app.ref)&&flow.ref&&current()){
  return go(route()?'route':flow.groups?.length?'choices':form())
 }
 if(before&&sameRef(before,app.ref)&&app.editable)return go(form())
 go('stale')
}
function switchMode(mode){
 if(mode===d.mode)return
 const swap=()=>{
  diy.clearRequired()
  const before=d;d=drafts[mode]
  if(!visited.has(mode)&&before.start)d.start=before.start
  visited.add(mode)
  go(quick()?'home':'smart')
 }
 if(!api.app.ref)return swap()
 if(isMapDraft())return run(async()=>{await reset();swap()})
 const temporary=diy.payload(quick()).requiredKeys?'本次必选调整也会清除。':''
 menu('切换规划方式？','保留两边填写的条件。当前候选、临时位置和核验结果将失效。'+temporary,'保留条件并切换',action(async()=>{await reset();swap()}))
}
function goBack(){
 if(expanded){expanded=false;return render()}
 if(page==='route')return go(flow.groups?.length?'choices':form())
 if(page==='choices')return go(form())
 if(page==='review')return go('smart')
 if(page==='problem')return go(form())
 go(quick()?'home':'smart')
}
function leave(target='records'){
 const visitOld=()=>legacy(target)
 if(api.app.ref)return menu('前往记录与设置？','离开将结束这次未确认的规划，未保存的条件也会离开本页。','结束规划并前往',action(async()=>{await reset();visitOld()}))
 if(drafts.itinerary.activities.length||smart.words||drafts.quick.start!=='什刹海地铁站'||drafts.quick.minutes!==45||drafts.quick.theme!=='water')return menu('前往记录与设置？','未保存的输入仅在当前页面保留。','继续',visitOld)
 visitOld()
}
function settings(){
 modal('设置与隐私',p=>{
  note(p,live?'北京实景 · 高德地图、地点、步行、骑行和公交路线。勾选同意本轮发送后才会使用 DeepSeek。':'地图、地点、定位、模型与步行时间均使用离线样例。仅供体验，不可导航。')
  el(p,'p','',(live?'高德路线仅供本次行程临时展示，行程结束后清除。':'本次服务使用独立的内存数据库。关闭服务后记录清空。')+'请只输入公开地点，不要填写住址、联系方式。')
  const list=el(p,'div','rows')
  if(handset)row(list,'用户协议与隐私政策','查看服务说明、数据用途和第三方政策','privacy',()=>document.dispatchEvent(new Event('cw-privacy')),'info')
  row(list,'手动选择起点','不需要设备定位','manual-origin',()=>origin())
  row(list,'我的偏好','管理自己创建的探索方案','my-diy',diy.manage,'sliders')
  row(list,'待出行计划','查看已保存的出行条件','plans',()=>leave('plans'),'history')
  row(list,'设备记忆与历史推荐',(api.app.memory?.enabled?'已开启记忆':'仅本次会话')+' · 管理授权或清除数据','legacy',()=>leave('memory'),'sliders')
  if(api.app.ref)row(list,'结束当前规划','清空临时地点和路线，保留表单','discard',()=>menu('结束当前规划？',
   diy.payload(quick()).requiredKeys?'出发条件会留在本页，本次必选调整会清除。':'已填写的条件会留在本页。',
   '确认结束',action(async()=>{await reset();diy.clearRequired();go(form())})),'close')
 })
}
function origin(value=d.start,err){
 modal('选择出发地点',(p,end)=>{
  const name=field(p,'北京 · 公开地名','origin-input',typeof value==='string'?value:d.start)
  name.maxLength=60
  if(err?.field==='start'){
   note(p,err.message,true)
   if(err.quota?.canRestart&&!flow.located&&!fix)link(p,'保留条件另开规划','restart-plan',restartPlan)
   name.setAttribute('aria-invalid','true')
   name.addEventListener('input',()=>name.removeAttribute('aria-invalid'),{once:true})
   queueMicrotask(()=>{name.focus();name.scrollIntoView({block:'center'})})
  }
  const examples=el(p,'div','chiplist')
  for(const [i,s] of ['什刹海地铁站','北新桥地铁站','安定门地铁站','前门地铁站','朝阳公园地铁站'].entries())button(examples,s,'example-origin-'+i,()=>{name.value=s;name.focus()},'')
  noteSmall(p,live?'下一步会用高德检索公开地点，请核对具体出入口。':'离线地点覆盖有限。确认后按起点名称匹配具体出入口。')
  primary(bar(p),'使用这个起点','origin-apply',()=>{
   if(!name.value.trim()){showError(p,'请填写出发地名。');name.focus();return}
   if(flow.located){flow.located=false;flow.originChanged=true}
   fix=null;locationDrafts.delete(d);d.start=name.value.trim();changed();end()
   if(!quick())smart.issues=smart.issues?.filter(x=>x.field!=='start')
   go(page==='home'||page==='smart'?page:form())
  })
  if(!live||api.app.capabilities.location)link(p,live?'使用当前位置':'使用模拟定位','locate-here',locationOptions)
 })
}
// Look up the confirmed point when the authorised frame is ready. Neither
// the raw sample nor the conversion receipt belongs in map state.
function homePoint(){
 if(!handset||document.hidden||!['home','smart'].includes(page)||!fix?.startRef||!fix.mapPoint||
    !sameRef(fix.ref,api.app.ref)||fix.crs!=='GCJ-02'||fix.simulated!==false||
    !Number.isFinite(fix.accuracyM)||fix.accuracyM<=0||fix.accuracyM>200||
    !Number.isSafeInteger(fix.expiresAtMs)||fix.expiresAtMs<=Date.now())return null
 const {lng,lat}=fix.mapPoint
 return {lng,lat,expiresAtMs:fix.expiresAtMs}
}
function locationOptions(){
 if(live){
  if(!api.app.capabilities.location)return origin()
  // Use the request start for the local deadline and receipt for the sample
  // offset. Transit time can only shorten the ticket or age the sample.
  const localExpiry=({expiresAtMs,serverNowMs},sentAt)=>Number.isSafeInteger(serverNowMs)
   ?sentAt+Math.min(120000,expiresAtMs-serverNowMs):expiresAtMs
  const preview=isMapDraft()&&api.app.ref
  const reserve=action(async()=>{
   if(api.app.ref&&preview!==api.app.ref)await reset()
   // Invalidate the old origin on screen as well as in memory. Cancelling
   // or failing a fresh capture must never silently route from d.start.
   remembered=null
   locationDrafts.add(d)
   go(page==='review'?'review':quick()?'home':'smart')
   await api.ensure(d.mode)
   const {createBrowserLocator}=await import('/geo/browser-adapter.mjs')
   const locate=createBrowserLocator(window,{allowOwnerDesktop:!handset})
   flow.locationReserved=true
   const sentAt=Date.now()
   const reservation=await api.business('location/reserve',{consent:true})
   const offset=Number.isSafeInteger(reservation.serverNowMs)?reservation.serverNowMs-Date.now():0
   const ticketExpiry=localExpiry(reservation,sentAt)
   const expired=()=>origin(d.start,{field:'start',message:'本次定位凭证已过期。请手动填写或重新定位，其他条件已保留。'})
   const read=action(async()=>{
    if(!reservation.ticket||!(ticketExpiry>Date.now()))return expired()
    const result=await locate({consent:true,signal:AbortSignal.timeout(15000)})
    if(!result.ok)return modal('定位不可用',(p,end)=>{
     el(p,'p','',result.code==='inaccurate'?'精度不足，误差半径超过 200 米。请检查浏览器的精确位置权限，在开阔处重试，或手动选择起点。':result.message)
     const b=bar(p)
     button(b,'返回','dismiss',end)
     primary(b,'手动选择起点','proceed',()=>{end();origin()})
     link(p,'重新定位','retry-location',()=>{end();locationOptions()})
    })
    const expiry=Math.min(ticketExpiry,result.location.capturedAtMs+60000)
    if(!(expiry>Date.now()))return expired()
    const display=handset&&api.app.capabilities.continuous===true&&api.app.capabilities.mapPreview===true
    menu('使用本次位置？',(result.needsReview?'误差可能覆盖相邻街区。':'')+'确认后将本次坐标交给高德转换，作为本轮起点。'+
      (display?'本页临时使用转换点。若已打开或在有效期内打开首页底图，地图会移到起点并用「起」标出。':''),'确认并转换',action(async()=>{
     const convertingAt=Date.now()
     if(convertingAt>=expiry)return expired()
     const location={...result.location,capturedAtMs:result.location.capturedAtMs+offset}
     try{
      const resolved=await api.business('location/resolve',{location,reviewed:true,ticket:reservation.ticket,consent:true,
        ...(display?{displayStart:true}:{})})
      const expiresAtMs=localExpiry(resolved,convertingAt)
      if(!(expiresAtMs>Date.now()))return expired()
      fix={...resolved,expiresAtMs}
     }catch(e){
      if(e.code==='LOCATION_TICKET'||e.code==='STALE'&&[410,422].includes(e.status))return expired()
      throw e
     }
     go(page==='review'?'review':quick()?'home':'smart')
     notice(fix?.mapPoint?'定位成功。可在首页底图查看本次起点。':'定位成功。规划将从本次位置出发。')
    },'正在转换本次位置…'))
   },'正在获取位置，请核对浏览器权限…')
   menu('获取当前位置','请在浏览器中允许单次定位，也可以返回手动填写。','获取一次位置',read)
  })
  return menu('允许本次定位？',(api.app.ref&&!preview?'将结束当前临时规划并收起旧底图，保留已填条件。':'')+'仅取一次浏览器位置。确认使用后才会交由高德进行坐标转换。','同意本次定位',()=>{
   if(preview&&realMap.waitForPreview?.(reserve))return
   return reserve()
  })
 }
 modal('模拟定位',p=>{
  note(p,'仅使用服务内置的模拟坐标，不读取设备位置。选用后两分钟内可匹配。')
  const list=el(p,'div','rows')
  row(list,'使用模拟位置','模拟一次定位成功','locate-allow',()=>takeLocation('allow'),'locate')
  row(list,'定位被拒绝','体验手动选择起点','locate-deny',()=>takeLocation('deny'),'pin')
  row(list,'定位不准确','体验精度不足时的处理','locate-inaccurate',()=>takeLocation('inaccurate'),'info')
 })
}
async function takeLocation(scenario){
 const sample=await locateOnce(scenario)
 if(!sample.ok)return modal('定位不可用',p=>{
  note(p,sample.message,true)
  primary(bar(p),'手动选择起点','origin-fallback',()=>origin())
 })
 const use=action(async()=>{
  if(api.app.ref)await reset()
  await api.ensure(d.mode)
  fix=await api.business('location/resolve',{location:sample.location,reviewed:true})
  close();go(page==='review'?'review':quick()?'home':'smart')
  notice('已使用模拟位置。可随时改为手输起点。')
 })
 if(api.app.ref)return menu('改用模拟位置？','当前临时规划将结束，其他表单条件保留。','改用模拟位置',use)
 return use()
}
function tick(p,label,key,value){
 const l=el(p,'label','check'),x=el(l,'input')
 x.type='checkbox';x.checked=value;x.dataset.testid=key
 el(l,'span','',label);return x
}
function askDeparture(search=false,message=''){
 const fixed=!instant&&!past()
 const recheck=!!(search&&api.app.ref&&(flow.groups||flow.reopen))
 const warning=recheck?'调整后会重新核验，原路线和单站调整可能变更。':''
 departureDialog({fixed,initial:fixed?d:nextDeparture(),message:message+warning,
  onApply:choice=>{
   const before=snapshot()
   instant=choice.now
   departurePicked=true
   Object.assign(d,choice.now?quickDeparture():{date:choice.date,depart:choice.depart})
   if(snapshot()!==before)flow.grant=null
   changed()
   if(!search)return go('home')
   return run(()=>resolve({renew:recheck}),'正在匹配出发地点…')
  }
 })
}
function requestQuick(){
 if(!checkReserve())return
 if(!repair&&current()&&(route()||flow.groups?.length)&&!past())return go(route()?'route':'choices')
 if(!instant&&past())return askDeparture(true,'原出发时间已过，请重新确认。')
 if(instant&&!departurePicked)return askDeparture(true)
 return run(()=>resolve(),'正在匹配出发地点…')
}
function timeProblem(message,details){
 const conflict=durationRepair(d,details)
 modal('这条路线时间不够',p=>{
  const hard=conflict?.deadline
  note(p,conflict?'计入停留和预留时间，预计需要 '+conflict.minutes+' 分钟，'+
   (hard?'比最晚结束时间 '+d.latest:'比可用的 '+d.minutes+' 分钟')+' 多约 '+conflict.over+' 分钟。':message,true)
  if(conflict&&!hard&&validQuickMinutes(conflict.minutes)&&conflict.minutes>d.minutes){
   primary(bar(p),'改为 '+conflict.minutes+' 分钟并重新匹配','extend-duration',action(async()=>{
    d.minutes=conflict.minutes;flow.grant=null;changed();go('home')
    if(!instant&&past())return askDeparture(true,'请更新出发时间。')
    await resolve()
   }))
  }
  if(hard||!conflict&&d.latest)row(p,'修改最晚结束时间',d.latest,'adjust-deadline',()=>quickTime('','latest'),'clock')
  if(d.earliest)row(p,'修改最早结束时间',d.earliest,'adjust-earliest',()=>quickTime('','earliest'),'clock')
  row(p,'自定义时长',d.minutes+' 分钟 · '+ending(d),'repair-duration',()=>quickTime(),'clock')
  if(page==='route'&&route())link(p,'返回调整站点或停留时间','keep-duration',()=>adjust())
  else link(p,'保留原条件，返回修改','keep-duration',()=>go('home'))
 })
}
function quickTime(message='',focusField=''){
 modal('自定义时长',(p,end)=>{
  if(message)note(p,message,true)
  const mins=field(p,'可用时长（分钟）','minutes',d.minutes,'number')
  mins.min=30;mins.max=180
  picks(p,Object.fromEntries(durations.map(n=>[n,n+' 分'])),d.minutes,'custom-mins',k=>mins.value=k)
  const reserve=cycling(d)?rideReserveField(p,d):null
  if(reserve&&focusField==='RESERVE'){reserve.setAttribute('aria-invalid','true');reserve.focus()}
  let finish=d.endMode
  section(p,'结束方式')
  picks(p,{return:'回到起点',free:'就地结束'},finish,'end',k=>finish=k)
  const time=(parent,key,label)=>{
   const input=field(parent,label,key,d[key]?.slice(-5),'time')
   const next=tick(parent,'次日',key+'-tomorrow',d[key]?.startsWith('+1 '))
   return ()=>input.value?(next.checked?'+1 ':'')+input.value:''
  }
  const more=el(p,'details');more.open=!!focusField&&focusField!=='RESERVE'
  el(more,'summary','',transit(d)?'更多时间与步行限制':'更多时间、步行与预算限制')
  const latest=time(more,'latest','最晚结束 · 选填')
  const earliest=time(more,'earliest','最早结束'),target=time(more,'target','理想结束')
  if(['latest','earliest'].includes(focusField))more.querySelector('[data-testid='+focusField+']').focus()
  const limits=el(more,'div','fields'),maxWalk=field(limits,'步行上限（米）','maxWalk',d.maxWalk,'number'),maxSpend=field(limits,'预算（元）','maxSpend',d.maxSpend,'number')
  if(cycling(d)){
   maxWalk.disabled=true
   noteSmall(more,'骑行不使用步行上限，暂不支持限制骑行距离。')
  }
  const avoidPaid=tick(more,'尽量避开收费地点','avoidPaid',d.avoidPaid)
  if(transit(d)){
   maxSpend.disabled=avoidPaid.disabled=true
   noteSmall(more,'公交接驳可限制总步行距离，暂不支持票价上限或免费要求。')
  }else noteSmall(more,'费用与开放情况可能未知，出发前请自行核对。')
  const buttons=bar(p);button(buttons,'取消','cancel-time',end)
  primary(buttons,'应用条件','time-apply',()=>{
   const bad=(msg,e)=>{showError(p,msg);e.setAttribute('aria-invalid','true');e.focus()}
   if(!validQuickMinutes(+mins.value))return bad(quickDurationHint,mins)
   const reserveMinutes=reserve?(reserve.value===''?rideReserveDefault:reserve.valueAsNumber):0
   const problem=reserveError({...d,minutes:+mins.value,reserveMinutes})
   if(problem)return bad(problem,reserve)
   const depart=instant?quickDeparture().depart:d.depart
   if(latest()&&!latest().startsWith('+1 ')&&latest()<=depart){
    more.open=true;return bad('最晚结束应晚于出发，跨日请勾选次日。',p.querySelector('[data-testid=latest]'))
   }
   for(const x of [maxWalk,maxSpend])if(x.value&&(+x.value<0||+x.value>1000000))return bad('上限应在 0 到 100 万之间。',x)
   Object.assign(d,{reserveMinutes,minutes:+mins.value,endMode:finish,earliest:earliest(),target:target(),latest:latest(),
    maxWalk:maxWalk.value===''?null:+maxWalk.value,maxSpend:maxSpend.value===''?null:+maxSpend.value,avoidPaid:avoidPaid.checked})
   if(flow.snapshot!==snapshot())flow.grant=null
   changed();end();go('home')
  })
 })
}
function transportIssue(code){
 return ['NO_TRANSIT_PATH','NO_TRANSIT','TRANSIT_UNSUPPORTED','TRANSIT_ENDPOINT','TRANSIT_SEGMENT_LIMIT',
  'TRANSIT_GAP','TRANSIT_DISTANCE','TRANSIT_PROTOCOL','NO_CYCLING_PATH','RIDE_FORMAT','CYCLING_PROTOCOL',
  'ENDPOINT_OFFSET_EXCEEDED','DISCONNECTED'].includes(code)
}
function travelProblem(code,text){
 const serviceFault=code==='TRANSIT_PROTOCOL'||code==='CYCLING_PROTOCOL'||code==='RIDE_FORMAT'
 const terminal=code==='TRANSIT_ENDPOINT'||code==='ENDPOINT_OFFSET_EXCEEDED'
 const changeTime=transit(d)&&code==='NO_TRANSIT_PATH'
 return modal(serviceFault?'路径资料不完整':terminal?'需要换一个出入口':'未找到可核验的路线',p=>{
  note(p,text,true)
  if(serviceFault)note(p,cycling(d)?'没有找到其他能完整核验的骑行路线。已保留原条件，可换起点或出口后再找路线。':'原条件已保留。服务没有提供完整时间或路线，原地修改时长无法修复。')
  else if(terminal)note(p,'请优先选择临街出入口，避开园区中心或无法通行的位置。')
  else if(changeTime)note(p,'此时段未查到有效乘车段。可以另选出发时间，也可以保留原条件改为步行。')
  if(!serviceFault||cycling(d))row(p,'重新选择起点或出口',d.start,'fix-origin',()=>{go('home');origin(d.start)})
  if(changeTime)row(p,'改出发时间',d.depart,'fix-service-time',()=>{go('home');askDeparture()})
  if(d.transport!=='walk')row(p,'改为步行','重新核验后才能确认','fix-walk',()=>{close();chooseTravel('walk')})
  primary(bar(p),'保留条件返回','back-edit',()=>go('home'))
 })
}
function chooseTravel(mode){
 releaseOldPlan()
 const apply=()=>{
  priorWalkLimit=switchTravel(d,mode,priorWalkLimit)
  remembered=null;clearFlow();go('home')
 }
 const incompatible=mode==='transit'&&(d.maxSpend!=null||d.avoidPaid)?'无法核实公交票价。继续将暂时取消消费限制，切回其他方式时恢复。':
  ['bike','shared'].includes(mode)&&d.maxWalk!=null?'骑行路线不使用步行上限。切回步行时恢复。':''
 if(!api.app.ref&&!incompatible)return apply()
 const change=api.app.ref?'保留起点、时间和兴趣，清除旧路线、临时位置和核验结果。':''
 menu('切换出行方式？',incompatible+change,'确认切换',action(async()=>{if(api.app.ref)await reset();apply()}))
}
function checkReserve(){
 const message=reserveError(d)
 if(!message)return true
 quickTime(message,'RESERVE')
 return false
}
function home(){
 const modes=el(main,'div','modes')
 for(const [key,label,name] of [['quick','城市探索','walk'],['itinerary','智能行程','magic']]){
  const btn=button(modes,label,key,()=>switchMode(key),d.mode===key?'on':'')
  btn.prepend(icon(name,18));btn.setAttribute('aria-pressed',d.mode===key)
 }
 diy.remember(main)
 if(!quick()){diy.home(main,true);return smartInput(context())}
 travelPicker(main,d,chooseTravel)
 section(main,'有多少时间？','自定义时长 ›','time',()=>quickTime())
 picks(main,Object.fromEntries(durations.map(n=>[n,n+' 分'])),d.minutes,'minutes',v=>{d.minutes=+v;changed();render()})
 diy.home(main)
 const topics=el(main,'div','themes')
 Object.entries(themes).forEach(([k,t],i)=>{
  const btn=button(topics,t,'theme-'+k,()=>{diy.fixed();d.theme=k;changed();render()},!diy.active()&&d.theme===k?'on':'')
  btn.prepend(icon(['temple','wave','leaf','market','craft'][i],24));btn.setAttribute('aria-pressed',!diy.active()&&d.theme===k)
 })
 const when=button(main,'','schedule',()=>askDeparture(),'cond');when.append(icon('clock',16))
 el(when,'span','',(instant?'现在出发':d.date.slice(5)+' '+d.depart+' 出发')+' · '+ending(d)+(d.latest?' · '+d.latest+' 前':''))
 when.append('更改',icon('chev',15))
 const ready=current()&&!!route()&&!past()
 const submit=primary(footer,ready?'查看保留的方案':'找一条 '+d.minutes+' 分钟的路线','resolve',requestQuick)
 submit.append(icon('arrow'))
}
function mapView(){
 const mode=page==='route'?'route':page==='choices'?'choices':'home'
 const originText=needsOrigin()?'请重新选择起点':handset&&flow.located&&!fix?'上次匹配的起点':
   fix||flow.located?(live?'本次位置':'本次模拟位置'):d.start
 map.querySelector(':scope > .originbar')?.remove()
 if(live)realMap?.show({draftMode:d.mode,mode,group:group(),selected:flow.picks?.[group()?.key],route:route(),focus,expanded})
 else drawMap(map,{mode,origin:originText,group:group(),selected:flow.picks?.[group()?.key],route:route(),focus,expanded,
  onPick:id=>{expanded=false;pick(id)},onStop:i=>{expanded=false;highlight(i)},onOrigin:()=>mode==='route'?routePlace():origin(),onExample:name=>origin(name),
  onToggle:()=>{expanded=!expanded;root.classList.toggle('expanded',expanded);mapView()}})
 if(mode==='home'&&!expanded){
  const originBar=el(map,'div','originbar')
  const label=button(originBar,'','origin',()=>origin(),'')
  label.append(icon('pin'));el(label,'strong','',originText||'选择出发地');el(label,'small','','起点');label.append(icon('down',16))
  if(!live||api.app.capabilities?.location)glyph(originBar,'locate',live?'单次定位':'模拟定位','locate',locationOptions)
 }
}
function routePlace(){
 modal('起点与终点',p=>{
  const r=route()
  note(p,'从'+r.origin.name+'出发 · '+(rolling()?'以最终确认为准':d.depart))
  el(p,'p','','结束地点为'+(r.end?.name||r.stops.at(-1).name))
  if(r.endMode==='nearby'&&r.endOptions?.length){
   section(p,'其他可选终点')
   for(const [i,x] of r.endOptions.entries())if(x.id!==r.end?.id)
    row(p,x.name,'末段 '+x.meters+' 米 · '+mins(x.seconds)+' 分钟','switch-end-'+i,()=>replaceOne('end',x))
  }
  if(flow.groups?.length)button(bar(p),'重新核对地点','change-places',()=>go('choices'))
 })
}
function requireCurrent(){
 if(!current())throw Object.assign(Error('规划状态已改变。'),{code:'STALE'})
}
async function resolve({renew=false}={}){
 releaseOldPlan()
 if(quick()&&!checkReserve())return
 if(!repair&&current()&&(!quick()||!past())&&(flow.groups?.length||quick()&&route()))return go(route()?'route':'choices')
 if(needsOrigin()||fix&&fix.expiresAtMs<=Date.now())return menu('请重新选择起点','请选择手动起点或重新定位，其他条件会保留。','选择起点',()=>origin())
 if(flow.located&&!fix){
  return menu('上次位置仅适用于旧方案','请先核对手填起点，再按保留的条件重新匹配。','手动核对',()=>origin())
 }
 if(quick()&&instant)Object.assign(d,quickDeparture())
 if(quick()&&past())return askDeparture(true,'原出发时间已过，请重新确认。')
 if(quick()&&d.latest&&!d.latest.startsWith('+1 ')&&d.latest<=d.depart)
  return timeProblem('最晚结束时间 '+d.latest+' 已不晚于出发时间。请修改结束时间，跨日请勾选次日。')
 const reuse=diy.active()&&!fix&&canReuseWalk(flow,d,api.app.ref)
 if(quick()&&api.app.ref&&(flow.groups||flow.reopen)&&!reuse){
  if(!renew)return menu('重新匹配这条路线？','当前候选和已调整的停留将失效。保留新的出发条件，在可用时沿用你确认的出口。','重新匹配',action(async()=>{await reset();await resolve()}))
  await reset()
 }
 const payload=cleanDraft(d)
 if(!payload.start&&!fix)return origin()
 if(fix)payload.start=''
 const old=flow.carry||flow
 await api.ensure(d.mode)
 if(quick())departurePicked=false
 if(reuse)flow.grant=null
 const out=await api.business('resolve',{draft:payload,...(rolling()?{startNow:true}:{}),...diy.payload(quick()),...(fix?{startRef:fix.startRef}:{})})
 flow={carry:old,located:!!fix,snapshot:snapshot(),ref:api.app.ref}
 fix=null
 return receive(out)
}
function bindSelectedStops(){
 if(quick()||!route())return
 flow.activityChoices=Object.fromEntries(route().stops.filter(s=>s.activityId&&s.category).map(s=>[s.activityId,s.id]))
}
function receive(out){
 flow.ref=api.app.ref
 if(out.recovery){
  paused=out.recovery;flow.grant=null
  if(quick()&&flow.located)blockLocatedRetry()
  return go('recovery')
 }
 paused=null
 if(out.groups?.length){
  const old=flow.carry||flow
  const prev=old.groups?old:remembered?.name===d.start&&!flow.located?
   {...remembered,groups:remembered.groups.map(g=>({...g,query:out.groups.find(x=>x.key===g.key)?.query}))}:{}
  const retained=carry(out.groups,prev)
  const activityChoices=locks(d,old)
  flow={groups:out.groups,picks:retained,ref:api.app.ref,snapshot:snapshot(),located:flow.located,activityChoices}
  index=Math.max(0,out.groups.findIndex(g=>!retained[g.key]))
 }
 if(out.adjustment){
  flow.incomplete=out.adjustment.action==='resolve'
  repair=out.adjustment;issue=repair.issue||out.issues?.[0]||{message:repair.message,field:'activities'}
  flow.grant=null;flow.routes=null
  if(quick()&&repair.code==='TIME_LIMIT'){go('home');return timeProblem(repair.message,issue)}
  if(quick()&&transportIssue(repair.code))return travelProblem(repair.code,repair.message)
  if(quick()&&diy.active()&&preferenceGap(repair.code,issue))flow.reopen=flow.incomplete
  if(!quick()&&(issue.activityId||issue.quota||['start','end','endMode'].includes(issue.field)))return directRepair(issue)
  return go('problem')
 }
 issue=null;repair=null
 if(out.groups?.length){
  if(flow.groups.every(g=>flow.picks[g.key])&&remembered?.name===d.start&&flow.groups.every(g=>!g.unresolved)&&!flow.located)
   return plan()
  return go('choices')
 }
 for(const k of ['activityChoices','activityGroups','choices'])if(out[k])flow[k]=out[k]
 const selectedId=out.route?.id??(quick()&&out.selectionFailed?.code==='LIMIT'?route()?.id:undefined)
 if(out.route){
  if(!out.confirmId||!isChecked(out.route))throw Object.assign(Error('核验结果不完整'),{uncertain:true})
  // A replacement resets the candidate pool. Verification only updates one card.
  const previous=out.routes||flow.routes||[]
  const statuses=new Map((out.eligible||[]).map(x=>[x.id,x]))
  if(quick())for(const x of out.unavailable||[]){
   if(x.verificationIssue?.code==='WALK_BUDGET')statuses.set(x.id,x)
  }
  const kept=previous.filter(r=>r.id===out.route.id||statuses.has(r.id))
  const expired=previous.length>kept.length
  if(!kept.some(r=>r.id===out.route.id))kept.push(out.route)
  flow.routes=kept.map(r=>{
   if(r.id===out.route.id)return out.route
   const {walks,verificationIssue}=statuses.get(r.id)
   return {...r,additionalWalks:walks,verificationIssue}
  })
  flow.routeNote=out.replacementError?.message||(expired?'部分备选路线已失效。':'')
  flow.grant={...api.app.ref,id:out.confirmId,routeId:out.route.id}
 }else if(out.routes?.length){
  flow.routes=out.routes;flow.grant=null
  flow.routeNote=[out.selectionFailed?.message,out.supplementOf?'已保留原候选，按新的必选兴趣补查附近地点。':'',out.rideFallback].filter(Boolean).join(' ')
 }
 else throw Object.assign(Error('无法读取结果'),{uncertain:true})
 planIndex=Math.max(0,flow.routes.findIndex(r=>r.id===selectedId));bindSelectedStops();go('route')
 if(out.replacementError)notice(out.replacementError.message)
}
function pick(id){
 const g=group(),p=g.options.find(x=>x.id===id)
 if(!p?.admitted)return notice('此点不可选，请查看下方说明。')
 flow.picks[g.key]=id;render()
 main.querySelector('.row.selected')?.scrollIntoView({block:'nearest'})
}
function amend(g){
 if(g.key==='start')return origin()
 if(g.key==='end')return editTime(context())
 const i=d.activities.findIndex(a=>a.id===g.key)
 if(i!==-1)return editStop(context(),i,g.issue)
 go(form())
}
function choices(){
 const g=group(),many=flow.groups.length>1
 const missing=flow.groups.findIndex(x=>!flow.picks[x.key])
 section(main,g.key==='start'?'从哪里出发？':'核对'+g.label,'修改 ›','repair-place',()=>amend(g))
 if(many){
  const chips=el(main,'div','chiplist')
  for(const [i,item] of flow.groups.entries()){
   const selected=item.options.find(p=>p.id===flow.picks[item.key])
   button(chips,(selected?'✓ ':'')+(item.key==='start'?'起点':item.key==='end'?'终点':item.label),'group-'+i,()=>{index=i;render()},index===i?'on':selected?'':'missing')
  }
 }
 if(g.issue?.message||g.unresolved)note(main,g.issue?.message||'没有找到合适地点，请修改这一项。',true)
 const rows=el(main,'div','rows')
 g.options.forEach((p,i)=>{
  const b=row(rows,p.name,p.matchReason||p.address||p.notes?.[0],'candidate-'+g.key+'-'+i,()=>pick(p.id),null,flow.picks[g.key]===p.id)
  b.prepend(el(null,'i','num',String(i+1)));b.disabled=!p.admitted
 })
 if(!g.options.length)link(main,'改用其他地点','repair-empty',()=>amend(g))
 if(quick()||!many)noteSmall(main,'地图与列表编号对应。请选择实际想走的地点。')
 if(missing===-1)primary(footer,'查看路线方案','plan',action(plan,'正在筛选地点并计算'+travelVerb(d)+'时间…'))
 else primary(footer,flow.picks[g.key]?'继续核对下一处':'请选择'+g.label,'next-place',()=>{
  if(index!==missing){index=missing;render()}
  else if(g.unresolved||!g.options.some(p=>p.admitted))amend(g)
  else showError(main,'请先点选一个可用地点。')
 })
}
async function plan(){
 requireCurrent()
 const same=flow.groups.every(g=>flow.picks[g.key]&&flow.picks[g.key]===flow.choices?.[g.key])
 if(same&&route())return go('route')
 if(quick()&&flow.routes){
  return menu('更换起点并重算？','旧的路线和单站停留会失效，保留其他出行条件。','确认更换',action(async()=>{
   remembered={name:d.start,groups:flow.groups,picks:flow.picks}
   await reset();await resolve()
  }))
 }
 if(!flow.located)remembered={name:d.start,groups:flow.groups.filter(g=>g.key==='start'),picks:{start:flow.picks.start}}
 if(quick()&&past())return askDeparture(true,'请确认新的出发时间，将重新匹配原起点。')
 flow.choices={...flow.picks};flow.routes=null;flow.grant=null
 const out=await api.plan(flow.choices,flow.activityChoices||{})
 return receive(out)
}
function problem(){
 if(quick()&&diy.active()&&preferenceGap(repair?.code,issue)){
  repairPreferences(main,{...issue,message:issue.message||repair.message},{
   start:flow.located?'输入新的公开地点':d.start,origin:()=>origin(),
   adjust:()=>{go('home');diy.adjust()},edit:()=>{go('home');diy.edit()},
   restart:!flow.located&&!fix&&(()=>menu('另开城市探索规划？','保留本次必选和出发条件。之前的候选和核验结果将失效，重新检索会消耗剩余额度。','继续重新检索',action(async()=>{
    await reset();await resolve()
   }),'diy-restart-confirm'))
  })
  primary(footer,'返回更改条件','review-back',()=>go('home'))
  return
 }
 el(main,'h2','',repair?.title||'有一项条件需要调整')
 note(main,issue?.message||repair?.message||'当前路线没有通过核验。',true)
 if(repair?.reason)noteSmall(main,repair.reason)
 const s=d.activities.findIndex(a=>a.id===issue?.activityId)
 const list=el(main,'div','rows')
 if(s>=0)row(list,d.activities[s].place,'修改这一站的地点、到访方式或时段','fix-stop',()=>editStop(context(),s,issue))
 row(list,'调整时间与返程',d.depart+' · '+ending(d),'fix-time',()=>quick()?quickTime():editTime(context(),issue),'clock')
 if(flow.groups?.length&&!flow.incomplete)row(list,'核对候选地点','保留其他匹配结果','fix-groups',()=>go('choices'))
 primary(footer,'返回核对条件','review-back',()=>go(form()))
}
const mins=s=>Math.ceil(s/60)
const rounded=s=>stamp(mins(s)*60)
function replaceOne(activityId,x){
 const r=route()
 menu('改去'+x.name+'？','将核验所选活动和新路线，其他活动保留。确认前不会创建行程记录。','替换并核验',action(async()=>{
  requireCurrent()
  if(!currentGrant()){
   if(!await verify(r)||!currentGrant()||route()?.id!==r.id||page!=='route')return
  }
  return receive(await api.business('replace',{routeId:r.id,activityId,placeId:x.id}))
 }))
}
function highlight(i){
 if(i<0||i>=route().stops.length)return routePlace()
 if(i===focus&&!expanded)return detail(i)
 focus=i;render()
 main.querySelector('.travelrow.selected')?.scrollIntoView({block:'nearest'})
}
function detail(i){
 const r=route(),stop=r.stops[i],t=r.timeline?.[i+1]
 modal(stop.name,p=>{
  if(t)note(p,rounded(t.arrival)+' 到达 · '+rounded(t.finish)+' 离开'+(t.wait?' · 等待 '+mins(t.wait)+' 分钟':''))
  el(p,'h3','',spaceName(stop)+' · '+(stop.space?.purpose||visit(stop.visit))+(stop.stay?' · 停留 '+stop.stay+' 分钟':''))
  if(stop.category)noteSmall(p,'对应需求 · '+stop.category)
  if(stop.space?.evidence)noteSmall(p,stop.space.evidence)
  if(stop.guide?.verified||stop.recommendation){
   const guide=renderStopGuide(p,r,stop)
   if(guide.tagName==='DETAILS')guide.open=true
  }
  else if(stop.content)el(p,'p','',stop.content)
  for(const line of stop.notes||[])noteSmall(p,line)
  primary(bar(p),'修改这一站','edit-one',()=>localEdit(i))
 })
}
function localEdit(i){
 const r=route(),stop=r.stops[i]
 if(!quick()){
  const k=d.activities.findIndex(a=>a.id===stop.activityId)
  const edit=()=>k===-1?go('review'):editStop(context(),k)
  const candidates=flow.activityGroups?.find(g=>g.key===stop.activityId)
  if(!candidates)return edit()
  return modal('调整'+stop.name,p=>{
   row(p,'修改活动要求','保留其余已核对的条件','edit-activity',edit,'sliders')
   section(p,'仅替换这个地点')
   const busyStops=new Set(r.stops.filter(s=>s!==stop).map(s=>s.id))
   const opts=candidates.options.filter(x=>x.admitted&&!busyStops.has(x.id)&&x.id!==stop.id)
   if(!opts.length)noteSmall(p,'当前没有其他合适候选。')
   for(const [j,x] of opts.entries())row(p,x.name,x.matchReason||x.address,'replace-'+j,()=>replaceOne(stop.activityId,x))
  })
 }
 modal('调整第 '+(i+1)+' 站',p=>{
  note(p,stop.name+' · 其他站点和出发条件保持不变。')
  const stay=field(p,'停留时间 · 3–20 分钟','stay',stop.stay,'number')
  stay.min=3;stay.max=20
  picks(p,{'5':'5 分','10':'10 分','15':'15 分','20':'20 分'},stop.stay,'stay',v=>stay.value=v)
  const commit=async remove=>{
   requireCurrent()
   if(!remove&&(!Number.isInteger(+stay.value)||+stay.value<3||+stay.value>20))return showError(p,'停留时间请填写 3 至 20 的整数分钟。')
   const stops=r.stops.map((s,index)=>({index,stay:index===i?+stay.value:s.stay})).filter(o=>!remove||o.index!==i)
   if(!stops.length)return showError(p,'至少保留一站。')
   const result=await api.quickRevise(r,stops)
   return receive(result)
  }
  const removal=removeWalkIssue(r,i)
  if(removal)noteSmall(p,removal)
  else if(r.stops.length>1)button(p,'移除这一站','remove',()=>menu('移除'+stop.name+'？','其他站点和返程要求保留。','确认移除',action(()=>commit(true))),'textdanger')
  const buttons=bar(p);button(buttons,'取消','cancel-edit',close)
  primary(buttons,'应用调整','apply',action(()=>commit(false)))
 })
}
function adjust(){
 modal('调整路线',p=>{
  const r=route()
  section(p,'修改单站')
  const stops=el(p,'div','rows')
  r.stops.forEach((s,i)=>row(stops,(i+1)+' · '+s.name,(s.space?.purpose||visit(s.visit))+' · '+s.stay+' 分钟','adjust-'+i,()=>localEdit(i)))
  const actions=el(p,'div','rows')
  if(flow.groups?.length)row(actions,'更换地点或出口',r.origin.name,'choose-again',()=>go('choices'))
  if(quick())row(actions,'出发时间',rolling()?'现在出发':d.depart,'adjust-departure',()=>askDeparture(true),'clock')
  row(actions,quick()?'时长与返程':'时间与返程',(quick()?d.minutes+' 分钟':d.depart)+' · '+ending(d),'adjust-time',()=>quick()?quickTime():editTime(context()),'clock')
  row(actions,quick()?'更换漫步主题':'核对原需求',quick()?'保留出发条件，重新匹配':'调整活动、时段或顺序','adjust-form',()=>go(form()),'sliders')
 })
}
function walkIssue(r){
 const e=r?.verificationIssue
 if(!quick()||e?.code!=='WALK_BUDGET'||isChecked(r))return ''
 const source=({business:'本次规划',session:'本次体验',user:'个人总额度',project:'服务总额度'})[e.scope]||'当前'
 return e.message?.trim()||source+'的'+travelVerb(r)+'核验次数不足。还需 '+e.needed+' 次，剩余 '+e.remaining+' 次。'
}
async function verify(r){
 requireCurrent()
 if(r.id!==route().id)throw Error('路线已切换，请重新核对。')
 const reason=walkIssue(route())
 if(reason){flow.grant=null;notice(reason);return false}
 if(currentGrant())return true
 flow.grant=null
 const out=await api.select(r.id)
 await receive(out)
 return !out.replacementError&&out.route?.id===r.id
}
function confirmRoute(){
 const r=route()
 const reason=walkIssue(r)
 if(reason)return notice(reason)
 if(past())return quick()?askDeparture(true,'原出发时间已过。'):editTime(context())
 if(outside())return render()
 if(!isChecked(r)){
  return menu('核验当前站序？','将按所列站点和停留要求逐段核验。切换路线会使旧的确认许可失效。','开始核验',action(()=>verify(r),'正在逐段核验…'))
 }
 const timing=rolling()?'点击下方确认时出发，全程约 '+mins(r.total)+' 分钟。'+(transit(r)?'若乘车时刻已过，将按原站序更新并请你核对。':''):'预计 '+rounded(r.finish)+' 结束。'
 menu('确认行程？',(quick()?travelLabel(r)+'。':'')+(transit(r)?transitNotice:cycling(r)?cycleNotice:'')+r.origin.name+'出发，'+r.stops.map(s=>s.name).join(' → ')+'，'+ending(d)+'。'+timing+departureNotice(d,api.app,r,Date.now(),instant),'确认并保存',action(async()=>{
  if(past())return quick()?askDeparture(true,'原出发时间已过。'):editTime(context())
  if(outside())return render()
  if(!await verify(r))return
  if(!currentGrant()||page!=='route')return
  const v=route()
  if(!isChecked(v)||v.id!==r.id||v.finish!==r.finish||v.stops.some((s,i)=>s.id!==r.stops[i]?.id||s.stay!==r.stops[i]?.stay)){
   notice('核验结果已更新，请重新核对。');return
  }
  try{await api.confirm(flow.grant.id)}
  catch(e){
   if(e.code!=='TRANSIT_REFRESH'||!rolling()||!transit(v)||!currentGrant())throw e
   // The stale grant cannot cover a changed timetable. Refresh only this
   // route, under the original budget, then let the user review the result.
   flow.grant=null
   const updated=await api.business('select',{routeId:v.id,confirmActivities:true,refreshTransit:true})
   if(updated.route?.id!==v.id||!updated.summary?.depart)throw Object.assign(Error('请核对最新路线。'),{uncertain:true})
   d.depart=updated.summary.depart
   flow.snapshot=snapshot()
   receive(updated)
   notice('已按原站序更新公交时刻，请核对乘车方案后再确认。')
   return
  }
  diy.clearRequired()
  clearFlow()
  go('active')
 },'正在核验并保存行程…'),'confirm-save')
}
function save(){
 if(flow.located)return notice('本次位置不能保存为出发地点，请切换为公开地名。')
 const enable=!api.app.memory?.enabled
 const temporary=diy.payload(quick()).requiredKeys?'待出行使用原方案，本次必选调整不会保存。':''
 menu('存为待出行计划？',temporary+(enable?'将启用本设备记忆，保留公开条件、历史、到站进度、评价和偏好。':'')+'只保存可重建的出行条件，不保存原话、路线或城市探索的单站调整。预览将结束，恢复时重新核验。'+(live?'设备记忆可在设置中关闭。':'停止服务后数据清空。'),enable?'同意启用并保存':'保存计划',action(async()=>{
  requireCurrent()
  if(enable)await api.request('memory/enable',{consent:true})
  if(!api.app.memory?.enabled||api.app.memory.persistFailed)throw Error('设备记忆不可用，请保留当前条件。')
  await api.request('requests/save',{draft:cleanDraft(d),consent:true,...(diy.ref()?{preference:diy.ref()}:{})})
  await reset();diy.clearRequired();go('saved')
 }),'save-yes')
}
function recommendations(){
 const r=route(),checked=isChecked(r),limited=walkIssue(r)
 const head=el(main,'div','bt')
 el(head,'h2','',r.diy?.name||(quick()?themes[d.theme]+(transit(d)?'公交出行':cycling(d)?'骑行':'漫步'):r.title))
 link(head,'调整路线','adjust',adjust).prepend(icon('sliders',16))
 if(transit(r))noteSmall(main,transitNotice)
 if(rolling())noteSmall(main,'现在出发 · 以最终确认时刻为准。'+(transit(r)?'乘车时刻过期时将重新核验。':'比较路线不会占用游览时间。'))
 if(cycling(r))noteSmall(main,'总时长已含全程预留，预留时间不分摊到单站。'+cycleNotice)
 noteSmall(main,flow.routes.length>1?'共 '+flow.routes.length+' 条 · 下滑比较，点选切换地图与时间表':limited?'当前有 1 条方案，仅可预览':'当前有 1 条可用方案')
 if(quick()&&Number.isFinite(r.diy?.score))noteSmall(main,'兴趣覆盖按所选权重计算，满分 100 分。同一兴趣只在首次遇到时加分。')
 if(checked&&r.stops.some(s=>s.space?.kind==='area'))noteSmall(main,'地图圆圈表示建议探索范围，实际边界以现场为准。')
 if(checked&&r.stops.some(s=>s.space?.kind==='line'))noteSmall(main,'街段按到访点定位，仅高亮核实过的同名路段。')
 if(flow.routeNote&&!flow.routes.some(item=>walkIssue(item)===flow.routeNote))note(main,flow.routeNote,true)
 const deck=el(main,'div','route-deck')
 for(const [i,item] of flow.routes.entries()){
  const yes=isChecked(item),chosen=i===planIndex,reason=walkIssue(item)
  const option=el(deck,'div','route-option')
  const card=button(option,'','route-'+i,()=>{
   if(planIndex===i)return
   const top=main.scrollTop
   flow.grant=null;planIndex=i;bindSelectedStops();focus=-1;expanded=false
   render();main.scrollTop=top
   main.querySelector('.route-choice.chosen')?.scrollIntoView({block:'nearest'})
  },'route-choice'+(chosen?' chosen':''))
  card.setAttribute('aria-pressed',chosen)
  const line=el(card,'span','route-top')
  el(line,'b','',(chosen?'✓ ':'')+item.title)
  el(line,'span',yes?'ok':'pending',yes?(live?'高德已核验':'离线已核验'):reason?'仅可预览':'待核验')
  el(card,'span','path-text',[item.origin.name,...item.stops.map(s=>s.space?.meetingOnly?s.name+'周边（集合点）':s.name),...(item.end?[d.endMode==='return'?'回到起点':item.end.name]:[])].join(' → '))
  const other=i>0&&item.title!=='兴趣优先'&&item.stops.find(s=>!flow.routes[0].stops.some(t=>t.id===s.id))
  const why=item.reason?.replace('，保留至少八成基础兴趣收益。','，兼顾你的主题。')
  if(why)el(card,'span','route-reason',why+(other?' 与首条相比可看'+other.name+'。':''))

  if(quick())el(card,'span','travel-detail',travelLabel(item)+(yes&&(cycling(item)||transit(item))?' · '+movement(item):''))
  reasoning(card,item,routeReading,other)
  if(yes)el(card,'span','route-facts',(item.meters/1000).toFixed(2)+' 公里 · '+mins(item.total)+' 分钟 · '+(rolling()?'按 '+stamp(item.timeline[0].finish)+' 出发，约 ':'预计 ')+rounded(item.finish)+' 结束')
  else if(reason)el(card,'span','route-budget',reason).id='route-budget-'+i
  else el(card,'span','route-unknown','核验后显示距离与用时'+(item.additionalWalks?' · 需核验 '+item.additionalWalks+' 段':''))
 }
 el(main,'h3','route-selected',r.title+' · 站点与时间')
 if(limited)note(main,'只能预览站点，暂无'+travelVerb(r)+'时间。'+(flow.routes.some(item=>!walkIssue(item))?'可切换到其他可用路线，或调整站点。':'可尝试调整站点。'),true)
 else if(!checked)note(main,r.warning||'这条路线还需逐段核验，暂不提供预计时刻。',true)
 if(!quick()){
  const absent=d.activities.filter(a=>a.required===false&&!r.stops.some(s=>s.activityId===a.id))
  if(absent.length)note(main,'未安排的可选活动 · '+absent.map(a=>a.place).join('、'),true)
 }
 const sub=el(main,'div','bt')
 el(sub,'small','route-meta',(rolling()?(checked?'预览 '+stamp(r.timeline[0].finish)+' 出发':'确认时出发'):d.depart)+' · '+ending(d)+(d.latest?' · '+d.latest+' 前':''))
 if(checked)link(sub,full?'收起时间表':'逐站安排','details',()=>{full=!full;render()})
 const lines=el(main,'div','timelist')
 for(const [i,s] of [...r.stops,...(r.end?[r.end]:[])].entries()){
  const end=i>=r.stops.length
  const t=checked?r.timeline[i+1]:null,leg=checked?r.legs[i]:null
  const line=el(lines,'div','travelrow'+(focus===i?' selected':''))
  const point=button(line,'','point-'+i,()=>end?routePlace():highlight(i),'point')
  point.setAttribute('aria-pressed',focus===i)
  el(point,'i','num'+(end?' last':''),end?'终':i+1)
  const name=el(point,'span','grow')
  el(name,'strong','',s.name)
  if(!end&&s.recommendation&&(full||focus===i))el(name,'small','',s.recommendation)
  if(s.space?.meetingOnly)el(name,'small','','在此集合，探索周边商铺')
  el(name,'small','',(end?'':spaceName(s)+' · ')+(leg?(cycling(r)||transit(r)?segment(leg,r):'步行 '+mins(leg.seconds)+' 分')+' · ':'')+(end?'到达终点':(s.space?.purpose||visit(s.visit))+(s.stay?' '+s.stay+' 分':''))+(t?.wait?' · 等待 '+mins(t.wait)+' 分':''))
  if(full&&leg){
   const a=d.activities.find(a=>a.id===s.activityId)
   el(name,'small','',[leg.meters+' 米',s.action||s.category,a&&(a.required===false?'可选':'必去'),s.staySource==='user'?'指定停留':'',t.waitReason].filter(Boolean).join(' · '))
  }
  if(t){
   const at=el(point,'span','arrival',rounded(t.arrival))
   if(full&&!end)el(at,'small','',rounded(t.finish)+' 离开')
  }
  if(transit(r))transitParts(lines,leg)
  if(!end)button(line,'修改','edit-stop-'+i,()=>localEdit(i),'arrow')
 }
 if(focus>=0){
  const b=el(main,'div','focusline')
  link(b,r.stops[focus].name+' · 地点详情','detail',()=>detail(focus))
  link(b,'修改这一站 ›','edit-selected',()=>localEdit(focus))
 }
 if(checked&&full)noteSmall(main,movement(r)+' · 停留 '+mins(r.stay)+' 分 · 等待 '+mins(r.wait)+' 分。各段独立取整。')
 const notes=el(main,'details')
 el(notes,'summary','','推荐理由与通行提示')
 for(const text of [r.reason,...(r.issues||[])])if(text)el(notes,'p','',text)
 if(!flow.located&&api.app.memory&&!api.app.memory.unavailable&&Date.parse(d.date+'T'+d.depart+':00+08:00')>Date.now())button(footer,'存为待出行','save',save)
 if(past()||outside()){
  const message=flow.windowIssue?.route===r?flow.windowIssue.message:departureNotice(d,api.app,r,Date.now(),instant)
  note(main,message,true)
  el(footer,'small','preview-note',past()?'出发时间已过':'超出可用时段，仅供预览')
  if(rolling())return primary(footer,'调整时长','preview-time',()=>quickTime(message))
  return primary(footer,quick()?'确认出发时间':'修改出发时间','preview-time',()=>quick()?askDeparture(true,message):editTime(context(),{field:past()?'depart':'date',message}))
 }
 if(limited){
  const blocked=primary(footer,'暂时无法核验','confirm',confirmRoute)
  blocked.disabled=true
  blocked.setAttribute('aria-describedby','route-budget-'+planIndex)
  return
 }
 primary(footer,checked?'确认行程':r.title==='调整后的漫步'?'核验调整':'核验这条路线','confirm',confirmRoute).append(icon('arrow'))
}
function interruption(){
 const activeTrip=api.app.journey
 if(page==='active'){
  el(main,'h2','',activeTrip.state==='CONFIRMED'?'已确认 · 等待出发':transit(activeTrip)?'正在公交出行':cycling(activeTrip)?'正在骑行':'正在行走')
  note(main,'本次行程已保存，不需要再次确认。')
  el(main,'p','',transit(activeTrip)?travelLabel(activeTrip)+'。'+transitNotice:cycling(activeTrip)?travelLabel(activeTrip)+'。'+cycleNotice:'逐站行走、提前结束、行程记录和评价沿用原有体验。')
  primary(footer,'继续当前行程','continue',oldPage)
  return
 }
 if(page==='saved'){
  el(main,'h2','','已存为待出行计划')
  note(main,'恢复时会重新检索并核验。可在原有界面的「待出行计划」查看。')
  button(footer,'回到首页','start-over',()=>go(quick()?'home':'smart'))
  primary(footer,'查看待出行计划','records',()=>legacy('plans'))
  return
 }
 if(page==='unknown'){
  el(main,'h2','','先核对上次结果')
  note(main,(interruptionReason||'回复不完整或规划版本已改变。')+'原输入仍在，未重复提交。请在网络恢复后读取进度。',true)
  primary(footer,'读取当前进度','sync',action(()=>check()))
  return
 }
 if(page==='expired'){
  el(main,'h2','','本次会话已结束')
  note(main,'原输入仍保留在本页。重新连接后需要再次匹配。',true)
  primary(footer,'重新连接','open',action(()=>check(true)))
  return
 }
 if(page==='recovery'){
  el(main,'h2','','上次规划中断')
  note(main,'已完成 '+paused.completed+' 项，剩余 '+paused.remaining+' 项。',true)
  if(quick()&&flow.snapshot){
   el(main,'p','',travelLabel(d)+' · '+d.date+' '+d.depart+' 出发 · '+d.minutes+' 分钟')
   if(diy.active())noteSmall(main,'原偏好 · '+diy.active().name+(diy.payload(true).requiredKeys?' · 保留本次必选':''))
  }
  if(paused.issue?.message)el(main,'p','',paused.issue.message)
  const can=paused.canRetry&&!paused.blocked&&['resolve','plan','select'].includes(paused.action)
  if(can)primary(footer,'续算剩余部分','retry',action(async()=>{
   if(quick()){
    const before=api.app.ref
    const app=await api.sync()
    if(!app.connected||!app.capabilities.enabled||!sameRef(before,app.ref)||
      app.resume?.action!==paused.action)return go('unknown')
    diy.sync(app.diy)
    restoreQuick(app)
    if(paused.blocked||!paused.canRetry)return go('recovery')
   }
   const out=await api.business(paused.action,{retry:true})
   return receive(out)
  }))
  else if(paused.blocked)note(main,paused.blocked+' 未发起续算。',true)
  else el(main,'p','','没有可用的续算机会。可以结束旧规划后修改条件。')
 }else{
  el(main,'h2','','已有未完成的规划')
  if(flow.restored){
   note(main,'已找回上次提交的出行条件。结束旧规划后可以核对、修改并重新匹配。')
   el(main,'p','',d.start+' · '+(rolling()?'现在出发':d.date+' '+d.depart)+' · '+(quick()?d.minutes+' 分钟':d.activities.map(a=>a.place).join(' → ')))
   if(flow.profileChanged)note(main,'原偏好已更改或不可用，请重新选择。',true)
  }else note(main,'已保留本页填写的条件。结束旧规划后可以重新匹配，刷新前未提交的内容无法恢复。',true)
  el(main,'p','','若另一个页面正在规划，请先回到该页面继续。')
 }
 button(footer,'结束旧规划','restart',()=>menu('结束这份规划？','同一会话中其他页面的旧结果会失效。保留本页表单，不会自动重新提交。','确认结束',action(async()=>{
  if(api.app.ref&&d.mode!==api.app.ref.mode&&!d.activities.length)d=drafts[api.app.ref.mode]
  await reset();go(quick()?'home':d.activities.length?'review':'smart')
 })))
}
const titles={choices:'核对地点',route:'路线方案',review:'核对需求',stale:'规划状态',expired:'会话状态',problem:'需要调整',recovery:'中断恢复',unknown:'结果待核对',active:'当前行程',saved:'待出行计划'}
function render(){
 watchDeadline()
 const base=page==='home'||page==='smart'
 const mapped=base||page==='route'||page==='choices'
 top.replaceChildren();main.replaceChildren();main.scrollTop=0;footer.replaceChildren();map.hidden=!mapped
 root.className=(mapped?'mapped':'plain')+(expanded?' expanded':'')
 root.dataset.stage=page
 const left=el(top,'div','left')
 if(base){
  const logo=el(left,'span','logo');logo.append(icon('route',23));el(logo,'i')
  el(left,'strong','word','Citywalk')
 }else{
  if(['choices','route','review','problem'].includes(page))glyph(left,'back','返回','back',goBack)
  el(left,'b','',titles[page])
 }
 const code=expanded?'28':({home:'01',smart:'02',review:'03',route:full?'06':quick()?'05':'30',choices:flow.picks?.[group()?.key]?quick()?'04':'40':'29',problem:'11',active:'36',unknown:'27',recovery:'26',saved:'35'})[page]
 el(left,'span','tag',(code?'T'+code+' · ':'')+(live?'实景':'离线'))
 const right=el(top,'div','left')
 if(base){
  glyph(right,'history','行程记录','history',()=>leave())
  glyph(right,'sliders','设置与隐私','settings',settings)
 }else if(['route','review','choices','problem'].includes(page))glyph(right,'close','回到首页','home',()=>go(quick()?'home':'smart'))
 if(mapped)mapView();else if(live)realMap?.clear();else map.replaceChildren()
 if(base)home()
 else if(page==='review'){
  if(needsOrigin())note(main,'请重新选择起点或再次定位。',true)
  else if(fix||flow.located)note(main,'本轮使用临时位置，匹配时替代下方手填起点。')
  smartReview(context())
 }
 else if(page==='choices')choices()
 else if(page==='route')recommendations()
 else if(page==='problem')problem()
 else interruption()
 document.title=(base?'Citywalk · 城市探索':titles[page]+' · Citywalk')
}
window.addEventListener('pageshow',e=>{if(e.persisted&&root.isConnected)run(()=>check())})
document.addEventListener('visibilitychange',()=>{
 if(!root.isConnected)return
 if(document.hidden){
  const agree=main.querySelector('[data-testid="agree"]')
  if(agree)agree.checked=false
 }else watchDeadline()
})
const started=run(()=>check(true),'正在连接行程服务…')
export async function openEntryMap(click,stillVisible){
 await started
 if(handset&&click?.isTrusted&&stillVisible()&&!busy&&page==='home'&&
   api.app.connected&&!api.app.ref&&!active(api.app.journey)&&api.app.capabilities.mapPreview)
  return realMap?.openInitial(click)
}
