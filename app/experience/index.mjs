import {themes, durations, quickMinutes, validQuickMinutes, quickDurationHint, draftFor, createPlannerClient} from '/planning/client.mjs'
import {instantFeedback,stayHints} from './instant-feedback.mjs'
import {renderStopGuide} from './stop-guide.mjs'
import {myTrips,planCount} from './my-trips.mjs'
import {mountShare} from './recap-share.mjs'
import {TURN_LIMIT, compactTurn, normalizeTurn} from '/planning/turn-input.mjs'
import {quickDeparture,nextDeparture,departureNotice,previewOnly} from './departure.mjs'
import {rideReserveDefault,renderTripClock,confirmedCount,travelMode} from './navigation.mjs'
import {placeRepair,renamePlace} from './place-repair.mjs'
import {replacementButton,replacementPicker} from './replace-place.mjs'
const mapOrigin=document.querySelector('meta[name="cw-map"]')?.content
let desktop,homeStart
import {createGuide} from '/guide/control.mjs'
import {walkMap} from './walk-map.mjs'
import {locateOnce} from '/geo/location.mjs'
import {canNavigate, openNavigation, stationLabel, diagramBadges, transit, hasTransitService, transitNotice, transitParts, cycling, travelChoices, travelLabel, travelVerb, cycleNotice, walkOnly, reserveError, segment, movement, switchTravel} from './navigation.mjs'

const $ = id => document.getElementById(id)
const main = $('work'), actions = $('actions'), dialog = document.querySelector('dialog')
const modes = {quick:'城市探索', itinerary:'智能行程'}
const placeTypes = {named_place:'指定地点',category:'按类别查找'}
const visits = {outside:'外观', inside:'入内', pass:'途经'}
const ending = {free:'就地结束', return:'回到起点', fixed:'指定终点', nearby:'寻找附近的地铁站'}
const active = j => ['CONFIRMED','WALKING','ARRIVED'].includes(j?.state)
const rateable = j => ['FINISHED','EARLY'].includes(j?.state)
const demo = () => app.capabilities?.mode === 'demo'
const id = () => crypto.randomUUID()
const formatTime = value => (value >= 86400 ? '次日 ' : '') +
  [Math.floor(value / 3600) % 24, Math.floor(value / 60) % 60, ...(value % 60 ? [value % 60] : [])]
    .map(n => String(n).padStart(2,'0')).join(':')
const duration = seconds => seconds ? [Math.floor(seconds/60) ? Math.floor(seconds/60)+' 分' : '',
  seconds%60 ? seconds%60+' 秒' : ''].filter(Boolean).join(' ') : '0 分'
const dateLabel = t => new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
let flow = {}
let app = {}, draft, intent, alternate, turnResult, paintIntent, pending = false, stage, noticeTimer, timeout
let review, returnFromTrips, tripSection='records', recalculated=false
let editingWords=false, reviewedTrip, fromHistory=false
let locator, controller, locationFix, bound, locationUsed = false, fixTimer, guide
const bottomMap=walkMap({slot:$('map-slot'),ask,call:mapCall,changed:mapChanged,notify:text=>say(text,true)})
const mapBar=node($('panel'),'div','','map-tools')
const scopeButton=button(mapBar,'全程路线','map-scope',()=>chooseScope($('layout').dataset.mapScope==='overview'?'follow':'overview'))
const foldButton=button(mapBar,'收起地图','toggle-map',()=>{
  $('map-slot').classList.toggle('folded')
  mapChanged()
},'text')
mapBar.hidden=true
if(mapOrigin)try{desktop=(await import('./desktop-map.mjs')).startDesktopMap(mapOrigin,mapChanged)}catch{/* Hand-entry remains available. */}
if(desktop){
  foldButton.remove()
  desktop.host.append(mapBar)
}else $('map-slot').after(mapBar)
$('back').onclick=()=>run(goBack)

function node(parent, tag, text = '', cls = '') {
  const result = document.createElement(tag)
  result.className = cls
  result.textContent = text
  parent.append(result)
  return result
}
function test(el, name) {
  el.dataset.testid = name
  return el
}
function button(root, text, key, handler, cls = 'secondary') {
  const b = test(node(root,'button',text,cls),key)
  b.type = 'button'
  b.onclick = e => run(() => handler(e))
  return b
}
function bottom(text, key, handler) {
  actions.hidden = false
  return button(actions,text,key,handler,'primary wide')
}
function optionList(root, title, key, options, value, onChange) {
  const pick = test(node(node(root,'label',title),'select'),key)
  for (const [value,label] of Object.entries(options)) pick.add(new Option(label,value))
  pick.value = value
  pick.onchange = () => onChange(pick.value)
  return pick
}
function field(root, title, key, data, attr, type = 'text', placeholder = '') {
  const input = test(node(node(root,'label',title),'input'),key)
  input.type = type
  input.value = data[attr] ?? ''
  input.placeholder = placeholder
  input.autocomplete = 'off'
  if (type === 'text') input.maxLength = 60
  if (type === 'number') {
    input.inputMode = 'numeric'
    input.min = 0
  }
  input.oninput = () => {
    data[attr] = type === 'number' ? input.value === '' ? null : input.valueAsNumber : input.value
  }
  return input
}
function check(root, title, key, initial = false) {
  const label = node(root,'label','','check'), input = test(node(label,'input'),key)
  input.type = 'checkbox'
  input.checked = initial
  node(label,'span',title)
  return input
}
function more(root, title, open = false) {
  const details = node(root,'details')
  details.open = open
  node(details,'summary',title)
  return details
}
function say(text, warning = false) {
  clearTimeout(noticeTimer)
  $('notice').hidden = false
  $('notice').textContent = text
  $('notice').className = warning ? 'warning' : ''
  noticeTimer = setTimeout(() => $('notice').hidden = true, 6500)
}
function ask(title, reason, yes = '确认') {
  return new Promise(resolve => {
    $('question').textContent = title
    $('reason').textContent = reason
    $('yes').textContent = yes
    $('no').onclick = () => dialog.close('no')
    $('yes').onclick = () => dialog.close('yes')
    dialog.returnValue = ''
    dialog.onclose = () => resolve(dialog.returnValue === 'yes')
    dialog.showModal()
  })
}
let lastViewport=null,stopClock
function page(name, step, title, text, editable = false) {
  stopClock?.()
  stopClock=undefined
  mapBar.querySelector('[data-testid=map]')?.remove()
  delete $('layout').dataset.ending
  if(!['completed','feedback','trip-detail'].includes(name))lastViewport=null
  paintIntent = null
  main.oninput=main.onchange=main.onclick=null
  if(stage==='details'&&flow.grant){
    const selected=[...main.querySelectorAll('.timeline li')].findIndex(row=>row.matches('.cw-focused,.cw-map-focus'))
    if(selected>=0)flow.pin={routeId:main.querySelector('.timeline')?.dataset.routeId,index:selected}
  }
  if(stage==='routes'&&desktop){
    const map=[...main.querySelectorAll('[data-map-preview]')].findIndex(b=>b.getAttribute('aria-pressed')==='true')
    if(map>=0)flow.mapRoute=map
  }
  guide?.destroy();guide=null
  const keepWalk=active(app.journey)&&['walk','overview','home','history','trip-detail'].includes(name)
  const keepPlan=app.capabilities?.mapPreview&&app.ref&&['edit','groups','routes','details','replace','home'].includes(name)
  if(!keepWalk&&!keepPlan)clearMap()
  stage = name
  $('layout').dataset.stage = name
  const scope=({home:'home',edit:'home',groups:'candidates',replace:'candidates',routes:'overview',details:'overview',
    overview:'overview',walk:app.journey?.state==='WALKING'?'segment':app.journey?.state==='ARRIVED'?'arrived':'overview'})[name]||'hidden'
  $('layout').dataset.mapScope=scope
  $('map-slot').classList.toggle('folded',name==='home'||scope==='hidden')
  desktop?.page(scope!=='hidden')
  if(name==='home')desktop?.home()
  homeStart=null
  mapChanged()
  $('eyebrow').textContent = step
  $('heading').textContent = title
  $('blurb').textContent = text
  $('tools').replaceChildren()
  $('back').hidden=name==='home'
  $('notice').hidden = true
  main.replaceChildren()
  actions.hidden = true
  actions.replaceChildren()
  document.title = title + ' · Citywalk 北京'
  if (editable) button($('tools'),'修改需求','reset',() => canRevise() && name!=='resume' ? reviseDraft() : reset(draft.mode),'text')
  else if (name === 'edit') button($('tools'),'退出','exit',logout,'text')
  $('heading').focus({preventScroll:true})
  window.scrollTo(0,0)
}
// The previous view is a projection of the current order. Never restore old
// server references, one-use location tickets, walk versions or permissions.
function planCurrent(){
  return !!app.ref&&app.connected&&flow.bid===app.ref.bid&&flow.revision===app.ref.revision&&
    flow.nonce===app.nonce&&app.capabilities.enabled!==false&&
    Date.now()<Math.min(app.ref.expires??Infinity,app.expiresAt??Infinity,app.capabilities.until??Infinity)
}
function sameRequest(){
  return planCurrent()&&flow.snapshot===JSON.stringify(draft)&&flow.intent===intent
}
function backToRoute(){
  if(!sameRequest()||!flow.grant)return sync(false,true)
  flow.review=false
  details(flow.grant.route,flow.grant.confirmId)
}
function reopenPlan(name){
  if(!sameRequest())return sync(false,true)
  if(name==='adjust'&&flow.adjustment)return adjustment(flow.adjustment)
  if(name==='groups'&&flow.groups?.length)return groups(flow.groups)
  if(name==='routes'&&flow.routes?.length)return routes(flow.routes)
  if(flow.grant)return backToRoute()
  if(flow.routes?.length)return routes(flow.routes)
  if(flow.groups?.length)return groups(flow.groups)
  return edit()
}
function returnToForm(){
  if(planCurrent())flow.reopen=stage
  editingWords=false
  edit()
}
async function goBack(){
  if(stage==='feedback'&&!await leaveReview())return
  switch(stage){
    case 'edit':
      if(parsed&&!editingWords){
        editingWords=true
        edit()
        return main.querySelector('[data-testid=intent]').focus()
      }
      return ownHandset&&!app.ref?planAgain():welcome(edit)
    case 'details':
      if(flow.sawRoutes)return reopenPlan('routes')
      if(flow.sawGroups)return reopenPlan('groups')
      return returnToForm()
    case 'routes': case 'adjust':
      if(flow.sawGroups)return reopenPlan('groups')
      return returnToForm()
    case 'groups':
      if(flow.review&&flow.grant)return backToRoute()
      if(flow.review&&flow.adjustment){flow.review=false;return adjustment(flow.adjustment)}
      return returnToForm()
    case 'replace':return backToRoute()
    case 'walk':return overview()
    case 'overview':return ownHandset?planAgain():welcome(overview)
    case 'feedback':return fromHistory?historyList(reviewedTrip.tripId):completed(reviewedTrip)
    case 'trip-detail':return $('layout').dataset.ending?walk():historyList()
    case 'history':return returnFromTrips?.()
    case 'completed':case 'terminal':return planAgain()
    case 'resume':return welcome(()=>planCurrent()&&flow.resume?recovery(flow.resume):sync(false,true))
    case 'stale':case 'unknown':return welcome(()=>sync(false,true))
  }
}
async function run(fn) {
  if (pending) return
  pending = true
  $('layout').setAttribute('aria-busy','true')
  try {
    await fn()
  } catch (error) {
    const uncertain = error.uncertain && !error.editable
    if (error.code === 'LOCATION_RENEW') locationUsed = true
    if (error.action==='status'||error.action==='session') {
      // A status read already is the reconciliation step. Don't repeat it
      // on a dead connection or hide the last readable active itinerary.
      if(!stage||!app.connected||!active(app.journey)||app.journey.expiresAt<=Date.now())unknown()
    } else if (uncertain || ['STALE','EXPIRED','SESSION','NONCE','BUSY','VERSION','ACTIVE','STEP','LOCKED'].includes(error.code)
       || (error.api && !error.editable)) {
      try { await sync(false, uncertain) }
      catch { if (uncertain) unknown() }
    }
    // The initial server-side draft may have been created just before validation failed.
    // Render its discard action without dropping typed values or opening another bid.
    if(error.editable&&draft.mode==='itinerary'&&error.issues?.length&&['edit','adjust','groups'].includes(stage)){
      manual=true
      formIssues=error.issues
      main.inert=false
      edit()
      return focusIssue(formIssues[0])
    }
    if (error.editable && stage === 'edit' && app.ref) edit()
    const advice = {
      TIME_LIMIT:'可缩短停留或放宽结束时间。', WINDOW:'请核对停留和到访时间。',
      WALK_LIMIT:'可提高步行上限，或减少要去的地点。', NO_MATCH:'换用公开地标或具体出入口试试。',
      START_REF:'请重新定位或手动输入。', DUPLICATE_PLACE:'请改选地点，或设为回到起点。',
    }[error.code]
    say([error.message || '操作未完成，请稍后重试。',advice].filter(Boolean).join(' '),true)
  } finally {
    main.inert=false
    pending = false
    $('layout').removeAttribute('aria-busy')
  }
}
async function request(action, data = {}, signal) {
  const headers = {'Content-Type':'application/json','X-Citywalk':'v103-product'}
  if (app.nonce) headers['X-CW-Nonce'] = app.nonce
  let res, out
  try {
    res = await fetch('/product/' + action, {
      keepalive:action==='guide/stop',
      method:'POST',headers,body:JSON.stringify(data),redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):
        AbortSignal.timeout(action==='status'||action==='session'||action.startsWith('map/')||action.startsWith('walk/')?10000:60000),
    })
    out = await res.json()
    if (!out || typeof out !== 'object' || Array.isArray(out)) throw new SyntaxError()
  } catch (error) {
    const malformed = error instanceof SyntaxError
    throw Object.assign(Error(malformed ? '响应格式异常，结果待核对。未自动重发。' :
      error.name==='TimeoutError'?'请求超时，结果待核对。未自动重发。':'连接中断，结果待核对。未自动重发。'),
      {action,uncertain:true, code:malformed ? 'RESPONSE_FORMAT' : 'NETWORK'})
  }
  if (!res.ok) {
    const editable = Boolean(out.ref && out.ref.bid === app.ref?.bid)
    if (editable) {
      app.ref = out.ref
      if(flow.revision!==out.ref.revision){
        if(action==='route-revision'||action==='plan'&&stage==='groups'){
          flow.revision=out.ref.revision
          flow.grant=null
          if(action==='plan')flow.routes=null
        }else flow={}
      }
    }
    throw Object.assign(Error(out.message || '请核对当前状态。'),{
      action,api:true, editable, code:out.code, uncertain:res.status >= 500,issues:out.issues,
    })
  }
  return out
}
async function post(path, data = {}) {
  const action = path.replace(/^\/api\//,'')
  if (!app.ref && ['turn','resolve','location/reserve','location/resolve'].includes(action) && !data.retry) {
    const {ref} = await request('new',{mode:draft.mode, op:id()})
    app.ref = ref
    expiry()
  }
  if (!app.ref || draft.mode !== app.ref.mode) throw Error('请重新核对规划状态。')
  const {bid,revision,mode} = app.ref
  const out = await request(action,{...data,bid,revision,mode,op:id()})
  if (out.ref) app.ref = out.ref
  if(action==='turn'){
    // Keep only choice hints across a successful edit in this bid. The new
    // revision has no route, no usable grant and no displayable old POIs.
    const {key,snapshot,activityChoices,confirmedStops,groups,picks,choices}=flow.carry??flow
    flow={carry:{key,snapshot,activityChoices,confirmedStops,picks,choices,
      groups:groups?.map(({key,query})=>({key,query}))}}
  }
  if(action==='location/renew')flow={}
  return out
}
const planner = createPlannerClient(post)
function expiry() {
  clearTimeout(timeout)
  const end = Math.min(app.expiresAt ?? Infinity, app.capabilities?.until ?? Infinity, app.ref?.expires ?? Infinity,
    active(app.journey) ? app.journey.expiresAt : Infinity)
  if (!Number.isFinite(end)) return
  const check = () => {
    if (pending) timeout = setTimeout(check,500)
    else run(() => sync())
  }
  timeout = setTimeout(check,Math.max(1000, end - Date.now() + 250))
}
function unknown() {
  page('unknown','请先核对','暂时无法读取行程','网络恢复后读取当前进度，不会重新提交上次操作。')
  bottom('重新读取','refresh',() => sync(false,true))
}
const demoIntent='先去银锭桥停留10分钟，然后去烟袋斜街停留20分钟，最后到鼓楼大街地铁站结束'
function seed(mode) {
  recalculated=false
  resetComposer()
  review=null
  reviewedTrip=null
  fromHistory=false
  cancelFix()
  locationUsed = false
  alternate = null
  turnResult = null
  draft = draftFor(mode)
  draft.date = new Date(Date.now()+32*3600000).toISOString().slice(0,10)
  intent = ''
  if (!demo()) {Object.assign(draft,nextDeparture());return}
  draft.start = '什刹海地铁站'
  if (mode === 'itinerary') {
    draft.activities.push(activity('银锭桥'))
    draft.activities.push(activity('烟袋斜街',20))
    draft.endMode = 'return'
    intent = demoIntent
  }
}
async function sync(open = false, force = false, signal) {
  const prior = app
  let latest
  try {
    latest = await request(open ? 'session' : 'status',{},signal)
    if (!['demo','live'].includes(latest.capabilities?.mode) || typeof latest.connected!=='boolean' ||
        (latest.connected && !latest.nonce)) {
      if (!paintIntent) return unknown()
      throw Error('暂时无法核对模型状态。')
    }
  } catch (error) {
    if (paintIntent) {
      app.capabilities = {...app.capabilities, model:false, modelState:'unknown'}
      paintIntent()
    }
    throw error
  }
  const fresh = prior.nonce !== latest.nonce || prior.capabilities?.mode !== latest.capabilities.mode
  app = latest
  paintIntent?.()
  expiry()
  $('badge').textContent = demo() ? '离线演示 · 不可导航' : '北京 · 实景规划'
  if (fresh || !app.connected) {
    if(!bottomMap.resumes(app))clearMap()
    seed('quick')
  }
  if (!app.connected) return welcome()
  if (app.ref) {
    if(app.capabilities.enabled===false){
      clearMap()
      flow={}
      // On a provider stop retain only this session's editable text, never a grant.
      if(!fresh&&stage==='edit'&&draft.mode==='itinerary'&&intent){
        cancelFix()
        return edit()
      }
      page('stale','规划已暂停','本次服务已结束','临时结果已停用，手动输入的条件仍在本页。')
      return bottom('放弃旧规划并重填','discard',()=>reset(app.ref.mode))
    }
    if (fresh || prior.ref?.bid !== app.ref.bid || prior.ref?.revision !== app.ref.revision || force) {
      clearMap()
      flow={}
      if (draft.mode !== app.ref.mode) seed(app.ref.mode)
      cancelFix()
      if (app.resume) return recovery(app.resume)
      if (app.editable && app.ref.state === 'DRAFT') {
        locationUsed = Boolean(app.locationUsed)
        edit()
        say(locationUsed ? '上次已取点。请核对表单，使用手输起点或明确重新定位。'
          : '仍在上次规划中，未提交的表单不会保存，请重新核对。')
        return
      }
      page('stale','未完成的规划','请重新核对需求','上次规划尚未确认。临时结果不可恢复，可放弃后重新填写。')
      return bottom('放弃旧规划并重填','discard',() => reset(app.ref.mode))
    }
    return
  }
  if (prior.ref && !fresh && !active(app.journey)) {
    clearMap()
    flow={}
    cancelFix()
    locationUsed = false
    return edit()
  }
  if (active(app.journey)) {
    if (!app.capabilities.walkMap) clearMap()
    if(walkOnly(app.journey))guide?.update(app.journey,app.capabilities)
    const routeChanged=!!prior.journey?.route!==!!app.journey.route
    if(!force&&!fresh&&!routeChanged&&prior.journey?.tripId===app.journey.tripId){
      if(['home','history','trip-detail','feedback'].includes(stage))return
      if(stage==='overview')return overview()
    }
    if (force || fresh || routeChanged || stage !== 'walk' || prior.journey?.tripId !== app.journey.tripId
      || prior.journey?.version !== app.journey.version || prior.journey?.canNavigate !== app.journey.canNavigate) walk()
    return
  }
  if (open) {
    if (!demo() && ['feedback','terminal','completed'].includes(stage)&&!fromHistory) seed(draft.mode)
    return edit()
  }
  if (fresh || force || ['walk','overview','unknown'].includes(stage)||active(prior.journey)) {
    if (rateable(app.journey)) return feedback(app.journey)
    if (app.journey) return terminal(app.journey)
    welcome()
  }
}
function welcome(resume) {
  page('home','北京  /  城市漫步','今天，慢慢走','从一个地铁口出发，去看看街角和水边。')
  node(main,'h2',demo() ? '先试走一条路线' : '开始规划北京行程')
  for (const [i,title,text] of [
    ['01','城市探索','选好起点、主题和时长，挑一条顺路的走法。'],
    ['02','智能行程','列出想去的地方，安排每一站的停留。'],
  ]) {
    const row = node(main,'div','','feature')
    node(row,'span',i,'serial')
    const body = node(row,'div')
    node(body,'h3',title)
    node(body,'p',text)
  }
  node(main,'p',demo()
    ? '当前仅开放离线演示。地点、定位和步行数据均为模拟，不会读取设备位置，无法用于实地出行。'
    : '选定公开地名后，按你的操作向高德请求地点和所选方式的路线。请勿填写住址与个人联系方式。','note')
  button(main,'行程记录','my-trips-home',async()=>{
    if(!app.connected)await sync(true)
    if(app.connected)return openTrips(()=>welcome(active(app.journey)?overview:resume||edit))
  },'secondary wide')
  if(!active(app.journey))button(main,'待出行计划','my-plans-home',async()=>{
    if(!app.connected)await sync(true)
    if(app.connected)return openTrips(()=>welcome(resume||edit),'plans')
  },'text wide')
  if(resume){
    node(main,'p',active(app.journey)?'行程进度已保留。回到总览后可从当前站点继续。':'返回入口不会退出本次体验，临时规划仅在有效期内可用。可返回规划页退出。','hint')
    bottom(active(app.journey)?transit(app.journey)?'继续公交出行':'继续本次漫步':'返回当前体验','continue',resume)
  }else{
    node(main,'p','这里是产品入口，关闭本页即可离开。','hint')
    bottom(demo() ? '进入离线体验' : '进入实景体验', demo() ? 'offline' : 'live', () => sync(true))
  }
}
async function logout() {
  if (!await ask('退出本次体验？',app.memory?.enabled?(demo()?'演示服务关闭时会清空数据。保持启动窗口打开，才能在此浏览器恢复行程。':'本设备将保留已保存的计划、行程记录和偏好。临时路线与定位将清除。'):'当前访客的规划、进度和评价将清除。','确认退出')) return
  await request('logout')
  await sync()
}
async function reset(mode) {
  if (app.ref) {
    if (!await ask('放弃这次规划？','候选、核验结果和定位会失效。手输起点、日期和出发时刻会保留。','放弃并继续')) return
    await stopMap()
    await post('discard')
    app.ref = null
    if (draft.mode === 'itinerary' && !await refreshModel()) return
  }
  cancelFix()
  flow={}
  locationUsed = false
  turnResult = null
  if (draft.mode !== mode) {
    editingWords=false
    const previous = {draft,intent,parsed,touched,spoken,manual,attached,restoredDIY,recalculated,formIssues}
    const {start,date,depart} = draft
    if (alternate?.draft.mode === mode) {
      draft = alternate.draft
      ;({intent,parsed,touched,spoken,manual,attached,restoredDIY,recalculated,formIssues}=alternate)
    } else seed(mode)
    alternate = previous
    if(!parsed&&!attached)Object.assign(draft,{start,date,depart})
  }
  expiry()
  edit()
}

function toggleButtons(root, label, values, attr) {
  node(root,'h3',label)
  const row = node(root,'div','','choices')
  for (const [value,text] of values) {
    const b = button(row,text,attr+'-'+value,() => {
      draft[attr] = value
      if(attr==='theme'&&restoredDIY){attached=restoredDIY=null;edit();return}
      if(attr==='minutes'){if($('notice').textContent===quickDurationHint)$('notice').hidden=true;const input=main.querySelector('[data-testid=custom-minutes]');input.value=value;input.setAttribute('aria-invalid','false')}
      for (const btn of row.children) btn.setAttribute('aria-pressed',String(btn === b))
    },'choice')
    b.setAttribute('aria-pressed',String(!(attr==='theme'&&restoredDIY)&&draft[attr] === value))
  }
  return row
}
function activity(place = '', stay = 10) {
  let n = 1
  while (draft.activities.some(x => x.id === 'a'+n)) n++
  return {id:'a'+n,place,stay,visit:'outside',from:'',to:'',required:true}
}
function timeField(root,title,key,data,attr) {
  const value = data[attr] || ''
  const initial = {at:value.slice(-5)}
  const box = node(root,'div')
  const input = field(box,title,key,initial,'at','time')
  const nextDay = check(box,'次日',key+'-tomorrow',value.startsWith('+1 '))
  input.oninput = nextDay.onchange = () => {
    data[attr] = input.value && (nextDay.checked ? '+1 ' : '') + input.value
    if(attr==='latest'&&data.orderPolicy){
      if(input.value)data.latestSource='user'
      else{delete data.latestSource;refreshLatest(data)}
    }
  }
}
function activities(root) {
  root.replaceChildren()
  node(root,'h3','途中活动 · '+draft.activities.length+' / 4')
  draft.activities.forEach((item,i) => {
    const card = node(root,'div','','activity')
    const top = node(card,'div','','line')
    node(top,'b','第 '+(i+1)+' 站')
    const move = direction => {
      draft.activities.splice(i,1)
      draft.activities.splice(i+direction,0,item)
      if(draft.orderPolicy)draft.orderPolicy='fixed'
      activities(root)
    }
    button(top,'上移','up-'+i,() => move(-1),'text').disabled = !i
    button(top,'下移','down-'+i,() => move(1),'text').disabled = i === draft.activities.length-1
    button(top,'移除','remove-'+i,() => {
      draft.activities.splice(i,1)
      activities(root)
    },'text danger')
    const typeRow=node(card,'div','','pair')
    optionList(typeRow,'活动方式','type-'+i,placeTypes,item.type||'named_place',value=>{
      delete item.action;delete item.activityType
      item.type=value
      if(value==='category'){
       item.searchScope=draft.endMode==='fixed'?'along_route':'near_start'
       item.visit='inside'
       item.staySource??='suggested'
      }else delete item.searchScope
      draft.orderPolicy??='fixed'
      activities(root)
    })
    const required=check(typeRow,'必须安排','required-'+i,item.required)
    required.onchange=()=>{item.required=required.checked;draft.orderPolicy??='fixed'}
    const category=item.type==='category'
    const place=field(card,category?'类别':'地名','place-'+i,item,'place','text',category?'如 菜市场、超市、咖啡店':'如 银锭桥')
    place.oninput=()=>renamePlace(item,place.value)
    if(category){
      optionList(card,'在哪里找','scope-'+i,scopes,item.searchScope||'near_start',v=>item.searchScope=v)
    }
    const row = node(card,'div','','pair')
    optionList(row,'到访方式','visit-'+i,visits,item.visit,value => {
      item.visit = value
      stay.disabled = value === 'pass'
      item.stay = stay.disabled ? 0 : item.stay || 10
      stay.value = item.stay
    })
    const stay = field(row,'停留（分钟）','stay-'+i,item,'stay','number')
    stay.disabled = item.visit === 'pass'
    stay.addEventListener('input',()=>{if(draft.orderPolicy)item.staySource='user'})
    const times = more(card,'限定到访时段',Boolean(item.from || item.to))
    const group = node(times,'div','','pair')
    timeField(group,'最早到访','from-'+i,item,'from')
    timeField(group,'最晚离开','to-'+i,item,'to')
  })
  button(root,'＋ 添加活动','add',() => {
    draft.activities.push(activity())
    activities(root)
    root.querySelector('[data-testid="place-'+(draft.activities.length-1)+'"]').focus()
  },'secondary wide').disabled = draft.activities.length >= 4
}
let restoredDIY=null,parsed=null,attached=null,spoken=[],touched=false,manual=false,formIssues=[]
const scopes={along_route:'沿途',near_start:'起点附近',near_end:'终点附近'}
const freshSmart=()=>({...draftFor('itinerary'),start:'',date:'',depart:'',latest:'',durationMinutes:null,orderPolicy:'flexible'})
function resetComposer(){
  flow={}
  editingWords=false
  parsed=attached=restoredDIY=null
  formIssues=[]
  spoken=[]
  manual=touched=false
}
function refreshLatest(d=draft){
  if(d.mode!=='itinerary'||d.latestSource==='user')return
  if(!d.depart||!d.durationMinutes){
    if(d.latestSource==='derived')d.latest=''
    return
  }
  const [h,m]=d.depart.split(':').map(Number),t=(h*60+m+d.durationMinutes)
  if(!Number.isInteger(t)||t>2879)return
  d.latest=(t>=1440?'+1 ':'')+String(Math.floor(t/60)%24).padStart(2,'0')+':'+String(t%60).padStart(2,'0')
  d.latestSource='derived'
}
function summaryText(d){
  const to=d.endMode==='fixed'?d.end||'待补终点':ending[d.endMode]
  return [(d.date||'待补日期')+' '+(d.depart||'待补时间')+' 出发',
     (d.start||'待补起点')+' → '+to,(d.transport==='walk'?'步行':'出行方式待确认')+(d.durationMinutes?' · '+d.durationMinutes+' 分钟':'')+
     (d.latest?' · '+d.latest.replace('+1 ','次日 ')+' 前结束':'')].join('，')
}
const issueTitles={time:'时间需要调整',place:'地点需要核对',ambiguity:'请确认你的意思',count:'请选择要保留的活动',
  quota:'本次额度不足',network:'连接中断',input:'请核对填写内容'}
const fieldNames={start:'起点',end:'终点',endMode:'结束方式',date:'日期',depart:'出发时间',durationMinutes:'总时长',
  earliest:'最早结束',target:'理想结束',latest:'最晚结束',transport:'出行方式',orderPolicy:'活动顺序',maxWalk:'步行上限',
  maxSpend:'预算',avoidPaid:'收费偏好',activities:'途中活动',intent:'原话',place:'活动地点',stay:'停留时长',
  visit:'到访方式',searchScope:'查找范围',from:'最早到访',to:'最晚离开',required:'必须安排',type:'活动方式'}
const perStop=['place','stay','visit','searchScope','from','to','required','type']
const stopIndex=issue=>draft.activities.findIndex(a=>a.id===issue.activityId)
const tooMany=()=>draft.activities.length>4
function issueTarget(issue){
  const key=issue.field
  if(perStop.includes(key)){
    const i=stopIndex(issue)
    if(i>=0){
      if(key==='stay'&&draft.activities[i].visit==='pass')return 'visit-'+i
      return (key==='searchScope'?'scope':key)+'-'+i
    }
  }
  if(key==='end'&&draft.endMode!=='fixed')return 'endMode'
  if(key==='activities'||perStop.includes(key))return draft.activities.length?'place-0':'add'
  return Object.hasOwn(fieldNames,key)?key:'intent'
}
function revealField(el){
  if(!el)return
  for(let d=el.closest('details');d;d=d.parentElement.closest('details'))d.open=true
  main.querySelector('.repair-target')?.classList.remove('repair-target')
  el.classList.add('repair-target')
  el.focus({preventScroll:true})
  el.scrollIntoView({block:'center'})
}
function focusIssue(issue){
  const target=issueTarget(issue)
  revealField(main.querySelector('[data-testid="'+target+'"]')||main.querySelector('[data-testid=intent]'))
}
function explainIssue(root,issue){
  const box=node(root,'div','','note intent-issue')
  const i=stopIndex(issue)
  node(box,'strong',(issueTitles[issue.kind]||issueTitles.input)+(i<0?'':' · 第 '+(i+1)+' 站'))
  node(box,'p',issue.message)
  for(const fix of new Set(issue.fixes))if(fix!==issue.message)node(box,'small',fix)
  return box
}
function proposalChoice(use){
  if(use){
    draft=structuredClone(parsed.proposedDraft)
    attached=null
    manual=true
  }else formIssues=[]
  parsed={...parsed,draft,rolledBack:false,proposedDraft:null}
  touched=true
  turnResult={state:'ready',text:use?'已带入本轮修改，请核对后再规划。':'已沿用原行程。'}
  edit()
  if(use&&formIssues.length)focusIssue(formIssues[0])
}
function drawIssues(box){
  const proposed=parsed?.proposedDraft
  if(proposed){
    const panel=node(box,'div','','intent-proposal')
    node(panel,'strong','本轮修改尚未应用')
    node(panel,'p',summaryText(proposed),'hint')
    node(panel,'p',proposed.activities.map(a=>[a.action,a.place,visitLabel(a),a.stay+' 分钟'].filter(Boolean).join(' · ')).join(' → '),'hint')
    for(const issue of formIssues)explainIssue(panel,issue)
    button(panel,'带入本轮修改并修正','edit-proposal',()=>proposalChoice(true),'secondary wide')
    button(panel,'沿用原行程','keep-original',()=>proposalChoice(false),'text wide')
    return
  }
  if(tooMany()){
    const count=draft.activities.length
    const panel=node(box,'div','','note intent-issue')
    node(panel,'strong','已保留 '+count+' 项活动，请移除至少 '+(count-4)+' 项')
    node(panel,'p','最多安排 4 项活动，起点和终点另计。选好后再匹配地点。')
  }
  for(const [i,issue] of formIssues.entries()){
    if(issue.kind==='count'&&tooMany())continue
    const panel=explainIssue(box,issue)
    if(issue.kind==='network'||issue.kind==='quota')continue
    const label=fieldNames[issue.field]||'原话'
    button(panel,'修改'+label,'fix-'+i,()=>focusIssue(issue),'text')
  }
}
function drawSummary(){
  const box=$('intent-summary')
  if(!box)return
  box.replaceChildren()
  node(box,'h3','核对这次行程')
  node(box,'p',summaryText(draft))
  if(parsed?.source==='local_rules')node(box,'small','本轮由本地规则整理，请核对地点和时间。')
  if(parsed?.departureMode==='now'){
    const row=node(box,'div','','intent-depart')
    node(row,'small','现在出发，预留 5 分钟核验路线。预计北京时间 '+draft.date+' '+draft.depart+' 出发。')
    button(row,'修改时间','edit-depart',()=>focusIssue({field:'depart'}),'text')
  }
  drawIssues(box)
  if(draft.endMode==='nearby')node(box,'p','最后一站后步行到附近地铁站。核验后可换站，不占用活动停留时间。','hint')
  if(draft.activities.some(a=>/吃|餐|喝/.test(a.action||'')))node(box,'p','按类别查找门店。具体菜品和供应情况需向商户确认。','hint')
  for(const [i,a] of draft.activities.entries()){
    const category=a.type==='category'
    const label=(draft.orderPolicy==='fixed'?(i+1)+' · ':'')+(a.action&&a.action!==a.place?a.action+' · ':'')+a.place+(a.required?'':'（可选）')
    const row=node(box,'div','','intent-stop')
    node(row,'b',label)
    if(tooMany()){
      const omit=button(row,'移除','omit-'+i,()=>{
        draft.activities.splice(i,1)
        markEdited('remove-'+i)
        activities(main.querySelector('.activities'))
      },'text danger')
      omit.setAttribute('aria-label','移除第 '+(i+1)+' 项 '+a.place)
    }
    node(row,'p',[category?(scopes[a.searchScope]||'沿途')+'查找':null,visitLabel(a),
      a.stay?(a.staySource==='suggested'?'建议停留':'停留')+a.stay+' 分钟':null,
      a.from&&a.from.replace('+1 ','次日 ')+' 起',a.to&&a.to.replace('+1 ','次日 ')+' 前离开'].filter(Boolean).join(' · '),'hint')
  }
  const restrictions=[draft.orderPolicy==='fixed'?'按所列顺序':'可优化站序',
    draft.avoidPaid&&'尽量免费',draft.maxSpend!=null&&'预算 '+draft.maxSpend+' 元',draft.maxWalk!=null&&'最多步行 '+draft.maxWalk+' 米']
  node(box,'small',restrictions.filter(Boolean).join(' · '))
  if(!touched){
   const warnings=parsed?.issues?.length?[]:[...new Set(parsed?.questions||[])]
   if(warnings.length)node(box,'p',warnings.join(' '),'note')
   if(parsed?.departureMode!=='now'&&parsed?.inferred?.includes('depart'))node(box,'p','按所说的时段建议 '+draft.depart+' 出发，可在下方修改。','hint')
   else if(parsed?.suggestedTime)node(box,'p','未指定的日期或时刻已给出建议，可在下方修改。','hint')
   if(spoken.length>1&&parsed?.changes?.length)node(box,'p',parsed.changes.join(' · '),'success')
   if(parsed?.unchanged?.length)node(box,'p','沿用原条件 · '+parsed.unchanged.join('、'),'hint')
   const changes=[...(spoken.length===1?parsed?.changes||[]:[]),...parsed?.suggestions||[]]
   if(changes.length)node(more(box,'本轮变更和建议'), 'p',changes.join(' · '),'hint')
  }
}
// A turn's outcome and permission for the next turn are independent. Status
// reads never replay a turn, and the input stays in this page's memory only.
async function refreshModel(){
  const nonce=app.nonce
  try { await sync(false,false,AbortSignal.timeout(5000)) }
  catch { app.capabilities={...app.capabilities,model:false,modelState:'unknown'} }
  return app.connected&&app.nonce===nonce
}
function turnFailure(code,message){
  // Input validation provides a message. Invalid replies are reported as
  // out.reason without a message and may include a local draft.
  if(code==='INTENT_INVALID')code=message?'MODEL_INPUT':'RESPONSE_FORMAT'
  switch(code){
    case 'MODEL_CONSENT':
      return {state:'consent',text:demo()?'尚未同意本轮模拟整理。请先勾选同意。':'尚未同意本轮发送。请先勾选同意，或直接填写详细表单。'}
    case 'MODEL_LENGTH':
      return {state:'length',text:'输入长度超限，尚未发送。请缩短至 '+TURN_LIMIT+' 个字符以内。'}
    case 'MODEL_BUDGET': case 'CONTEXT_LIMIT':
      return {state:'length',text:message||'本轮文字和活动信息合计过长，尚未发送给模型。请精简文字或直接修改表单。'}
    case 'PRIVATE': case 'MODEL_INPUT': case 'LIVE_INPUT':
      return {state:'invalid',text:'本地输入无效，尚未发送给模型。'+(message?.replace(/未发送给模型。$/,'')||'请使用公开地名描述行程。')}
    case 'NETWORK': case 'LIVE_UNKNOWN': case 'MOCK_TIMEOUT':
      return {state:'network',text:'模型网络异常或请求超时，结果尚未确认。已保留原文，未自动重发。'}
    case 'LIVE_REJECTED': case 'RESPONSE_FORMAT':
      return {state:'format',text:'模型响应格式异常，已保留原文。请核对表单中的条件。'}
    case 'MODEL_PAUSED':
      return {state:'paused',text:'本轮未完成，模型授权暂停。已保留原文。'}
    case 'LIVE_STOP':
      return {state:'disabled',text:'外部服务已停止，已保留原文。'}
    case 'MODEL_DISABLED': case 'LIVE_DISABLED':
      return {state:'disabled',text:'本轮未完成，模型服务未开放。已保留原文。'}
    case 'MODEL_LIMIT': case 'LIVE_LIMIT': case 'TURN':
      return {state:'limit',text:message||'本轮模型额度不足，已保留原文。'}
    default:
      return {state:'error',text:message||'未完成本轮整理，已保留原文。请核对表单。'}
  }
}
function usableDraft(d){
  return d?.mode==='itinerary'&&Array.isArray(d.activities)&&typeof d.date==='string'&&
    typeof d.depart==='string'&&typeof d.latest==='string'&&d.activities.every(a=>a&&typeof a.place==='string')
}
function applyTurn(out){
  editingWords=false
  const rejected=String(out.source).startsWith('rejected')
  const next=out.draft
  if(!usableDraft(next)||(out.proposedDraft&&!usableDraft(out.proposedDraft))||
      ['issues','conflicts','missing','questions','changes','suggestions','unchanged'].some(k=>out[k]!=null&&!Array.isArray(out[k])))
    return turnFailure(out.reason||'RESPONSE_FORMAT')
  spoken.push(intent)
  if(!rejected||next.orderPolicy){
    draft=next
    parsed=out
    formIssues=out.issues||[]
    if(!out.rolledBack&&!out.conflicts?.some(k=>['date','depart','latest'].includes(k))&&(!draft.date||!draft.depart)&&!demo()){
      const recommended=nextDeparture()
      if(!draft.depart)draft.depart=draft.date&&draft.date>recommended.date?'10:00':recommended.depart
      if(!draft.date)draft.date=Date.parse(recommended.date+'T'+draft.depart+':00+08:00')<=Date.now()?nextDeparture(Date.now()+86400000).date:recommended.date
      refreshLatest()
      formIssues=formIssues.filter(i=>i.code!=='MISSING'||!['date','depart'].includes(i.field))
      parsed={...out,suggestedTime:true,missing:(out.missing||[]).filter(k=>!['date','depart'].includes(k)),
        questions:(out.questions||[]).filter(q=>!['哪天出发？','几点出发？'].includes(q))}
    }
    touched=false
    attached=null
    manual=Boolean(parsed.missing?.length||parsed.conflicts?.length)
  }
  if(rejected||out.reason){
    const failure=turnFailure(out.reason||'RESPONSE_FORMAT')
    if(out.source==='local_rules'&&!out.rolledBack)failure.text+=' 已用本地规则整理可识别的条件，请核对。'
    return failure
  }
  if(out.rolledBack)return {state:'conflict',text:'本轮修改有冲突，原有行程和输入已保留。请核对后修改。'}
  if(tooMany())return {state:'conflict',text:'全部活动都已保留，请在上方选出最多 4 项。'}
  return {state:'success',text:'本轮结果已成功整理。请核对行程，也可改写上方原文继续调整。'}
}
function showIntent(){
  if(editingWords&&parsed)button(main,'查看已整理的需求','see-summary',()=>{editingWords=false;edit()},'secondary wide')
  else if(parsed||attached||formIssues.length){
    const box=test(node(main,'section','','trip-summary'),'intent-summary')
    box.id='intent-summary'
    drawSummary()
  }
  if(!app.ref&&(parsed||attached||touched||spoken.length))button(main,'重新填写新需求','new-draft',()=>{seed('itinerary');edit()},'text')
  const el=more(main,parsed?'用一句话修改':'说说你的行程',true)
  if(spoken.length) {
    const past=more(el,'本页输入记录 · '+spoken.length+' 轮')
    for(const text of spoken)node(past,'p',text,'hint')
  }
  const input=test(node(el,'textarea'),'intent')
  input.setAttribute('aria-label','本轮需求')
  input.rows=3
  input.setAttribute('aria-describedby','turn-count turn-status turn-capability')
  input.placeholder=parsed?'例如 把超市换成咖啡店，下午两点出发':'例如 明早十点从西黄村地铁站走到古城地铁站，途中找菜市场和超市，两小时'
  input.value=intent
  const count=test(node(el,'small'),'turn-count')
  count.id='turn-count'
  const agree=check(el,demo()?'同意本轮模拟整理，仅在本机处理':'同意将本轮文字和必要的活动结构发给 DeepSeek','agree')
  const share=!demo()&&parsed&&draft.activities.some(a=>a.type==='category')?
    check(el,'本轮另附已有的通用活动类别和顺序，帮助区分修改对象。不附上轮原话、店名或坐标。','share-categories'):null
  function revoke(){
    agree.checked=false
    if(share)share.checked=false
  }
  input.oninput=()=>{intent=input.value;revoke();turnResult=null;paintIntent()}
  agree.onchange=()=>{if(!agree.checked)revoke();turnResult=null;paintIntent()}
  const label=demo()?'模拟整理本轮':parsed?'更新行程':'整理行程'
  const turn=button(el,label,'turn',async()=>{
    let text
    try { text=normalizeTurn(intent) }
    catch(error){
      revoke()
      turnResult=turnFailure(error.code,error.message)
      return paintIntent()
    }
    if(!agree.checked){
      turnResult=turnFailure('MODEL_CONSENT')
      return paintIntent()
    }
    const shareCategories=share?.checked===true
    revoke()
    turnResult={state:'pending',text:demo()?'正在模拟整理本轮需求…':'模型正在处理本轮需求…'}
    paintIntent()
    // Do not allow a response to overwrite concurrent changes to the form.
    main.querySelector('[data-testid=manual-form]').inert=true
    const before=!parsed&&!touched&&!attached&&(!demo()||text!==demoIntent)?freshSmart():structuredClone(draft)
    if(!before.orderPolicy&&(!demo()||text!==demoIntent))before.orderPolicy='flexible'
    let result
    try {
      const out=await planner.turn({draft:before,text,useLLM:true,...(shareCategories?{shareCategories}:{})})
      result=applyTurn(out)
    } catch(error) {
      result=turnFailure(error.code,error.message)
    }
    if(!await refreshModel()||stage!=='edit'||draft.mode!=='itinerary')return
    turnResult=result
    edit()
    const visible=['success','conflict'].includes(result.state)?$('intent-summary'):$('turn-status')
    visible?.scrollIntoView({block:visible?.id==='intent-summary'?'start':'center'})
  },'secondary wide')
  const status=test(node(el,'p'),'turn-status')
  status.id='turn-status'
  status.setAttribute('role','status')
  const capability=test(node(el,'p'),'turn-capability')
  capability.id='turn-capability'
  const refresh=button(el,'重新核对模型状态','turn-refresh',refreshModel,'text')
  paintIntent=(formChanged=false)=>{
    if(formChanged)revoke()
    const cap=app.capabilities
    const service=cap.modelState||(cap.model?'available':'disabled')
    const state=bound||locationUsed?'location':service==='available'&&!cap.model?'unknown':service
    const available=state==='available'
    const processing=turnResult?.state==='pending'
    turn.disabled=agree.disabled=processing||!available||tooMany()
    turn.textContent=processing?'正在整理…':label
    if(share)share.disabled=turn.disabled
    if(!available)revoke()
    input.readOnly=processing
    count.textContent=compactTurn(intent).length+' / '+TURN_LIMIT+' 个字符（整理空白后）'
    let feedback=turnResult
    if(!feedback&&(intent||agree.checked)){
      try { normalizeTurn(intent) }
      catch(error){ feedback=turnFailure(error.code,error.message) }
    }
    feedback??=agree.checked?{state:'ready',text:'已同意本轮整理，修改文字后需重新勾选。'}:turnFailure('MODEL_CONSENT')
    input.setAttribute('aria-invalid',String(['length','invalid'].includes(feedback.state)))
    status.dataset.state=feedback.state
    status.textContent=feedback.text
    status.hidden=!available&&feedback.state==='consent'
    status.className=feedback.state==='success'?'success':['ready','consent','pending'].includes(feedback.state)?'hint':'note'
    capability.dataset.state=state
    capability.hidden=processing
    capability.className=available?'hint':'note'
    const reason={
      location:'本次已取点，请直接调整表单。',
      held:'模型授权暂停。请使用详细表单或城市探索。',
      limit:'模型额度不足。请使用详细表单或城市探索。',
      business_limit:'本次规划的模型额度已用完。请用详细表单继续本次规划。',
      disabled:cap.enabled===false?'本次服务已停止，可复制本轮文字。':'模型服务未开放。可先填写详细表单，待服务恢复后再核对。',
      unknown:'暂时无法核对模型状态。网络恢复后请重新核对，也可先填写详细表单。'
    }[state]
    capability.textContent=tooMany()?'请先选出最多 4 项活动，再继续整理。':reason||(turnResult&&!['pending','success','consent'].includes(feedback.state)
      ?'仍可修改后重新勾选同意，在本次规划中重试，或直接填写详细表单。'
      :'每轮单独同意，也可直接填写详细表单。')
    refresh.hidden=processing||available||state==='location'
  }
  paintIntent()
}
const memoryNotice=()=> '本设备将记住公开出行条件、行程记录、手动到站进度、评价和 DIY 偏好。是否参考历史评价单独选择。'+
  (demo()?'离线演示只在本次服务内保留数据和模拟路线，关闭启动窗口后会清空。':
   '不保存定位或高德原始路线。恢复凭据最长有效 30 天，受服务开放和授权时段限制。'+
   (desktop?'凭据由当前 Windows 用户加密保管。':'凭据保存在当前浏览器，清除站点数据或换设备可能失去访问。'))
async function savePlan(endPreview){
 const enable=!app.memory.enabled
 const text=summaryText(draft)+'。'+(enable?memoryNotice():'')+
   '仅保存公开出行条件。'+(endPreview?'本次预览将结束。':'')+'出发前需要重新检索和核验。'
 if(!await ask('保存为待出行计划？',text,enable?'同意启用记忆并保存':'保存计划'))return
 if(enable)app.memory=(await request('memory/enable',{consent:true})).memory
 if(!app.memory.enabled||app.memory.persistFailed)throw Error('本设备记忆暂时不可用，已保留当前输入。')
 const input=structuredClone(draft)
 if(input.endMode!=='fixed')input.end=input.endMode==='nearby'?'地铁站':''
 const out=await request('requests/save',{draft:input,consent:true,...(restoredDIY?{preference:restoredDIY.ref}:{})})
 app.memory=out.memory
 if(endPreview){
   await stopMap()
   await post('discard')
   app.ref=null
   seed(draft.mode)
   expiry()
 }
 edit()
 say('已保存到「待出行计划」，出发前可恢复并重新核验。')
}
function savedChoices(){
 const m=app.memory
 if(!m)return
 if(m.unavailable){node(main,'p','当前无法读取设备记忆。仍可临时规划。','note');return}
 const plans=node(main,'section','','upcoming')
 button(plans,'待出行计划 · '+planCount(m)+' 份','my-plans',()=>openTrips(edit,'plans'),'text wide')
 if(!bound&&!locationFix)button(plans,attached?'另存为待出行计划':'保存为待出行计划','save-request',()=>savePlan(false),'secondary wide')
 node(plans,'small','先保存条件，出发前再核验。走过的行程在右上角「行程记录」。')
 const root=more(main,m.enabled?'本设备记忆与偏好 · 已开启记忆':'在本设备保留历史和偏好')
 if(m.persistFailed)node(root,'p','本设备凭据写入失败，关闭浏览器后可能无法恢复。','note')
 const note=memoryNotice()
 node(root,'p',note,'hint')
 const change=async action=>{
   const enable=action==='enable'
   if(!await ask(enable?'启用本设备记忆？':'停止在本设备恢复？',enable?note:'恢复凭据将失效，当前会话结束或到期后清除历史和计划。'))return
   const result=await request('memory/'+action,{consent:true})
   app.memory=result.memory
   attached=null
   edit()
   say(enable?'本设备记忆已启用。':'本设备记忆已停用。')
 }
 if(!m.enabled)button(root,'同意并启用记忆','enable-memory',()=>change('enable'))
 else{
   if(!demo())node(root,'p','最晚恢复至 '+dateLabel(m.expiresAt)+'，出发前须重新检索。','hint')
   button(root,'停止本设备恢复','disable-memory',()=>change('disable'),'text')
 }
 if(app.profile&&!app.ref){
   const enabled=!!app.profile.enabled
   button(root,enabled?'停用历史评价推荐':'启用历史评价推荐','personalize',async()=>{
     const state=await request('status')
     if(state.ref||state.profile.enabled!==enabled)return sync(false,true)
     if(!await ask(enabled?'停用历史评价推荐？':'启用历史评价推荐？',enabled?
       '停止参考历史评价，清除常规偏好设置并取消当前 DIY 默认选择。行程与评价仍保留，已保存的 DIY 可以在「我的偏好」中重新选用。':'允许参考已保存的主题感受和常规偏好调整推荐。DIY 可单独选用，设备记忆仍需自行开启。'))return
     await request('preferences',{version:state.profile.version,enabled:!enabled,settings:enabled?{}:state.profile.settings})
     app.profile=(await request('status')).profile
     if(!app.profile.enabled&&restoredDIY)attached=restoredDIY=null
     edit()
   },'text')
 }
 button(root,'清除全部个人数据','erase-all',async()=>{
   if(!await ask('确认清除全部个人数据？','删除历史、评价、偏好及计划，撤销恢复凭据。为防止重复计次，仅保留必要的额度记录。','确认清除'))return
   await request('erase',{confirmation:'ERASE_MY_TEST_DATA'})
   await sync()
 },'text danger')
}
function preferences(quick,parent=main) {
  const schedule = () => '出发与结束 · '+draft.date.slice(5)+' '+draft.depart+' · '+ending[draft.endMode]
  const settings = more(parent,schedule(),
    !quick || Boolean(draft.maxWalk || draft.latest || draft.earliest || draft.target))
  const top = node(settings,'div','','pair')
  const date = field(top,'日期（北京时间）','date',draft,'date','date')
  const depart = field(top,'出发','depart',draft,'depart','time')
  const updateDeadline=()=>{
    refreshLatest()
    const latest=main.querySelector('[data-testid=latest]')
    if(latest)latest.value=draft.latest.slice(-5)
    const tomorrow=main.querySelector('[data-testid=latest-tomorrow]')
    if(!quick&&tomorrow)tomorrow.checked=draft.latest.startsWith('+1 ')
  }
  if(!quick){
   field(settings,'总可用时间（分钟）','durationMinutes',draft,'durationMinutes','number','例如 120').addEventListener('input',()=>{
     draft.orderPolicy??='fixed'
     updateDeadline()
   })
   optionList(settings,'活动顺序','orderPolicy',{flexible:'允许优化站序',fixed:'按清单顺序'},draft.orderPolicy||'fixed',v=>draft.orderPolicy=v)
   if(draft.transport!=='walk')button(settings,'确认改用步行','transport',e=>{
     draft.transport='walk'
     e.currentTarget.textContent='已改用步行'
     e.currentTarget.disabled=true
   })
  }
  const reminder=node(settings,'p',departureNotice(draft,app),'hint')
  date.onchange = depart.onchange = () => {
    updateDeadline()
    reminder.textContent=departureNotice(draft,app)
    settings.querySelector('summary').textContent = schedule()
  }
  if (!demo()) button(settings,'改为约 5 分钟后出发','leave-soon',() => {
    Object.assign(draft,nextDeparture())
    date.value=draft.date
    depart.value=draft.depart
    depart.onchange()
  })
  optionList(settings,'结束方式','endMode',quick ? {return:ending.return,free:ending.free} : ending,draft.endMode,v => {
    draft.end = v==='fixed'?fixedEnd.value:v==='nearby'?'地铁站':''
    draft.endMode = v
    end.hidden = v !== 'fixed'
    settings.querySelector('summary').textContent = schedule()
  })
  const end = node(settings,'div')
  const fixedEnd=field(end,'终点','end',draft,'end','text','如 鼓楼大街地铁站')
  if(draft.endMode==='nearby')fixedEnd.value=''
  end.hidden = draft.endMode !== 'fixed'
  const limits = more(settings,transit(draft)?'时间与步行上限':cycling(draft)?'时间与花费上限':'时间、步行与花费上限',Boolean(draft.latest || draft.maxWalk || draft.maxSpend != null || draft.earliest || draft.target))
  const row = node(limits,'div','','pair')
  if(!cycling(draft))field(row,'最多步行（米）','maxWalk',draft,'maxWalk','number','不限')
  if(!transit(draft))field(row,'预算（元）','maxSpend',draft,'maxSpend','number','不限')
  const times = node(limits,'div','','pair')
  timeField(times,'最早结束','earliest',draft,'earliest')
  timeField(times,'最晚结束','latest',draft,'latest')
  timeField(limits,'理想结束','target',draft,'target')
  for (const [attr,name] of transit(draft)?[]:[['avoidPaid','尽量避开收费地点']]) {

    const c = check(limits,name,attr,draft[attr])
    c.onchange = () => draft[attr] = c.checked
  }
  node(limits,'p','费用与开放条件可能未知，请出发前自行核实。','hint')
}
function cancelFix() {
  clearTimeout(fixTimer)
  controller?.abort()
  controller = locationFix = bound = null
}
function scheduleFix(until) {
  clearTimeout(fixTimer)
  fixTimer = setTimeout(() => {
    if (pending) {
      if (stage==='edit'&&bound?.mapPoint&&bottomMap.active())planningMap()
      return scheduleFix(Date.now()+500)
    }
    cancelFix()
    if (stage === 'edit') {
      planningMap()
      origin()
      say('定位已过期，已恢复手输起点。',true)
    }
  },Math.max(0,until-Date.now()))
}
function origin() {
  const box = $('origin')
  box.replaceChildren()
  const row = node(box,'div','','origin')
  const input = field(row,'从哪里出发','start',draft,'start','text','输入北京的公开地名')
  input.readOnly = Boolean(bound)
  if (bound) input.value = demo() ? '模拟当前位置' : '本次定位'
  input.addEventListener('input',() => {
    controller?.abort()
    planningMap()
    if (locationFix) {
      cancelFix()
      origin()
      $('origin').querySelector('input').focus()
    }
  })
  if (demo() || app.capabilities.location) {
    button(row,locationUsed ? '重新定位' : demo() ? '模拟定位' : '单次定位','locate',locate,'secondary')
  } else node(box,'p','本次仅开放手动起点。','hint')
  if (locationFix || bound) {
    const msg = node(box,'div','','note')
    if (locationFix) {
      const {location,needsReview} = locationFix
      node(msg,'p',(demo() ? '模拟' : '')+'精度约 '+Math.ceil(location.accuracyM)+' 米。'
        +(needsReview ? '误差可能跨街区，请仔细复核。' : '')
        +(demo() ? '确认后模拟转换。' : '确认后将此点提交高德进行坐标转换。')
        +(locationFix.display ? '有效期内，已授权的地图会移到转换后的起点并标出「起」。' : ''))
      button(msg,'使用这个起点','use-location',useLocation)
    } else node(msg,'p','已确认起点，最多有效 2 分钟。'+
      (bound.mapPoint?'仅供本次匹配和已授权地图临时显示。':'仅用于本次匹配。'))
    button(msg,'改用手输','manual',() => {
      cancelFix()
      edit()
      $('origin').querySelector('input').focus()
    },'text')
  } else node(box,'p',demo() ? '演示可试试什刹海地铁站、前门地铁站或银锭桥。' : '请填写公开地标或地铁口，避免私人地址。','hint')
}
function canDisplayStart() {
  const c=app.capabilities
  return ownHandset && !demo() && c.mode==='live' && c.enabled===true && c.continuous===true &&
    c.map===true && c.mapPreview===true && c.location===true
}
async function locate() {
  if (!demo() && app.capabilities.location !== true) throw Error('本次定位未开放。')
  if(flow.groups&&app.ref&&!await restartForChange())return
  if (locationUsed && app.ref) {
    if (!await ask('重新定位？','会结束之前的规划并保留表单，另开一次规划重新取点。','重新定位')) return
    await stopMap()
    await post('location/renew',{consent:true})
    cancelFix()
    locationUsed = false
    origin()
    expiry()
  }
  cancelFix()
  const operation = new AbortController()
  controller = operation
  const {signal} = operation
  const area = $('origin')
  const stop = node(area,'button','取消定位','text')
  stop.type = 'button'
  stop.onclick = () => operation.abort()
  let result, reservation, offset = 0, ticketExpiry = Infinity
  try {
    if (demo()) result = await locateOnce('allow',{signal})
    else {
      if (!window.isSecureContext || window.top !== window || !navigator.userActivation || !navigator.geolocation)
        throw Error('当前页面无法安全定位，请手动填写公开地名。')
      const adapter = await import('/geo/browser-adapter.mjs')
      locator ??= adapter.createBrowserLocator(window,{allowOwnerDesktop:app.capabilities.location === true})
      if (!await ask('允许本次定位？','只获取一个位置，不连续跟踪。先预留一次定位，确认后才会请求坐标转换。','同意本次定位')) return
      const sentAt = Date.now()
      reservation = await post('location/reserve',{consent:true})
      offset = Number.isSafeInteger(reservation?.serverNowMs) ? reservation.serverNowMs-Date.now() : 0
      ticketExpiry = localLocationExpiry(reservation,sentAt)
      locationUsed = true
      if (signal.aborted) return
      // A slow reservation may outlive the trusted tap. Keep its one ticket.
      const expired = () => !reservation?.ticket || ticketExpiry <= Date.now()
      if (!expired() && !navigator.userActivation.isActive &&
          !await ask('继续本次定位？','已预留一次定位。请再次轻触以调用浏览器定位，不会再预留一次。','继续定位')) return
      if (signal.aborted) return
      if (expired()) throw Error('本次定位凭证已过期，请重新定位或手动填写公开地名。')
      result = await locator({consent:true,signal})
    }
    if (signal.aborted) return
    if (!result.ok) throw Error(result.message)
    const deadline = Math.min(result.location.capturedAtMs+60000,ticketExpiry)
    if (!(deadline > Date.now())) throw Error('本次定位已过期，请重新定位或手动填写公开地名。')
    locationFix = {...result,ticket:reservation?.ticket,offset,deadline,display:canDisplayStart()}
    scheduleFix(deadline)
  } finally {
    if (stage === 'edit') origin()
  }
}
async function useLocation() {
  if (!locationFix) return
  if (locationFix.needsReview && !await ask('仍使用这个位置？','误差范围可能覆盖相邻街区，也可以改为手动输入。','继续使用')) return
  if (!locationFix) return
  const {location:sample,ticket,offset,deadline,display} = locationFix
  cancelFix()
  locationUsed = true
  try {
    const sentAt = Date.now()
    if (sentAt >= deadline) throw Error('本次定位已过期，请重新定位或手动填写公开地名。')
    const location = {...sample,capturedAtMs:sample.capturedAtMs+offset}
    const showStart=display && canDisplayStart()
    const resolved = await post('location/resolve',{location,reviewed:true,...(demo() ? {} : {ticket,consent:true}),
      ...(showStart ? {displayStart:true} : {})})
    const expiresAtMs = localLocationExpiry(resolved,sentAt)
    if (!(expiresAtMs > Date.now())) throw Error('本次定位已过期，请重新定位或手动填写公开地名。')
    bound = {...resolved,expiresAtMs}
    if(!showStart)delete bound.mapPoint
    scheduleFix(bound.expiresAtMs)
  } finally { edit() }
}
// As in R1, count from request start for deadlines and receipt for sample age.
// Network latency can only shorten the ticket or age the sample.
function localLocationExpiry(receipt,sentAt) {
  if (!Number.isSafeInteger(receipt?.expiresAtMs)) return 0
  const {expiresAtMs,serverNowMs} = receipt
  return Number.isSafeInteger(serverNowMs)
    ? sentAt+Math.min(120000,expiresAtMs-serverNowMs) : expiresAtMs
}
async function restartForChange(){
  if(!await ask('重新匹配地点？','修改后需放弃本次候选和路线，保留手填条件，重新匹配并核验。','放弃旧路线并继续'))return false
  await stopMap()
  await post('discard')
  app.ref=null
  flow={}
  locationUsed=false
  expiry()
  return true
}
function incomplete(field,message,activityId=null){
  if(draft.mode!=='itinerary')throw Error(message)
  const issue={kind:'input',message,field,activityId,fixes:[]}
  formIssues=[issue,...formIssues.filter(i=>i.field!==field||i.activityId!==activityId)]
  if(stage!=='edit'||!$('intent-summary')){
    editingWords=false
    manual=true
    edit()
  }else drawSummary()
  focusIssue(issue)
  say(message,true)
}
async function resolve({localChange=false}={}) {
  if(draft.mode==='quick'&&reserveError(draft)){
    const reserve=main.querySelector('[data-testid=reserve-minutes]')
    if(reserve){reserve.closest('details').open=true;reserve.focus()}
    throw Error(reserveError(draft))
  }
  if(draft.mode==='itinerary'&&tooMany())return incomplete('activities','请先选出最多 4 项活动。')
  if(sameRequest()&&flow.reopen)return reopenPlan(flow.reopen)
  if(flow.bid&&app.ref&&!planCurrent())return sync(false,true)
  if(!localChange&&parsed&&intent!==spoken.at(-1)){
    if(!await ask('按当前表单规划？','原话有修改，还没有重新整理。本次只按已核对的表单继续，未整理的文字不会用于规划。','按表单继续'))return
    if(planCurrent()&&flow.reopen&&flow.snapshot===JSON.stringify(draft)){
      flow.intent=intent
      return reopenPlan(flow.reopen)
    }
  }
  if(draft.mode==='quick'&&!validQuickMinutes(draft.minutes))throw Error(quickDurationHint)
  if (locationFix) throw Error('请先确认定位或改用手动输入。')
  if (bound && bound.expiresAtMs <= Date.now()) {
    cancelFix()
    edit()
    throw Error('定位已过期，请重新定位或手动输入。')
  }
  if(!demo()&&draft.mode==='itinerary')draft.orderPolicy??='fixed'
  refreshLatest()
  const payload = structuredClone(draft)
  payload.start = bound ? '' : payload.start.trim()
  payload.end = payload.endMode === 'fixed' ? payload.end.trim() : payload.endMode==='nearby'?'地铁站':''
  if (!bound && !payload.start) return incomplete('start','请填写出发地点。')
  if(!bound&&flow.located&&!await ask('确认手输起点？','之前的定位仅能用于上一次匹配。修改条件后将从“'+payload.start+'”出发，也可返回表单重新定位。','使用手输起点')){
    if(stage!=='edit'){manual=true;edit()}
    return
  }
  if (payload.endMode === 'fixed' && !payload.end) return incomplete('end','请填写结束地点。')
  if (payload.mode === 'itinerary'){
    if(!payload.activities.length)return incomplete('activities','请至少添加一项活动。')
    const missing=payload.activities.find(a=>!a.place?.trim())
    if(missing)return incomplete('place','请填写活动地点或类别。',missing.id)
  }
  if (!demo()) {
    let acceptedNow=false
    if(payload.mode==='quick'&&!(Date.parse(payload.date+'T'+payload.depart+':00+08:00')>Date.now())){
      if(!await ask('现在出发？','原出发时间已过。确定后将按现在向高德重新匹配地点，其他条件不变。','确定'))return
      acceptedNow=true
      const current=quickDeparture()
      Object.assign(payload,current);Object.assign(draft,current)
      const date=main.querySelector('[data-testid=date]'),depart=main.querySelector('[data-testid=depart]')
      if(date&&depart){date.value=current.date;depart.value=current.depart;date.onchange?.()}
    }
    if(payload.mode==='itinerary'&&!(Date.parse(payload.date+'T'+payload.depart+':00+08:00')>Date.now()))
      return incomplete(!payload.date||payload.date<nextDeparture().date?'date':'depart','请调整北京出发时间。未发起检索，已保留填写内容。')
    const requireFuture = () => {
      if (Date.parse(payload.date+'T'+payload.depart+':00+08:00') > Date.now()) return
      if(stage!=='edit'){manual=true;edit()}
      const date=main.querySelector('[data-testid="date"]')
      date.closest('details').open=true
      date.onchange()
      date.focus()
      throw Error('请调整北京出发时间。未发起检索，已保留填写内容。')
    }
    requireFuture()
    if (!acceptedNow&&!parsed&&!localChange&&!await ask('匹配地点？','将向高德检索本轮公开地点。请检查起终点和活动名称。','确认匹配')) return
    requireFuture()
  }
  const startRef = bound?.startRef
  if(draft.mode==='quick'&&flow.groups&&app.ref&&!await restartForChange())return
  cancelFix()
  main.inert=true
  let out
  try {
    if(attached&&(startRef||JSON.stringify(draft)!==attached.snapshot))attached=null
    const link={...(attached?{requestId:attached.requestId,requestVersion:attached.requestVersion}:{}),...(restoredDIY?{preference:restoredDIY.ref}:{})}
    out = await planner.resolve({draft:payload,...link,...(startRef ? {startRef} : {})})
  } catch (error) {
    if(startRef||localChange||flow.bid&&!planCurrent()){
      flow={}
      manual=true
      edit()
    }
    throw error
  }
  const previous=flow.carry??flow
  formIssues=[]
  flow={snapshot:JSON.stringify(draft),intent,located:!!startRef,sawGroups:localChange}
  if(startRef)flow.originName=out.groups?.find(group=>group.key==='start')?.options[0]?.name
  updatePlan(out,previous)
  if(!smart()&&parsed&&out.groups?.length&&out.groups.every(g=>{
    const ok=g.options.filter(p=>p.admitted)
    return ok.length===1&&!ok[0].relation&&ok[0].matchConfidence!=='possible'
  })){
    const choices=Object.fromEntries(out.groups.map(g=>[g.key,g.options.find(p=>p.admitted).id]))
    return submitChoices(choices)
  }
  return show(out,true)
}
function markEdited(key){
  if(parsed?.proposedDraft){
    parsed={...parsed,proposedDraft:null,rolledBack:false}
    formIssues=[]
    turnResult=null
  }
  if(parsed&&['date','depart','leave-soon'].includes(key))parsed.departureMode=null
  if(!tooMany()&&turnResult?.state==='conflict')turnResult=null
  formIssues=formIssues.filter(issue=>{
    if(issue.kind==='count')return tooMany()
    if(issue.activityId&&stopIndex(issue)<0)return false
    if(issue.field==='activities'&&(key==='add'||key.startsWith('remove-')))return false
    if(issue.field==='end'&&key==='endMode')return false
    return issueTarget(issue)!==key.replace(/-tomorrow$/,'')
  })
  paintIntent?.(true)
  touched=true
  attached=null
  drawSummary()
}
const previousWalkLimits=new WeakMap()
function restoredTransport(root){
  node(root,'h3','出行方式')
  const options=node(root,'div','','choices')
  for(const [mode,name,selected] of travelChoices(draft)){
    const item=button(options,name,'mode-'+mode,async()=>{
      if(selected)return
      const warning=mode==='transit'&&(draft.maxSpend!=null||draft.avoidPaid)?
        '无法核实公交票价。继续将暂时取消消费限制，切回其他方式时恢复。':
        ['bike','shared'].includes(mode)&&draft.maxWalk!=null?'骑行路线不使用步行上限。切回步行或公交时恢复。':''
      if(warning&&!await ask('切换出行方式？',warning,'确认切换'))return
      if(app.ref&&!await restartForChange())return
      cancelFix()
      flow={}
      attached=null
      previousWalkLimits.set(draft,switchTravel(draft,mode,previousWalkLimits.get(draft)))
      edit()
    },'choice')
    item.setAttribute('aria-pressed',String(selected))
  }
}
function edit() {
  const quick = draft.mode === 'quick'
  page('edit','01  /  规划需求',quick ? '想怎么逛？' : '想去哪里？',
    quick ? '选好起点、主题和时间。' : '说出时间、起终点和想做的事，沿途地点由系统查找。')
  if(!quick&&intent&&app.capabilities.enabled===false){
    turnResult=turnFailure('LIVE_STOP')
    showIntent()
    for(const el of main.querySelectorAll('input,button,select'))el.disabled=true
    main.querySelector('textarea').readOnly=true
    return
  }
  button($('tools'),'行程记录','my-trips',()=>openTrips(edit),'text record-link')
  const tabs = node(main,'div','','tabs')
  for (const [mode,label] of Object.entries(modes)) {
    const b = button(tabs,label,mode,() => {
      if (mode !== draft.mode) return reset(mode)
    },'choice')
    b.setAttribute('aria-pressed',String(mode === draft.mode))
  }
  planningMap(true)
  if (!quick) showIntent()
  const form=quick?main:more(main,'详细表单 · 手动输入或修改',demo()||manual)
  if(!quick){
    form.dataset.testid='manual-form'
    const mark=e=>{
     if(e.type==='click'&&!e.target.closest('button'))return
     e.target.classList.remove('repair-target')
     markEdited(e.target.dataset.testid||'')
    }
    for(const event of ['input','change','click'])form.addEventListener(event,mark)
  }
  node(form,'div').id = 'origin'
  origin()
  if(planCurrent()&&flow.located)node($('origin'),'p','已匹配的路线使用'+(flow.originName||'本次定位')+'作起点。修改条件后会使用上方手输地名，请核对或重新定位。','note')
  if (quick) {
    if(!demo())restoredTransport(main)
    node(main,'b',transit(draft)?travelLabel(draft):travelVerb(draft))
    if(transit(draft))node(main,'p',transitNotice+'至少一段乘车，其余可全段步行。不支持票价上限或免费要求。','hint')
    const times=toggleButtons(main,'有多少时间？',durations.map(m => [m,m+' 分']),'minutes')
    const custom=field(main,'自定义时长（'+quickMinutes.min+'–'+quickMinutes.max+' 分钟）','custom-minutes',draft,'minutes','number')
    Object.assign(custom,{min:quickMinutes.min,max:quickMinutes.max,step:1})
    if(cycling(draft)){
      draft.reserveMinutes??=rideReserveDefault
      const settings=more(main,'自定义骑行预留 · '+draft.reserveMinutes+' 分钟')
      const reserved=field(settings,'全程取还车与停车预留（分钟）','reserve-minutes',draft,'reserveMinutes','number','默认 '+rideReserveDefault)
      Object.assign(reserved,{max:60,step:1})
      reserved.addEventListener('input',()=>{
        attached=null
        if(reserved.value==='')draft.reserveMinutes=rideReserveDefault
        settings.querySelector('summary').textContent='自定义骑行预留 · '+draft.reserveMinutes+' 分钟'
      })
      node(settings,'p',cycleNotice,'hint')
    }
    custom.addEventListener('input',()=>{
      for(const [i,btn] of Array.from(times.children).entries())btn.setAttribute('aria-pressed',String(durations[i]===draft.minutes))
      custom.setAttribute('aria-invalid',String(!validQuickMinutes(draft.minutes)))
    })
    toggleButtons(main,'想看什么？',Object.entries(themes),'theme')
  } else activities(node(form,'div','','activities'))
  if(restoredDIY){
    node(main,'p','继续使用「'+restoredDIY.name+'」'+(quick?'。选择上方主题可切换到固定路线策略。':'，仅用于可以选择的地点。'),'note')
    button(main,'本次不使用 DIY','detach-diy',()=>{restoredDIY=attached=null;edit()},'text')
  }
  preferences(quick,form)
  if(recalculated)node(main,'p','已带入历史条件。核对后再匹配地点，新路线将重新计算。','note')
  savedChoices()
  if(attached)node(main,'p','已恢复出行条件。将重新检索并核验，地点和出行耗时可能有变化。修改条件后按新需求规划，原计划保留。','note')
  if (app.ref) button(main,'放弃本次规划','abandon',() => reset(draft.mode),'text danger')
  if(!quick&&parsed)node(main,'p',demo()?'仅在本机演示。':'确认后按以上活动自动匹配、核验推荐路线。同名地点有歧义时请选点，保存前可更改。','hint')
  const label=quick?'匹配地点':parsed?'确认需求并规划':'按表单匹配地点'
  const submit=bottom(label,'resolve',async()=>{
    if(editingWords&&parsed){editingWords=false;return edit()}
    if(sameRequest()&&flow.reopen)return reopenPlan(flow.reopen)
    if(!quick&&!parsed&&!form.open&&!attached){form.open=true;form.scrollIntoView({block:'start'});return}
    return resolve()
  })
  const update=()=>{
    const resume={details:'查看已核验路线',groups:'继续核对地点',routes:'查看已有路线',adjust:'查看需要调整的条件'}
    submit.disabled=!quick&&tooMany()&&!editingWords
    submit.textContent=submit.disabled?'请先选出最多 4 项活动':editingWords&&parsed?'核对已整理的需求':
      parsed?.proposedDraft?'按原行程继续规划':sameRequest()&&resume[flow.reopen]||label
  }
  update()
  main.oninput=main.onchange=main.onclick=update
}

function smart(){return draft.mode==='itinerary'&&!!draft.orderPolicy}
function canRevise(){return smart()&&!!app.ref&&!locationUsed}
function visitLabel(a){
  if(a.visit!=='inside')return visits[a.visit]
  return ({meal:'入内用餐',shopping:'入内购物',rest:'入内休息',culture:'入内参观'})[a.activityType]||'入内'
}
function reviseDraft(){
  if(!canRevise())return reset(draft.mode)
  manual=true
  returnToForm()
}
function anchorKey(){
  return JSON.stringify([draft.start,draft.endMode,draft.end,draft.activities.map(a=>[a.id,a.place,a.type,a.searchScope])])
}
function chosenStops(route){
  return Object.fromEntries((route?.stops||[]).filter(s=>s.category&&s.activityId).map(s=>[s.activityId,s.id]))
}
function keepStops(previous,key){
  if(previous.key===key)return previous.activityChoices||{}
  if(!smart()||!previous.snapshot)return {}
  const before=JSON.parse(previous.snapshot)
  // A new endpoint alone need not change the other visits. These are only
  // suggestions to lock. The planner rechecks membership, hours and reach.
  const endpointsOnly=JSON.stringify({...before,start:draft.start,end:draft.end})===JSON.stringify(draft)
  const locks=endpointsOnly?{...previous.activityChoices,...previous.confirmedStops}:previous.activityChoices||{}
  return Object.fromEntries(Object.entries(locks).filter(([id])=>{
    const a=before.activities.find(item=>item.id===id)
    return a?.type==='category'&&draft.activities.some(b=>b.id===id&&b.type===a.type&&b.place===a.place&&b.searchScope===a.searchScope)
  }))
}
const sameChoices=(left={},right={})=>Object.keys(left).length===Object.keys(right).length&&
  Object.entries(left).every(([key,id])=>right[key]===id)
function updatePlan(out,previous=flow){
  if(out.groups){
    const key=anchorKey()
    const retained={}
    for(const g of out.groups){
      const before=previous.groups?.find(item=>item.key===g.key)
      const choice=previous.picks?.[g.key]??previous.choices?.[g.key]
      if(before&&before.query===g.query&&g.options.some(p=>p.admitted&&p.id===choice))retained[g.key]=choice
    }
    flow.activityChoices=keepStops(previous,key)
    flow.key=key
    flow.groups=out.groups
    flow.picks=retained
  }
  for(const k of ['activityGroups','activityChoices','choices','routes'])if(out[k])flow[k]=out[k]
  flow.bid=app.ref.bid
  flow.revision=app.ref.revision
  flow.nonce=app.nonce
  flow.snapshot??=JSON.stringify(draft)
  flow.intent??=intent
  flow.issues=out.issues||[]
  flow.adjustment=out.adjustment&&{...out.adjustment,issue:out.adjustment.issue??flow.issues[0]}
  flow.grant=out.route&&out.confirmId?{route:out.route,confirmId:out.confirmId}:null
  if(flow.grant)flow.confirmedStops=chosenStops(flow.grant.route)
  if(flow.grant&&flow.routes){
    if(draft.mode==='quick'&&Array.isArray(out.eligible)){
      // A failed change can restore a verified route outside the edited list.
      const states=new Map([...out.eligible,...(out.unavailable||[])].map(item=>[item.id,item]))
      flow.routes=flow.routes.filter(item=>item.id===out.route.id||states.has(item.id)).map(item=>{
        if(item.id===out.route.id)return out.route
        const {walks,verificationIssue}=states.get(item.id)
        return {...item,additionalWalks:walks,verificationIssue}
      })
      if(!flow.routes.some(item=>item.id===out.route.id))flow.routes.push(out.route)
    }else flow.routes=flow.routes.map(item=>item.id===out.route.id?out.route:item)
  }
}
async function submitChoices(choices,locked=flow.activityChoices||{}){
  if(!sameRequest())return sync(false,true)
  if(sameChoices(choices,flow.choices)&&sameChoices(locked,flow.activityChoices)){
    if(flow.grant)return flow.sawRoutes&&!flow.review?routes(flow.routes):backToRoute()
    if(flow.routes?.length)return routes(flow.routes)
  }
  if(draft.mode==='quick'&&flow.routes){
    if(await restartForChange())edit()
    return
  }
  if(flow.grant&&!sameChoices(choices,flow.choices))locked={...locked,...flow.confirmedStops}
  main.inert=true
  const result=await planner.plan({choices,...(smart()?{activityChoices:locked}:{})})
  flow.choices={...choices}
  flow.activityChoices={...locked}
  flow.picks={...choices}
  flow.review=false
  flow.routes=null
  flow.sawRoutes=false
  return show(result)
}
function changePlaces(parent){
  if(flow.groups?.length)button(parent,'核对或修改起终点与指定地点','change-places',()=>{
    flow.review=true
    return reopenPlan('groups')
  },'secondary wide')
  if(flow.grant||!flow.activityGroups?.length)return
  const box=more(parent,'修改单个活动地点',flow.adjustment?.code==='MATCH')
  const locks={...flow.activityChoices}
  for(const g of flow.activityGroups){
    const values={'':'由系统选择'}
    for(const p of g.options.filter(x=>x.admitted))values[p.id]=[p.name,p.address,p.id===g.defaultId?'当前推荐':''].filter(Boolean).join(' · ')
    if(!Object.hasOwn(values,locks[g.key]))delete locks[g.key]
    optionList(box,g.label,'replace-'+g.key,values,locks[g.key]||'',value=>{
      if(value)locks[g.key]=value
      else delete locks[g.key]
    })
  }
  node(box,'small','指定后将按该地点重新核验。其他未指定的活动仍可自动选择。')
  button(box,'用所选地点重新核验','recheck',()=>submitChoices(flow.choices,locks),'secondary wide')
}
function adjustHere(issue){
  if(!canRevise()||['quota','network','count'].includes(issue.kind))return
  const key=issue.field
  const next=structuredClone(draft)
  const activity=perStop.includes(key)?next.activities[stopIndex(issue)]:null
  const owner=activity||next
  const type={date:'date',depart:'time',durationMinutes:'number',stay:'number',maxWalk:'number',maxSpend:'number',
    place:'text',start:'text',end:'text',from:'clock',to:'clock',latest:'clock',earliest:'clock',target:'clock'}[key]
  if(!type||perStop.includes(key)&&!activity||key==='stay'&&owner.visit==='pass'||key==='end'&&next.endMode!=='fixed')return
  const wrap=node(main,'div','','intent-adjust')
  const label=(activity?activity.place+' · ':'')+fieldNames[key]+
    (['durationMinutes','stay'].includes(key)?'（分钟）':key==='maxWalk'?'（米）':key==='maxSpend'?'（元）':'')
  // Apply the final mode before renaming so typing first cannot erase a separate action.
  const locationEdit=key==='place'?{type:activity.type||'named_place',place:activity.place}:null
  if(locationEdit){
    optionList(wrap,activity.place+' · 活动方式','adjust-type',placeTypes,locationEdit.type,value=>locationEdit.type=value)
    field(wrap,'地点或类别','adjust-value',locationEdit,key)
    node(wrap,'small','填写具体店名或场馆名时，请选择「指定地点」。')
  }else if(type==='clock')timeField(wrap,label,'adjust-value',owner,key)
  else field(wrap,label,'adjust-value',owner,key,type)
  const error=node(wrap,'small','','danger')
  error.setAttribute('role','status')
  button(wrap,'只改这一项并重新核验','adjust-apply',async()=>{
    const before=activity?draft.activities[stopIndex(issue)]:draft
    const value=locationEdit?locationEdit.place.trim():owner[key]
    const changedType=locationEdit&&locationEdit.type!==(before.type||'named_place')
    if(locationEdit&&!value){
      error.textContent='请填写活动地点或类别。'
      return revealField(wrap.querySelector('input'))
    }
    if(value===before[key]&&!changedType){
      error.textContent='请先修改'+fieldNames[key]+'。'
      return revealField(wrap.querySelector('input'))
    }
    if(locationEdit){
      owner.type=locationEdit.type
      if(owner.type==='category')owner.searchScope??='along_route'
      else if(before.type==='category')delete owner.searchScope
      renamePlace(owner,value)
    }
    if(key==='stay')owner.staySource='user'
    if(['date','depart','durationMinutes'].includes(key))refreshLatest(next)
    draft=next
    markEdited(issueTarget(issue))
    await resolve({localChange:true})
  },'secondary wide')
}
function adjustment(a){
  const issue=a.issue
  page('adjust','规划条件',issueTitles[issue?.kind]||'需要调整一下',issue?'其他条件已保留，可修改后重新核验。':a.message,true)
  if(issue){
    explainIssue(main,issue)
    adjustHere(issue)
  }
  test(node(main,'p',summaryText(draft),'trip-summary'),'adjustment')
  for(const act of draft.activities)node(main,'p',[act.action,act.place,visitLabel(act),stayLabel(act)+act.stay+' 分钟'].filter(Boolean).join(' · '),'hint')
  if(a.code==='END'&&draft.endMode==='nearby'){
    button(main,'只修改结束方式','adjust-end',()=>{
      reviseDraft()
      focusIssue({field:'endMode'})
    },'secondary wide')
  }
  if(a.action==='plan')changePlaces(main)
  node(main,'small','可修改地点、停留时长或结束条件。已有有效结果会在本单内复用。')
  bottom('带着现有条件继续修改','adjust',()=>{
    if(!issue||!canRevise())return reviseDraft()
    formIssues=[issue]
    reviseDraft()
    focusIssue(issue)
  })
}
function recommendation(r){
  node(main,'p',summaryText(draft))
  node(main,'p',[r.origin,...r.stops,r.end].filter(Boolean).map(p=>p.name).join(' → '),'chain')
  for(const s of r.stops){
    const row=node(main,'div','','replace-stop')
    node(row,'p',[s.action||s.category,s.name,visitLabel(s),stayLabel(s)+s.stay+' 分钟'].filter(Boolean).join(' · '),'hint')
    replacementButton({row,stop:s,groups:flow.activityGroups,button,open:g=>chooseReplacement(r,g)})
  }
  if(draft.endMode==='nearby'&&r.end){
    const panel=node(main,'article','','route')
    node(panel,'b','推荐终点 · '+r.end.name)
    node(panel,'p','末段'+(transit(r)?segment(r.legs.at(-1),r):'步行 '+r.legs.at(-1).meters+' 米 · '+duration(r.legs.at(-1).seconds))+'。终点不停留，地铁运营及出入口开放情况以现场为准。','hint')
    for(const [i,p] of (r.endOptions||[]).entries()){
      if(p.id===r.end.id)continue
      button(panel,'改到'+p.name+' · 末段 '+p.meters+' 米 / '+duration(p.seconds),'switch-end-'+i,async()=>{
        if(!sameRequest()||flow.grant?.route.id!==r.id)return sync(false,true)
        const out=await post('replace',{routeId:r.id,activityId:'end',placeId:p.id})
        if(!out.replacementError){flow.routes=null;flow.sawRoutes=false}
        return show(out)
      },'secondary wide')
    }
  }
  if(r.reason)node(main,'p',r.reason,'hint')
  node(main,'p','含机动预留 1 分 30 秒共 '+duration(r.total+90)+'。'+(Number.isFinite(r.remaining)&&draft.latest?'还可支配 '+duration(r.remaining)+'。':'')+'营业与票价以现场为准。','hint')
  const options=more(main,'局部调整与备选')
  changePlaces(options)
  button(options,'修改时间或其他条件','change-time',reviseDraft,'secondary wide')
  for(const [i,item] of (flow.routes||[]).entries())if(item.id!==r.id){
    node(options,'p',item.stops.map(p=>p.name).join(' → ')+' · '+(item.checked?'已核验':'尚未核验'))
    button(options,item.checked?'查看已核验方案':'核验这条备选','alternative-'+i,
      ()=>selectRoute(item),'secondary wide')
  }
}
function chooseReplacement(r,group){
  if(!sameRequest()||flow.grant?.route!==r)return sync(false,true)
  page('replace','04  /  局部调整','更换'+group.label,'选定后再核验，未通过会保留当前方案。')
  replacementPicker({main,group,route:r,node,button,bottom,desktop,bottomMap,mapControls,
    preview:!!app.capabilities.mapPreview&&!demo(),hasBack:true,back:backToRoute,
    apply:async(activityId,placeId)=>{
      if(!sameRequest()||flow.grant?.route.id!==r.id)return sync(false,true)
      const out=await post('replace',{routeId:r.id,activityId,placeId})
      if(out.replacementError){
        updatePlan(out)
        return {error:out.replacementError.message}
      }
      flow.routes=null
      flow.sawRoutes=false
      return show(out)
    }})
}
async function selectRoute(item){
  if(!sameRequest())return sync(false,true)
  if(flow.grant?.route.id===item.id)return backToRoute()
  if(draft.mode==='quick'&&flow.grant&&!app.diy){
    if(await restartForChange())edit()
    return
  }
  if(draft.mode==='quick'&&!flow.routes?.some(r=>r.id===item.id))return sync(false,true)
  return show(await planner.select({routeId:item.id,confirmActivities:true}))
}
async function show(out,updated=false) {
  if (out.recovery) return recovery({...out.recovery,issue:out.recovery.issue??out.issues?.[0]})
  if(!updated)updatePlan(out)
  if(flow.grant){
    await backToRoute()
    if(stage==='details'&&out.replacementError)say(out.replacementError.message,true)
    return
  }
  if(smart()){
    if(out.groups?.some(g=>g.unresolved))return groups(out.groups)
    if(out.adjustment)return adjustment(flow.adjustment)
    if(out.groups?.length&&out.groups.every(g=>!g.ambiguous&&g.defaultId&&g.options.some(p=>p.admitted&&p.id===g.defaultId))){
      return submitChoices(Object.fromEntries(out.groups.map(g=>[g.key,flow.picks?.[g.key]??g.defaultId])))
    }
    if(out.routes?.[0]?.checked){
      return selectRoute(out.routes[0])
    }
  }
  if (out.groups) return groups(out.groups)
  if (out.routes) return routes(out.routes)
  throw Error('未取得可用的路线，请检查条件。')
}
function recovery(r) {
  Object.assign(flow,{resume:r,bid:app.ref.bid,revision:app.ref.revision,nonce:app.nonce,grant:null})
  page('resume','规划已暂停','继续上次规划？','保留已经完成的部分，续算不会重复已成功的步骤。',true)
  node(main,'h2','已完成 '+r.completed+' 项，剩余 '+r.remaining+' 项')
  if(r.issue&&draft.mode==='itinerary')explainIssue(main,r.issue)
  if (r.canRetry && ['resolve','plan','select'].includes(r.action)) {
    node(main,'p','本次规划还可手动续算一次，不会自动重试。','note')
    bottom('续算剩余部分','retry',async () => show(await planner[r.action]({retry:true})))
  }else node(main,'p','本单无法继续续算，未自动重试。可选择修改需求后重新规划。','note')
}
function groups(items) {
  const quick = draft.mode === 'quick'
  if(!flow.review)flow.sawGroups=true
  const missing=items.some(g=>g.unresolved)
  page('groups','02  /  地点候选','核对地点',missing?'有地点尚未找到，请修改对应地名或公开地址。其他条件已保留。':smart()?'已采用明确的匹配项。请确认其余有歧义的地点，可展开修改。':'同名地点可能有不同的出入口。每组只选一个，确认后再规划。',true)
  const choices = {}
  for (const group of items) {
    const selected=flow.picks?.[group.key]??flow.choices?.[group.key]??(smart()&&!group.ambiguous?group.defaultId:null)
    const suggested=smart()&&group.options.find(p=>p.admitted&&p.id===selected)
    const fold=suggested?more(main,group.label+' · '+suggested.name+'（已选）'):null
    const section = node(fold||main,'section','','group')
    node(section,'h2',group.label)
    if(smart())placeRepair({section,group,choices,draft,button,node,flow,
      issue:flow.issues?.find(issue=>(issue.activityId||issue.field)===group.key),update:async nextDraft=>{
      draft=nextDraft
      if(parsed)parsed={...parsed,draft}
      touched=true
      attached=null
      delete flow.picks[group.key]
      flow.grant=null
      flow.routes=null
      flow.reopen=null
      try{await resolve({localChange:true})}
      catch(error){if(stage==='groups'){manual=true;edit()}throw error}
    }})
    const count = group.options.filter(p => p.admitted).length
    for (const [i,p] of group.options.entries()) {
      const label = node(section,'label','','radio')
      const input = test(node(label,'input'),'candidate-'+group.key+'-'+i)
      input.type = 'radio'
      input.name = group.key
      input.value = p.id
      input.disabled = !p.admitted
      input.onchange = () => {
        flow.picks[group.key]=choices[group.key]=p.id
        if(fold)fold.querySelector('summary').textContent=group.label+' · '+p.name+'（已选）'
      }
      if (p.admitted && (selected?p.id===selected:!smart()&&count === 1 && p.relation !== 'outside_component' && p.matchConfidence!=='possible' && p.relation!=='facility_complex')) {
        input.checked = true
        choices[group.key] = p.id
      }
      const content = node(label,'span')
      node(content,'b',p.name)
      if (p.address) node(content,'small',p.address)
      if(smart()||p.relation==='facility_complex')node(content,'small',[p.adname,p.type,p.matchReason].filter(Boolean).join(' · '))
      if (!p.admitted) node(content,'small','暂不可选','danger')
      for (const note of p.notes || []) {
        if ((!demo() || !note.includes('合成样本'))&&(!(smart()||p.relation==='facility_complex')||note!==p.matchReason)) node(content,'small',note)
      }
    }
  }
  desktop?.candidates(items)
  const labels=[...main.querySelectorAll('.group label.radio')]
  labels.forEach((label,i)=>label.querySelector('input').addEventListener('change',()=>flow.mapPick=i))
  if(app.capabilities.mapPreview){
    const points=items.flatMap(g=>g.options)
    mapControls(main,{kind:'candidates',points},i=>highlight(labels,i))
    labels.forEach((label,i)=>{
      label.querySelector('input').addEventListener('change',()=>bottomMap.focus(i))
      const title=label.querySelector('b')
      title.prepend(document.createTextNode((i+1)+' · '))
    })
  }
  if(labels[flow.mapPick]) (desktop||bottomMap).focus(flow.mapPick)
  if(missing)return bottom('修改尚未找到的地点','locate-issue',()=>{
    const key='repair-'+items.find(g=>g.unresolved).key
    const field=main.querySelector('[data-testid="'+CSS.escape(key)+'"]')
    if(!field)return returnToForm()
    revealField(field)
  })
  if (!demo() && quick) node(main,'p','继续后将检索周边地点并核验推荐路线的'+travelVerb(draft)+'路段。','hint')
  bottom(quick ? '推荐路线' : draft.orderPolicy?'按所选地点规划':'生成活动清单','plan',async () => {
    const missing = items.find(g => !choices[g.key])
    if (missing){
      if(smart())revealField(main.querySelector('[name="'+CSS.escape(missing.key)+'"]:enabled'))
      throw Error('请为'+missing.label+'选择地点。')
    }
    return submitChoices(choices)
  })
}
function revise(box,route,index) {
  const area = more(box,'调整途中停留')
  const rows = route.stops.map((stop,i) => {
    const line = node(area,'div','','line')
    const keep = check(line,stop.name,'keep-'+index+'-'+i,true)
    const input = test(node(line,'input'),'minutes-'+index+'-'+i)
    input.type = 'number'
    input.min = 3
    input.max = 20
    input.value = stop.stay
    input.setAttribute('aria-label',stop.name+'停留分钟')
    node(line,'small','分')
    return {index:i,keep,input}
  })
  node(area,'p','至少保留一站，每站停留 3 至 20 分钟。修改后需要重新核验。','hint')
  button(area,'应用调整','revise-'+index,async () => {
    if(!sameRequest()||!flow.routes?.some(r=>r.id===route.id))return sync(false,true)
    if(flow.grant&&!app.diy){
      if(await restartForChange())edit()
      return
    }
    const stops = rows.filter(r => r.keep.checked).map(r => ({index:r.index,stay:Number(r.input.value)}))
    if (!stops.length) throw Error('请至少保留一站。')
    return show(await planner.revise({routeId:route.id,stops}))
  },'secondary wide')
}
function routes(items) {
  const quick = draft.mode === 'quick'
  flow.sawRoutes=true
  page('routes','03  /  选择路线',quick ? '挑一条路线' : '确认活动顺序',
    '只有逐段核验通过后才会显示整程的距离和时间。',true)
  for (const [i,r] of items.entries()) {
    const card = node(main,'article','','route')
    const head = node(card,'div','','line')
    node(head,'h2',r.title)
    node(head,'span',r.checked ? demo() ? '模拟已核验' : travelVerb(r)+'已核验' : '待核验','badge')
    if (quick) node(card,'p',travelLabel(r)+(transit(r)&&r.checked?' · '+movement(r):''),'hint')
    if (r.checked) node(card,'p',r.meters+' 米 · '+duration(r.total),'metric')
    node(card,'p',[r.origin,...r.stops,r.end].filter(Boolean).map(x => x.name).join('  →  '),'chain')
    node(card,'p',r.stops.map(s => s.name+' '+(visits[s.visit] || '')+' '+stayLabel(s)+s.stay+' 分').join(' · '),'hint')
    if (r.reason) node(card,'p',r.reason,'hint')
    if (r.warning) node(card,'p',r.warning,'note')
    if (!r.checked) node(card,'p','还需核验 '+r.additionalWalks+' 段'+travelVerb(r)+'。','hint')
    if (quick) revise(card,r,i)
    const limited=quick&&r.verificationIssue?.code==='WALK_BUDGET'
    if(limited)node(card,'p',r.verificationIssue.message,'note')
    button(card,r.checked ? '选择这条路线' : '确认清单并逐段核验','select-'+i,
      ()=>selectRoute(r),i ? 'secondary wide' : 'primary wide').disabled=limited
  }
  const selected=items[flow.mapRoute]?flow.mapRoute:0
  const cards=[...main.querySelectorAll('article.route')]
  const preview=i=>{
    flow.mapRoute=i
    $('layout').dataset.mapScope=items[i].checked?'overview':'pending'
    main.querySelector('.map-fallback')?.remove()
    if(validRoute(items[i]))diagram(cards[i],items[i])
  }
  if(desktop)desktop.routes(items,selected,preview)
  else{
    preview(selected)
    if(app.capabilities.mapPreview)mapControls(main,items[selected],()=>highlight(cards,selected))
    cards.forEach((card,i)=>{
      if(!app.capabilities.mapPreview&&(!items[i].checked||cards.length===1))return
      const text=app.capabilities.mapPreview?(items[i].checked?'地图查看路线':'地图查看点位'):'查看路线示意'
      button(card,text,'map-route-'+i,()=>{
        preview(i)
        if(!app.capabilities.mapPreview)return
        bottomMap.show(items[i],()=>highlight(cards,i))
        if(bottomMap.active())$('map-slot').scrollIntoView({block:'center'})
        else return bottomMap.open()
      },'text')
    })
  }
}
function validRoute(r) {
  return r?.checked === true && r.feasible === true && r.simulated === demo() && hasTransitService(r)
    && r.validation === (demo() ? 'mock_checked' : 'amap_checked')
    && r.legs?.length > 0 && r.legs.length === r.timeline?.length - 1
    && r.legs.every((leg,i) => leg.from === r.timeline[i].id && leg.to === r.timeline[i+1].id
      && Array.isArray(leg.path) && leg.path.length > 1
      && leg.path.every(pt => Number.isFinite(pt[0]) && Number.isFinite(pt[1])))
}
function svg(parent,name,attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg',name)
  for (const [k,v] of Object.entries(attrs)) el.setAttribute(k,v)
  parent.append(el)
  return el
}
function diagram(root,r,index = 0) {
  // Draw each checked leg independently. Never invent a segment across a discontinuity.
  const box = node(root,'figure','','map-fallback')
  const sample = demo() ? '模拟步行示意，不能导航' : '已核验'+travelVerb(r)+'示意，现场通行情况请另行确认'
  const map = test(svg(box,'svg',{viewBox:'0 0 340 182',role:'img','aria-label':sample}),'path')
  const paths = leg=>transit(r)?leg.parts:[leg]
  const points = r.legs.flatMap(leg=>paths(leg).flatMap(p=>p.path))
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const [x,y] of points) {
    x0 = Math.min(x0,x)
    x1 = Math.max(x1,x)
    y0 = Math.min(y0,y)
    y1 = Math.max(y1,y)
  }
  const cx = (x0+x1)/2, cy = (y0+y1)/2, ratio = Math.cos(cy*Math.PI/180)
  const scale = Math.min(284/Math.max(1e-7,(x1-x0)*ratio),132/Math.max(1e-7,y1-y0))
  const at = ([x,y]) => [170+(x-cx)*ratio*scale,91+(cy-y)*scale]
  const path = (leg,active) => svg(map,'polyline',{
    points:leg.path.map(p => at(p).join(',')).join(' '),class:active ? 'current' : 'planned',
  })
  for (const leg of r.legs) for(const part of paths(leg))path(part,!index)
  if (index) for(const part of paths(r.legs[index-1]))path(part,true)
  const anchors = r.timeline.map((_,i) => at(i ? paths(r.legs[i-1]).at(-1).path.at(-1) : paths(r.legs[0])[0].path[0]))
  const badges = diagramBadges(anchors)
  for (const [i,[x,y]] of badges.entries()) {
    const [a,b] = anchors[i]
    if (x !== a || y !== b) svg(map,'line',{x1:a,y1:b,x2:x,y2:y,stroke:'#56786b','stroke-dasharray':'2 2'})
  }
  for (const [i,[x,y]] of badges.entries()) {
    svg(map,'circle',{cx:x,cy:y,r:11,class:i === index ? 'active' : 'normal'})
    svg(map,'text',{x,y:y+4,'text-anchor':'middle'}).textContent = stationLabel(r.timeline,i)
  }
  node(box,'figcaption',sample)
  return box
}
// This renderer has no execution or navigation action. Only the server can
// attach the synthetic polyline from the confirmed route to a finished record.
function recapRoute(root,trip){
  const r=trip.demoRoute
  if(!demo()||!r?.simulated||r.validation!=='mock_checked'||!r.checked||!r.feasible||
    !Array.isArray(r.timeline)||!Array.isArray(r.legs)||!r.legs.length||r.legs.length!==trip.stopCount||
    r.timeline.length!==r.legs.length+1||!r.legs.every(l=>l.path?.length>1&&
      l.path.every(p=>Number.isFinite(p[0])&&Number.isFinite(p[1]))))return false
  const box=test(node(root,'section','','recap-route'),'recap-route')
  const header=node(box,'div','','line')
  node(header,'h3','全程路线图')
  node(header,'span','离线模拟','badge')
  const pins=r.timeline.map((p,i)=>({...p,id:String(i)}))
  const route={...r,timeline:pins}
  const map=diagram(box,route)
  map.className='recap-path'
  map.querySelector('figcaption').textContent='确认时的模拟计划 · 未采集 GPS 轨迹'
  const stats=node(box,'div','','recap-stats')
  for(const [label,value] of [['计划距离',r.meters+' 米'],['步行预计',duration(r.walk)],['全程预计',duration(r.total)]]){
    const part=node(stats,'div')
    node(part,'small',label)
    node(part,'strong',value)
  }
  const stops=node(box,'ol','','timeline recap-stops')
  const lines=map.querySelectorAll('polyline'),circles=map.querySelectorAll('circle')
  const buttons=[]
  let focus=-1
  function select(i){
    focus=focus===i?-1:i
    lines.forEach((l,k)=>l.classList.toggle('muted',focus>0&&focus!==k+1))
    circles.forEach((c,k)=>c.classList.toggle('active',k===(focus<0?0:focus)))
    buttons.forEach((b,k)=>b.setAttribute('aria-pressed',String(k===focus)))
  }
  for(const [i,p] of pins.entries()){
    const row=node(stops,'li')
    const pin=stationLabel(pins,i)
    const b=node(row,'button',pin,'pin')
    b.type='button'
    b.setAttribute('aria-label','在图中突出显示'+p.name)
    b.setAttribute('aria-pressed','false')
    b.onclick=()=>select(i)
    buttons.push(b)
    const body=node(row,'div')
    node(body,'b',p.name)
    const leg=r.legs[i-1]
    const status=i===0?'起点':i<=trip.arrivedCount?'已确认到达':'未确认到达'
    node(body,'small',[status,leg&&leg.meters+' 米',leg&&'步行 '+duration(leg.seconds),
      p.stay?'停留 '+duration(p.stay):''].filter(Boolean).join(' · '))
  }
  return true
}
const stayLabel = p => ({user:'指定停留',form:'指定停留',locked:'调整后停留',allocated:'建议停留',suggested:'建议停留'})[p.staySource] || '停留'
function plannedLeg(body,r,i){
  const leg = r.legs[i-1]
  if(transit(r))transitParts(body,leg)
  if(leg)node(body,'small',!walkOnly(r)?segment(leg,r):'步行 '+leg.meters+' 米 · '+duration(leg.seconds))
}
function plannedStation(body,p,i){
  node(body,'small',[formatTime(p.arrival)+(i ? ' 预计到达' : ' 出发'),visits[p.visit],p.wait ? '等待 '+duration(p.wait) : '',
    p.stay ? stayLabel(p)+' '+duration(p.stay) : '',p.stay ? formatTime(p.finish)+' 离开' : ''].filter(Boolean).join(' · '))
}
function timeline(root,r,index = 0,arrived = false,progressOnly=false) {
  const list = test(node(root,'ol','','timeline'),'timeline')
  list.dataset.routeId=r.id
  for (const [i,p] of r.timeline.entries()) {
    const item = node(list,'li','',i === index ? 'here' : '')
    node(item,'span',stationLabel(r.timeline,i),'pin')
    const body = node(item,'div')
    if(!progressOnly)plannedLeg(body,r,i)
    let label = index && i ? i < index || (i === index && arrived) ? '已到达 · ' : i === index ? '下一站 · ' : '' : ''
    if(index&&i&&['overview','trip-detail'].includes(stage)){
      const reached=i<index||(i===index&&arrived)
      item.dataset.progress=reached?'arrived':'pending'
      label=reached?'已手动确认 · ':i===index&&!progressOnly?'下一站 · 未确认 · ':'未确认 · '
    }
    node(body,'b',label+p.name)
    if(!progressOnly)plannedStation(body,p,i)
  }
  const pin=stage==='details'&&flow.pin&&flow.pin.routeId===r.id?flow.pin.index:index
  desktop?.timeline(r,list,pin,{station:index,view:mapView(),reveal:revealStation,progress:index&&['trip-detail','overview'].includes(stage)?index-Number(!arrived):undefined})
  if(!desktop&&(app.capabilities.mapPreview||app.capabilities.walkMap)){
    const rows=[...list.children]
    rows.forEach((item,i)=>{
      const pin=item.querySelector('.pin')
      pin.tabIndex=0;pin.setAttribute('role','button')
      pin.setAttribute('aria-label','在已打开的底图定位'+r.timeline[i].name)
      pin.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();pin.click()}}
      pin.onclick=()=>{
        if(!bottomMap.active())return say('请先打开高德底图。')
        revealStation(i)
        rows.forEach((row,k)=>row.classList.toggle('cw-map-focus',i===k))
        bottomMap.focus(i)
        $('map-slot').scrollIntoView({block:'center'})
      }
    })
    if(stage==='details'&&flow.pin&&flow.pin.routeId===r.id&&rows[pin]){
      rows[pin].classList.add('cw-map-focus')
      bottomMap.focus(pin)
    }
  }
}
function summary(root,r,original=false) {
  if(transit(r)){
    node(root,'b',travelLabel(r))
    node(root,'p',transitNotice,'hint')
  }
  if(cycling(r)){
    node(root,'b',travelLabel(r))
    node(root,'p','总时长已含全程预留，预留时间不分摊到单站。'+cycleNotice,'hint')
  }
  const stats = node(root,'div','','stats')
  for (const [k,v] of [[original?'规划距离':!walkOnly(r)?'全程距离':'步行距离',r.meters+' 米'],[original?'规划用时':'总时长',duration(r.total)],[original?'原定结束':'预计结束',formatTime(r.finish)]]) {
    const box = node(stats,'div')
    node(box,'small',k)
    node(box,'strong',v)
  }
  node(root,'p',(!walkOnly(r)?movement(r):'步行 '+duration(r.walk))+' · 停留 '+duration(r.stay)+' · 等待 '+duration(r.wait),'hint')
}
function originalPlan(root,r){
  const plan=test(more(root,'查看原规划'),'original-plan')
  node(plan,'small','以下为确认路线时的估算，包含所有计划站点。')
  summary(plan,r,true)
  const stations=node(plan,'ol','','original-stops')
  for(const [i,p] of r.timeline.entries()){
    const row=node(stations,'li')
    node(row,'b',stationLabel(r.timeline,i)+' · '+p.name)
    plannedLeg(row,r,i)
    plannedStation(row,p,i)
  }
}
function highlight(rows,i){
  if(!Number.isInteger(i)||!rows[i]?.isConnected)return
  const fold=rows[i].closest('details')
  if(fold)fold.open=true
  rows.forEach((row,k)=>row.classList.toggle('cw-map-focus',i===k))
  rows[i].scrollIntoView({block:'nearest'})
}
async function mapCall(action,data={}) {
  if(!app.ref&&!active(app.journey)&&action==='map/revoke'&&stage==='edit'&&app.capabilities.mapPreview){
    const {ref}=await request('new',{mode:draft.mode,op:id()})
    app.ref=ref
    expiry()
    if(!main.querySelector('[data-testid="abandon"]'))button(main,'放弃本次规划','abandon',()=>reset(draft.mode),'text danger')
  }
  if (app.ref) return post(action,data)
  if (!active(app.journey)) throw Error('请查看当前行程。')
  const {tripId,version,station}=app.journey
  return request(action,{tripId,version,station,op:id(),...data})
}
function planningMap(attach=false){
  if(!desktop&&!app.capabilities.mapPreview)return
  // A typed name is not a coordinate. Only reuse its current confirmed match
  // or the in-session result of a consented GCJ-02 conversion.
  const group=planCurrent()&&!flow.located&&JSON.parse(flow.snapshot||'{}').start===draft.start&&
    flow.groups?.find(g=>g.key==='start')
  const id=flow.picks?.start??flow.choices?.start??group?.defaultId
  let start
  if(bound?.crs==='GCJ-02'&&bound.expiresAtMs>Date.now()){
    if(!ownHandset)start=bound
    // Do not queue a location with a pending frame. Re-check the grant and
    // the sample after the SDK starts, as either could expire while loading.
    else if(canDisplayStart()&&bottomMap.active()&&!document.hidden&&bound.startRef&&
      bound.simulated===false&&Number.isFinite(bound.accuracyM)&&bound.accuracyM>0&&
      bound.accuracyM<=200&&bound.ref?.bid&&bound.ref.bid===app.ref?.bid&&
      bound.ref.revision===app.ref.revision)start=bound.mapPoint
  }else start=group?.options?.find(p=>p.id===id&&p.admitted)
  if(!attach&&start===homeStart)return
  homeStart=start
  if(desktop)desktop.home(start)
  else if(attach)mapControls(main,{kind:'home',start})
  else bottomMap.show({kind:'home',start})
}
function mapView(){
  const scope=$('layout').dataset.mapScope
  return scope==='segment'?'follow':scope==='arrived'?'arrived':'overview'
}
function mapButtons(){
  const scope=$('layout').dataset.mapScope
  const phone=!desktop&&bottomMap.active()&&stage!=='home'&&scope!=='hidden'
  const folded=$('map-slot').classList.contains('folded')
  const visible=desktop?desktop.host.dataset.state==='ready':phone&&!folded
  foldButton.hidden=!phone
  foldButton.textContent=folded?'展开地图':'收起地图'
  foldButton.setAttribute('aria-expanded',String(!folded))
  scopeButton.hidden=!visible||stage!=='walk'||!['WALKING','ARRIVED'].includes(app.journey?.state)
  scopeButton.textContent=scope==='overview'?(app.journey?.state==='ARRIVED'?'返回当前地点':'返回当前路段'):'全程路线'
  mapBar.hidden=foldButton.hidden&&scopeButton.hidden&&!mapBar.querySelector('[data-testid=map]')
}
function mapChanged(live){
  if(live!==undefined&&stage==='edit'&&ownHandset&&bound?.mapPoint)planningMap()
  const fallback=desktop?desktop.host.dataset.state!=='ready':!bottomMap.active()||$('map-slot').classList.contains('folded')
  $('layout').dataset.mapFallback=String(fallback)
  guide?.setMapVisible(!fallback)
  mapButtons()
}
function walkView(view){
  if(stage!=='walk'||!['WALKING','ARRIVED'].includes(app.journey?.state))return
  const scope=view==='overview'?'overview':app.journey.state==='ARRIVED'?'arrived':'segment'
  if(scope===$('layout').dataset.mapScope)return
  $('layout').dataset.mapScope=scope
  if(desktop)desktop.view(mapView())
  else bottomMap.view(mapView())
  mapButtons()
}
function chooseScope(view){
  if(guide)guide.choose(view)
  else walkView(view)
}
function revealStation(i){
  const station=app.journey?.station
  if(mapView()==='follow'&&i!==station-1&&i!==station||mapView()==='arrived'&&i!==station)chooseScope('overview')
}
function clearMap() { bottomMap.clear() }
function hideMap(){
  $('layout').dataset.mapScope='hidden'
  desktop?.page(false)
  clearMap()
}
async function stopMap() {
  const open=bottomMap.active()
  clearMap()
  if (open && (app.ref || active(app.journey))) await mapCall('map/revoke')
}
function mapControls(root,route,pick) {
  if (desktop || demo() || !(app.capabilities.mapPreview||validRoute(route))) return
  if (app.capabilities.map!==true || (!app.ref && !app.capabilities.walkMap)) {
    clearMap()
    node(root,'p','当前仅显示已核验的路线示意与逐站安排。','hint')
    return
  }
  const b=test(node(root,'button','','secondary wide'),'map')
  b.type='button'
  bottomMap.attach(b,()=>app,route,run,pick??(i=>highlight([...main.querySelectorAll('.timeline li')],i)),mapView())
  if(ownHandset&&stage==='walk'){
    b.className='secondary'
    mapBar.append(b)
    mapButtons()
  }
}
function renderGuidance(j) {
  if(!walkOnly(j)){
    diagram(main,j.route,j.station)
    if(transit(j)&&j.state==='WALKING')transitParts(main,j.route.legs[j.station-1])
    node(main,'p',(transit(j)&&j.state!=='CONFIRMED'?transitNotice:'')+'按地图线路手动确认到站。'+travelVerb(j)+'不启用步行导航、位置跟踪或偏航重算。','hint')
    return
  }
  const box=node(main,'div')
  try{
    let pulse,lease
    const {tripId,version,station}=j
    const tracking=active=>{
      clearTimeout(pulse)
      lease?.abort()
      if(!active){
        // Locally cleared synchronously. A dropped stop request never retries,
        // and the in-memory server copy also has a hard expiry.
        request('guide/stop',{tripId,version,station}).catch(()=>{})
        return
      }
      const control=lease=new AbortController()
      const poll=async()=>{
        try{
          const reply=await request('guide/status',{tripId,version,station},control.signal)
          if(!reply.enabled)throw Error()
          if(!control.signal.aborted)pulse=setTimeout(poll,10000)
        }catch{
          if(control.signal.aborted)return
          guide?.stop()
          say('未能核对前台引导授权，已停止定位。请按站序继续。',true)
        }
      }
      pulse=setTimeout(poll,10000)
    }
    guide=createGuide({container:box,onTracking:tracking,
      convert:desktop?null:async(location,{signal})=>{
        const fix=await request('guide/convert',{location,tripId,version,station,op:id(),consent:true},signal)
        if(fix?.crs!=='GCJ-02'||fix.capturedAtMs!==location.capturedAtMs||fix.simulated===true)throw Error()
        return fix
      },
      reroute:desktop?null:({capturedAtMs,signal})=>request('guide/reroute',
        {capturedAtMs,tripId,version,station,op:id(),consent:true},signal),
      onFix:point=>bottomMap.fix(point),onView:walkView})
    guide.update(j,app.capabilities)
    if(!box.querySelector('[data-testid="guide"]:not([hidden])'))throw Error()
    mapChanged()
  }catch{
    guide?.destroy();guide=null
    box.remove()
    diagram(main,j.route,j.station)
    if(j.state==='WALKING'){
      const leg=j.route.legs[j.station-1]
      node(main,'p','本段计划 '+leg.meters+' 米 · '+duration(leg.seconds),'hint')
    }
  }
}
function details(r,confirmId) {
  if (!validRoute(r)) throw Error('核验结果不完整，请重新规划。')
  page('details','04  /  逐段核验','出发前核对一下','请核对每段路径、活动时间和到访限制。',true)
  node(main,'h2',r.title)
  if(recalculated)node(main,'p','按历史条件重新计算 · 地点、路线和用时可能与原行程不同。','note')
  const preview=previewOnly(draft,app,Date.now(),r)
  const savable=!!app.memory&&!app.memory.unavailable&&!locationUsed&&draft.start?.trim()&&!attached
  if(preview)node(main,'p',attached?'路线已规划完成，出行条件已保存。请在出发前重新核验。':
    savable?'路线已规划完成，可以保存出行条件，出发前重新核验。':'路线已规划完成，请在出发前重新核验。','note')
  else if(!demo())node(main,'p',departureNotice(draft,app,r),'note')
  node(main,'p',(demo() ? '模拟核验' : '高德'+travelVerb(r)+'核验')+'通过 · 共 '+r.legs.length+' 段','success')
  summary(main,r)
  if(smart())recommendation(r)
  diagram(main,r)
  mapControls(main,r)
  timeline(main,r)
  if (r.issues?.length) node(main,'p',r.issues.join(' '),'note')
  if(preview)node(more(main,'预览与保存期限'),'p',departureNotice(draft,app,r)+' 服务重启后临时路线也会清除。','hint')
  else node(main,'p',demo()?'手输起点的模拟路线可在行程记录中回顾。关闭启动窗口将清空数据。':'确认后可在本次体验中恢复。结束、取消、到期或服务重启后路线会清除。','hint')
  if(savable){
    const until=Date.parse(draft.date+'T'+draft.depart+':00+08:00')
    if(until>Date.now())button(main,'保存为待出行计划','later',()=>savePlan(true),'secondary wide')
  }
  if(preview){
    if(attached)bottom('保留出行条件，结束预览','end-preview',async()=>{
      await stopMap()
      await post('discard')
      app.ref=null
      seed(draft.mode)
      expiry()
      edit()
    })
    else if(!main.querySelector('[data-testid=later]'))node(main,'p','当前无法保存条件。使用公开地名作起点，并确认本设备可用记忆。','note')
    return
  }
  bottom('确认行程','confirm',async () => {
    if(!sameRequest()||flow.grant?.confirmId!==confirmId)return sync(false,true)
    if(!app.capabilities.walkMap)await stopMap()
    const {journey} = await post('confirm',{confirmId,save:true})
    app.ref = null
    app.journey = journey
    seed(draft.mode)
    expiry()
    walk()
  })
}

let waitingForNavigation = false
function navigation(root,j) {
  const allowed = canNavigate(app.capabilities,j)
  const open = async (event,native) => {
    guide?.stop()
    waitingForNavigation = true
    if (!await openNavigation(event,app.capabilities,app.journey,native)) {
      waitingForNavigation = false
      throw Error('未能打开高德。请核对导航授权和当前站点。')
    }
  }
  if (allowed) {
    node(root,'p','仅将本段起终点的坐标和站名交给高德规划步行路线。返回后请手动确认到达。','hint')
  }
  button(root,'打开高德导航','navigate',e => open(e,true),'secondary wide').disabled = !allowed
  if (!allowed) {
    node(root,'p',demo() ? '演示路线不能用于实地导航，不会打开高德。' : '本段暂未开放高德导航。','hint')
    return
  }
  const help = more(root,'未安装高德，或没有成功唤起？')
  node(help,'p','请在系统浏览器中打开高德网页版。返回本页时将读取进度，路线可能与高德实时规划不同。','hint')
  button(help,'打开网页版步行路线','web-navigation',e => open(e,false))
}
// The last opportunity to inspect the actual itinerary is *before* completion.
// Neither this page nor the receipt retains a route after the state change.
function reviewEnd(action){
  const j=app.journey,early=action==='early',r=j?.route
  if(!active(j)||!validRoute(r)||j.expiresAt<=Date.now()||r.timeline.length!==j.stopCount+1)return walk()
  const done=confirmedCount(j)
  page('trip-detail','05  /  结束前核对','行程详情','已手动确认到达 '+done+' / '+j.stopCount+' 站。')
  $('layout').dataset.ending=action
  $('layout').dataset.mapScope='overview'
  $('map-slot').classList.remove('folded')
  desktop?.page(true)
  mapChanged()
  node(main,'h2',(early?'提前结束这次':'完成这次')+(transit(j)?'公交出行？':cycling(j)?'骑行？':'漫步？'))
  stopClock=renderTripClock(main,j)
  if(early&&done<j.stopCount)node(main,'p','还有 '+(j.stopCount-done)+' 站未确认到达。提前结束只记录已确认的进度。','note')
  node(main,'p','地图显示原规划。手动到达只记录进度，未测量实际距离。结束后清除高德路线。','hint')
  mapControls(main,r)
  diagram(main,r,j.station)
  originalPlan(main,r)
  timeline(main,r,j.station,j.state==='ARRIVED',true)
  button(main,'返回当前站点','resume-walk',walk,'secondary wide')
  bottom(early?'确认提前结束':transit(j)?'确认结束出行':cycling(j)?'确认结束骑行':'确认结束漫步','end-reviewed',()=>advance(action))
}
async function advance(action) {
  guide?.stop()
  if (['early','cancel','finish'].includes(action)) clearMap()
  const {tripId,version,station} = app.journey
  const {journey} = await request('walk/'+action,{tripId,version,station,op:id()})
  // The final receipt has no route. Keep only the transport choice on this page.
  if(!journey.transport&&!walkOnly(app.journey)&&journey.tripId===tripId){
    const {transport,reserveMinutes}=app.journey.route??app.journey
    Object.assign(journey,{transport,reserveMinutes})
  }
  // Never keep the old route. We may show the *already open* SDK viewport
  // without any overlays in this receipt only. No centre, POIs or path copied.
  lastViewport=ownDesktop&&$('layout').dataset.ending===action&&desktop?.host.dataset.state==='ready'&&
    ['FINISHED','EARLY'].includes(journey.state)&&!app.locationUsed?tripId:null
  const hints=rateable(journey)&&journey.tripId===tripId?stayHints(app.journey.route?.stops):[]
  app.journey = journey
  expiry()
  if (active(journey)) return walk()
  if (rateable(journey)) return feedback(journey,false,hints)
  terminal(journey)
}
// Batch 1 only passes a navigation destination, never a trip, token or draft.
const entryHash=location.hash
const batchLink=['#batch-walk','#batch-plans','#batch-records','#batch-memory'].includes(location.hash)
const ownDesktop=!!document.querySelector('meta[name=cw-map]')
const ownHandset=!!document.querySelector('meta[name=cw-handset]')
if(ownDesktop&&batchLink)history.replaceState(null,'','/experience/')
const planAgain=()=>ownHandset?location.assign('/experience/'):
  batchLink&&(demo()||ownDesktop)?location.assign(ownDesktop?'/experience/':'/'):sync(true)
function terminal(j) {
  page('terminal','本次行程',j.state === 'CANCELLED' ? transit(j)?'已取消出行':cycling(j)?'已取消骑行':'已取消漫步' : '行程已过期','路线已清除，本次不会生成评价。')
  node(main,'h2','下次再出发')
  bottom('重新规划','again',planAgain)
}
function overview(){
  const j=app.journey
  if(!active(j))return sync(false,true)
  const r=j.route, arrived=j.state==='ARRIVED', before=j.state==='CONFIRMED'
  const done=before?0:arrived?j.station:j.station-1
  page('overview','05  /  行程总览',!walkOnly(j)?travelMode(j):'本次漫步',before?'行程已确认，尚未出发。':'已手动确认到达 '+done+' / '+j.stopCount+' 站，进度已保留。')
  if(validRoute(r)&&j.expiresAt>Date.now()&&r.timeline.length===j.stopCount+1){
    node(main,'h2',r.title)
    if(!before)node(main,'p',(arrived?'已到达 · ':'下一站 · ')+r.timeline[j.station].name,'metric')
    if(before)summary(main,r)
    else stopClock=renderTripClock(main,j)
    if(!before)node(main,'p','确认时的规划路线 · 非实际 GPS 轨迹。已手动确认到达 '+done+' / '+j.stopCount+' 站。'+
      (demo()?'':'结束后将清除高德路线，只保留手动到站进度。'),'hint')
    mapControls(main,r)
    diagram(main,r,before?0:j.station)
    if(!before)originalPlan(main,r)
    timeline(main,r,before?0:j.station,arrived,!before)
    node(main,'p','临时路线最晚保留到 '+dateLabel(j.expiresAt)+(!walkOnly(j)?'。':'。返回总览会停止前台定位，可在漫步页重新开启。'),'hint')
  }else{
    hideMap()
    node(main,'p','临时路线已失效，请返回行程处理。','note')
  }
  bottom(before?'返回出发准备':'返回当前站点','resume-walk',walk)
}
function guideProgress(parent,check){
  if(!Array.isArray(check?.steps)||!check.steps.length)return
  const rows=check.steps
  const requests=rows.filter(r=>['WEB_REQUEST','DISTRICT_REQUEST'].includes(r.code)).length
  const pages=rows.filter(r=>r.code==='ARTICLE_READ').length
  const done=check.status!=='PENDING'
  const why={
    REUSED_DATABASE:'已从知识库读取有效介绍。',REUSED_CATALOGUE:'已匹配经过核对的地点档案。',
    SAVED_DEEP:'多家机构的原文提供了不同的地点事实，已存入知识库。',
    SAVED_BASIC:'官网能核对到本站的具体看点，已存入知识库。',
    PUBLIC_NAME_UNCONFIRMED:'名称不足以唯一确认公共场所，未向外部发送。',
    UNSAFE_OR_GATE:'入口或附属设施无法直接套用主体介绍。',
    TENANT_OR_PRIVATE:'独立商户或非公共场所，未向外部发送。',
    NOT_PUBLIC_SUBJECT:'附属设施或非游览主体，未向外部发送。',
    NOT_PUBLIC_TYPE:'该地点类别暂未开放外部查询。',
    DISTRICT_UNKNOWN:'无法核对北京所属区。',NO_INDEPENDENT_POI:'未取得独立公共地点。',
    SEARCH_NO_NEW_OFFICIAL_URL:'搜索结果里没有可新增核对的官方原文。',
    SEARCH_EMPTY:'本轮未找到对应的官方原文。',SEARCH_LIMIT:'本场资料额度已用完。',
    SEARCH_REQUEST_FAILED:'资料搜索中断，未重复扣次。',SEARCH_NOT_AUTHORIZED:'本场未开放联网采集。',
    STATION_TIMEOUT:'本站资料核对超时。',PERMIT_ENDED:'本次资料授权已结束。',
    REFERENCE_ONLY:'仅能核实名录或位置，尚无独立看点。',KEPT_BETTER:'保留了信息更完整的旧版介绍。'
  }
  const label=why[check.status]??(!done?'正在核查公开资料。':rows.some(r=>/SUBJECT|DISTRICT|NAME/.test(r.code))?
    '原文未能同时核对地点主体和所在区。':'没有取得可核实的独立介绍。')
  const box=node(parent,'details','','guide-progress')
  node(box,'summary','本站资料核对'+(requests?' · 搜索 '+requests+' 次':''))
  node(box,'p',label,'hint')
  if(requests)node(box,'small','核读搜索返回的原文 '+pages+' 篇'+(done?' · 含排队 '+(rows.at(-1).ms/1000).toFixed(1)+' 秒':''))
}
function readingPanel(parent,j,station,arrived){
  const section=node(parent,'div','','reading-panel')
  const trip=j.tripId,stationNo=j.station,version=j.version
  let seq=0
  function paint(route){
    section.replaceChildren()
    renderStopGuide(section,route,station,{arrived})
    const s=route.stops?.find(p=>p.id===station.id)
    if(station.kind==='activity')guideProgress(section,s?.guideCheck)
    if(!s?.guidePending)return
    const status=node(section,'small',seq>=34?'最新资料将在下次查看时更新。':'正在核对公开资料，可继续行程。')
    status.setAttribute('role','status')
    if(seq<34)setTimeout(refresh,seq<3?2300:5000)
  }
  const current=()=>section.isConnected&&app.journey?.tripId===trip&&app.journey?.version===version&&
    app.journey?.station===stationNo
  async function refresh(){
    if(!current())return
    if(pending||document.hidden){setTimeout(refresh,2500);return}
    seq++
    try{
      const {journey}=await request('walk/current',{})
      if(!current()||pending||journey?.version!==version||journey?.tripId!==trip||
         journey?.station!==stationNo||!journey.route)return
      const opened=section.querySelector('details.cw-stop-guide')?.open
      const expanded=section.querySelector('.guide-progress')?.open
      paint(journey.route)
      const log=section.querySelector('.guide-progress')
      if(log&&expanded)log.open=true
      const details=section.querySelector('details.cw-stop-guide')
      if(details&&opened!==undefined)details.open=opened
    }catch{
      const status=section.querySelector('[role=status]')
      if(current()&&status)status.textContent='资料更新中断，保留现有路线与到站操作。'
    }
  }
  paint(j.route)
}
function walk() {
  const j = app.journey
  const before = j.state === 'CONFIRMED', arrived = j.state === 'ARRIVED'
  const last = j.station === j.stopCount, r = j.route
  const valid = validRoute(r) && j.simulated === demo() && r.timeline.length === j.stopCount+1
  const current = j.station || 1
  const station = valid ? r.timeline[current] : null
  page('walk',before ? '05  /  行程已确认' : '05  /  第 '+current+' 站，共 '+j.stopCount+' 站',
    !valid ? '路线已失效' : before ? '准备出发' : arrived ? '已到达' : '下一站',
    !valid ? '临时路线已清除，请结束或取消行程。' : before ? '按下开始后，逐站确认你的进度。' :
    arrived ? last ? '最后一站，结束后可留下评价。' : '准备好后再继续。' : '接近时请核对站名，由你确认到达。不开定位也能继续。')
  if (!valid) hideMap()
  if (valid) {
    if (before) {
      node(main,'h2','从'+r.timeline[0].name+'出发')
      node(main,'p','第一站 · '+station.name,'metric')
      summary(main,r)
    } else {
      const progress = node(main,'div','','progress')
      progress.setAttribute('role','progressbar')
      progress.setAttribute('aria-valuemax',j.stopCount)
      progress.setAttribute('aria-valuenow',arrived ? current : current-1)
      progress.setAttribute('aria-label','到达进度')
      for (let i=1; i<=j.stopCount; i++) {
        node(progress,'span','',i < current || (i === current && arrived) ? 'done' : i === current ? 'going' : '')
      }
      if(!walkOnly(j))node(main,'b',travelMode(j))
      test(node(main,'h2',station.name,'destination'),'station')
      stopClock=renderTripClock(main,j)
      if (arrived) {
        node(main,'p',station.stay ? stayLabel(station)+' '+duration(station.stay) : last ? '已到终点' : '途经此站','metric')
        if (station.wait) node(main,'p',station.waitReason+' · 预计 '+formatTime(station.begin)+' 开始','hint')
        if (!last) node(main,'p','下一站 · '+r.timeline[current+1].name)
      } else node(main,'p','从'+r.timeline[current-1].name+'出发 · '+(!walkOnly(r)?segment(r.legs[current-1],r):'步行'),'hint')
    }
    mapControls(main,r)
    renderGuidance(j)
    readingPanel(main,j,station,arrived)
    if (!before && !arrived && walkOnly(j)) navigation(more(main,'备用导航 · 高德 App 或网页'),j)
    if(!before&&(batchLink||desktop||app.capabilities.walkMap)){
      button(main,'查看全程与到站进度','walk-overview',overview,'secondary wide')
      if(!demo())node(main,'small','请在结束前查看规划路线。结束后清除高德路线，保留手动到站进度。')
    }
    const all = more(main,(before?'全部站序':'原规划站序')+' · '+j.stopCount+' 段',before)
    timeline(all,r,before ? 0 : current,arrived)
    node(main,'p','临时路线最晚保留到 '+dateLabel(j.expiresAt)+'。刷新或从地图返回可继续，服务重启后会清除。请以现场路牌和交通信号为准。','hint')
    if (before) bottom(transit(j)?'开始出行':cycling(j)?'开始骑行':'开始漫步','begin',() => advance('start'))
    else if (!arrived) bottom(station?.space?.kind==='area'?'到达集合点，开始探索':station?.space?.kind==='line'?'到达街段，开始漫步':'我已到达','arrive',() => advance('arrive'))
    else if (last) bottom(ownDesktop||ownHandset?'查看全程并结束':transit(j)?'结束出行':cycling(j)?'结束骑行':'结束漫步','finish',() => ownDesktop||ownHandset?reviewEnd('finish'):advance('finish'))
    else bottom(['line','area'].includes(station?.space?.kind)?'探索结束，前往下一站':'前往下一站','next',() => advance('next'))
  }
  const line = node(main,'div','','line')
  if (!before) button(line,'提前结束','early',async () => {
    if((ownDesktop||ownHandset)&&valid&&j.expiresAt>Date.now())return reviewEnd('early')
    if (await ask(transit(j)?'现在结束出行？':cycling(j)?'现在结束骑行？':'现在结束漫步？',demo()?'保留手动确认的进度，结束后可以评价。':'会清除高德路线，保留手动确认的进度，可以评价这次体验。','提前结束')) await advance('early')
  },'text')
  button(line,'取消行程','cancel',async () => {
    if (await ask('取消本次行程？','会清除路线，无法继续或评价本次行程。','取消行程')) await advance('cancel')
  },'text danger')
}
function openTrips(origin,section='records',selected=''){
  returnFromTrips=origin
  tripSection=section
  return historyList(selected)
}
async function historyList(selected=''){
  Object.assign(app,await request('trips/list'))
  if(selected&&![...app.trips,...(app.memory?.requests||[])].some(r=>r.tripId===selected||r.requestId===selected))selected=''
  const plans=tripSection==='plans'
  const label=plans?'待出行计划':'行程记录'
  const explain=plans?'保存的是你确认的出行条件，出发前需要重新核验。':
    demo()?'本次演示的记录和模拟路线会在关闭启动窗口后清空。':
    app.memory?.enabled?'已开启本设备记忆。按原条件重新规划时，路线可能变化。':'仅本次会话可见。可在规划页开启本设备记忆。'
  page(selected?'trip-detail':'history',plans?'出发之前':'北京  /  漫步手记',selected?(plans?'计划详情':'行程详情'):label,explain)
  const idle=()=>{
    if(app.ref||active(app.journey))throw Error('请先返回并完成或放弃当前规划或漫步。')
  }
  const restore=async(row,saved,match=false)=>{
    idle()
    if(!await ask(match?'按原条件重新检索地点？':saved?'恢复待出行计划？':'使用这些条件重新规划？',
       match?'将替换当前表单，按记录中的条件重新匹配地点。请核对新候选与路线，原行程记录保持不变。':
        '将替换正在填写的内容。请核对日期与时间，重新检索并计算路线，结果可能不同。'))return
    const out=saved?await request('requests/restore',{requestId:row.requestId,version:row.version}):null
    const source=saved?out.request:row
    if(source.preferenceUnavailable&&!await ask('原偏好暂不可用','方案已修改、删除或未选用。可以保留其他出行条件，按新需求规划，原记录不变。','不使用原偏好'))return
    const copy=structuredClone(source.draft)
    if(out)app.memory=out.memory
    seed(copy?.mode||row.mode)
    recalculated=!saved&&!plans
    if(copy)draft=copy
    if(!saved&&Date.parse(draft.date+'T'+draft.depart+':00+08:00')<=Date.now()){
      Object.assign(draft,nextDeparture())
      refreshLatest()
    }
    intent=''
    const pref=source.preferenceUnavailable?null:source.preference
    restoredDIY=pref?{name:pref.name,ref:{id:pref.id,version:pref.version}}:null
    attached=saved&&!source.preferenceUnavailable?{requestId:row.requestId,requestVersion:out.request.version,snapshot:JSON.stringify(draft)}:null
    touched=manual=true
    edit()
    if(match)return resolve()
    say(!draft.start?'请补充起点并核对出发时间。':'请核对出发时间，地点和路线将重新计算。')
  }
  const remove=async(row,cancel=false)=>{
    if(!row.requestId&&app.ref)throw Error('请先完成或放弃当前规划。')
    if(!await ask(cancel?'取消这份待出行计划？':'确认删除此记录？',cancel?'计划会标注为已取消。':row.requestId?'此计划将被删除，无法撤销。':'将删除这条记录及关联评价，无法撤销。已使用的次数不变。'))return
    if(row.requestId){
      await request(cancel?'requests/cancel':'requests/delete',{requestId:row.requestId,version:row.version})
      if(attached?.requestId===row.requestId)attached=null
    }else{
      await request('trips/delete',{tripId:row.tripId,confirmation:'DELETE_TRIP'})
      if(reviewedTrip?.tripId===row.tripId)reviewedTrip=null
    }
    await historyList()
    say(cancel?'计划已取消。':'已删除。')
  }
  let drawRoute=recapRoute
  if(batchLink&&selected&&!plans&&demo()&&document.querySelector('link[href$="recap-map.css"]')){
    const {showRecap}=await import('./recap-map.mjs')
    drawRoute=(root,trip)=>showRecap(root,trip,node,duration)
  }
  myTrips({root:main,trips:app.trips,memory:app.memory,selected,button,node,onDetail:historyList,
    section:tripSection,demo:demo(),drawRoute,
    share:(root,trip)=>mountShare({root,trip,demo:demo(),desktop:!!desktop}),
    onRecalculate:row=>restore(row,false,true),
    onReplan:row=>restore(row,false),onRestore:row=>restore(row,true),onDelete:row=>remove(row),
    onCancel:row=>remove(row,true),onReview:row=>{
      if(app.ref)throw Error('请先返回并完成或放弃当前规划，再修改评价。')
      return feedback({...row,state:row.state==='ENDED_EARLY'?'EARLY':row.state},true)
    },onContinue:row=>app.journey?.tripId===row.tripId&&active(app.journey)?walk():sync(false,true)})
  const current=app.journey
  if(!plans&&selected&&selected===lastViewport&&current?.tripId===selected&&
    ['FINISHED','EARLY'].includes(current.state)&&desktop?.host.dataset.state==='ready'&&
    app.capabilities.enabled&&app.capabilities.until>Date.now()){
    $('layout').dataset.mapScope='overview'
    desktop.page(true) // blank layer removes all markers, paths and selection
    mapChanged()
    const legend=main.querySelector('.trip-summary h3')
    if(legend)legend.textContent='刚才查看的街区 · 仅底图'
    const hint=desktop.host.querySelector('.hint')
    if(hint)hint.textContent='高德街区底图 · 规划路线已清除'
  }
  lastViewport=null
  if(!plans&&selected&&current?.tripId===selected&&active(current)&&current.expiresAt>Date.now()&&
    validRoute(current.route)&&current.route.timeline.length===current.stopCount+1&&
    app.trips.some(t=>t.tripId===selected&&active(t))){
    $('layout').dataset.mapScope='overview'
    $('map-slot').classList.remove('folded')
    desktop?.page(true)
    mapChanged()
    node(main,'p','确认时的规划路线 · 非实际 GPS 轨迹。'+(demo()?'':'结束后将清除高德路线。'),'hint')
    mapControls(main,current.route)
    diagram(main,current.route,current.station)
    timeline(main,current.route,current.station,current.state==='ARRIVED')
  }
  bottom(selected?'返回'+label:'返回','back-edit',goBack)
}
function finishOrigin(j){
  return ()=>app.trips?.some(r=>r.tripId===j.tripId)?completed(j):sync(true)
}
function completed(j){
  if(!rateable(j))return sync(false,true)
  page('completed','06  /  行程摘要',j.state==='EARLY'?'已提前结束':transit(j)?'公交出行完成':cycling(j)?'骑行完成':'漫步完成','本次行程已经结束，可以查看或修改已保存的评价。')
  node(main,'h2',!walkOnly(j)?travelMode(j):modes[j.mode]||'本次漫步')
  renderTripClock(main,j)
  button(main,'回顾与分享','recap-now',()=>openTrips(finishOrigin(j),'records',j.tripId),'secondary wide')
  button(main,'行程记录','my-trips',()=>openTrips(finishOrigin(j)),'secondary wide')
  button(main,'查看或修改评价','review-feedback',()=>feedback(j),'secondary wide')
  bottom('再规划一次','again',planAgain)
}
async function leaveReview(){
  if(review&&!await review.canLeave(ask))return false
  review=null
  return true
}
async function feedback(j,history=false,hints=[]) {
  if(!rateable(j))return terminal(j)
  fromHistory=history
  reviewedTrip=j
  page('feedback',history?'行程记录  /  评价':transit(j)?'06  /  出行评价':cycling(j)?'06  /  骑行评价':'06  /  漫步评价',history?'查看与修改评价':j.state==='EARLY'?'已提前结束':transit(j)?'公交出行完成':cycling(j)?'骑行完成':'漫步完成',
    (!walkOnly(j)?travelMode(j)+'。':'')+'行程已记录。点击即保存单项评价，也可以跳过或撤回。')
  renderTripClock(main,j)
  if(history)bottom('返回行程详情','return-detail',goBack)
  else {
    bottom('返回规划','again',async()=>{if(await leaveReview())return planAgain()})
    const links=node(main,'div','','pair')
    button(links,'回顾与分享','recap-now',async()=>{if(await leaveReview())return openTrips(finishOrigin(j),'records',j.tripId)},'secondary')
    button(links,'行程记录','my-trips',async()=>{if(await leaveReview())return openTrips(finishOrigin(j))},'text')
  }
  review=await instantFeedback({root:main,tripId:j.tripId,request,themes,memory:!!app.memory?.enabled,personalized:!!app.profile?.enabled,
    paceLabel:cycling(j)?'骑行节奏':transit(j)?'出行节奏':'步行节奏',hints})
}
function checkOnReturn(event) {
  // A click from the map frame back into this page also produces window.focus.
  // A status read at that instant would make the user's next business click a no-op.
  if ((desktop || bottomMap.active()) && event.type === 'focus' && !waitingForNavigation) return
  if (!pending && !review?.busy() && app.connected && document.visibilityState === 'visible') {
    waitingForNavigation = false
    run(() => paintIntent ? refreshModel() : sync())
  }
}
window.addEventListener('pagehide',() => {
  stopClock?.()
  cancelFix()
  clearMap()
  const agree = document.querySelector('[data-testid="agree"]')
  if (agree) agree.checked = false
  const share = document.querySelector('[data-testid="share-categories"]')
  if(share)share.checked=false
})
window.addEventListener('pageshow',e => { if (e.persisted) location.reload() })
window.addEventListener('focus',checkOnReturn)
document.addEventListener('visibilitychange',checkOnReturn)
run(async()=>{
  await sync()
  if(!batchLink||(!demo()&&!ownDesktop&&!ownHandset)||!app.connected||app.ref||active(app.journey))return
  if(['#batch-plans','#batch-records'].includes(entryHash)){
    if(await leaveReview())return openTrips(planAgain,entryHash==='#batch-plans'?'plans':'records')
  }
  if(entryHash==='#batch-memory'&&await leaveReview()){
    edit()
    const item=main.querySelector('[data-testid=enable-memory],[data-testid=disable-memory]')?.closest('details')
    if(item){item.open=true;item.scrollIntoView({block:'start'})}
  }
})
