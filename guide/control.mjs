import {drawable,makeGeometry,usable} from './geometry.mjs'
import {canTrack,createTracker,intervalMs} from './tracker.mjs'

const ns = 'http://www.w3.org/2000/svg'
const tid = (el,name) => { el.dataset.testid = 'guide'+(name ? '-'+name : ''); return el }
function svg(parent,tag,attrs,content) {
  const el = parent.ownerDocument.createElementNS(ns,tag)
  for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,value)
  if (content) el.textContent = content
  parent.append(el)
  return el
}
function diagram(box,g,view,fix,progress,simulated) {
  const {lines,pins,unit,scale,dot,explore,arrow} = g.display(view,fix,progress)
  box.replaceChildren()
  const label = (simulated ? '模拟' : '')+(view === 'follow' ? '本段' : '全程')+
    '步行示意图，深绿线通往'+g.target.name+(dot ? '，蓝点为当前位置' : '')
  const map = tid(svg(box,'svg',{viewBox:'0 0 340 200',role:'img','aria-label':label}),'svg')
  for (const s of explore) {
    if(s.kind==='area')svg(map,'circle',{cx:s.at[0],cy:s.at[1],r:s.radius,class:'cg-area'})
    else svg(map,'polyline',{points:s.points,class:'cg-street'})
  }
  if (view === 'overview') for (const line of lines) {
    if (!line.active) svg(map,'polyline',{points:line.points,class:'cg-other'})
  }
  const {points} = lines.find(l=>l.active)
  svg(map,'polyline',{points,class:'cg-edge'})
  svg(map,'polyline',{points,class:'cg-leg'})
  if (dot) tid(svg(map,'circle',{cx:dot[0],cy:dot[1],r:fix.accuracyM*scale,class:'cg-range'}),'accuracy')
  if (arrow&&arrow.bearing!==null) svg(map,'path',{d:'M-5 3L0 -3L5 3',class:'cg-turn',
    transform:'translate('+arrow.at.join(' ')+') rotate('+arrow.bearing+')'})
  for (const {i,spot:[x,y],at} of pins) {
    if (x !== at[0] || y !== at[1])
      svg(map,'line',{x1:at[0],y1:at[1],x2:x,y2:y,class:'cg-link'})
    svg(map,'circle',{cx:x,cy:y,r:11,class:i === g.index ? 'cg-pin cg-goal' : 'cg-pin'})
    svg(map,'text',{x,y:y+4,'text-anchor':'middle'},g.leg.rerouted&&i===g.index-1?'起':i ? String(i) : '起')
  }
  if (dot && Number.isFinite(fix.heading)) tid(svg(map,'path',{d:'M0 -21L-7 -9L0 -11L7 -9Z',
    class:'cg-course',transform:'translate('+dot.join(' ')+') rotate('+fix.heading+')'}),'heading')
  if (dot) tid(svg(map,'circle',{cx:dot[0],cy:dot[1],r:7,class:'cg-dot'}),'dot')
  svg(map,'path',{d:'M319 11L312 30L319 26L326 30Z',class:'cg-north'})
  svg(map,'text',{x:319,y:42,'text-anchor':'middle',class:'cg-unit'},'北')
  if (unit) {
    svg(map,'path',{d:'M14 184v4h'+unit*scale+'v-4',class:'cg-scale'})
    svg(map,'text',{x:14,y:180,class:'cg-unit'},unit >= 1000 ? unit/1000+' 公里' : unit+' 米')
  }
}

function walkingTime(seconds) {
  return seconds < 60 ? '不到 1 分钟' : Math.round(seconds/60)+' 分钟'
}

const compass=angle=>['北','东北','东','东南','南','西南','西','西北'][Math.round(angle/45)%8]
const metres=value=>value<1?'不足 1 米':Math.round(value)+' 米'

export function createGuide({container,convert,reroute,onFix,onView,onTracking}) {
  const doc = container.ownerDocument, host = doc.defaultView
  function append(parent,tag,cls,text='') {
    const el = doc.createElement(tag)
    el.className = 'cg-'+cls
    el.textContent = text
    parent.append(el)
    return el
  }
  function action(parent,name,label,fn) {
    const b = tid(append(parent,'button',name,label),name)
    b.type = 'button'
    b.addEventListener('click',fn)
    return b
  }
  let journey,caps,g,key,expiry,fix,notice='',view='overview'
  let destroyed=false,busy=false,asking=false,external=false,fraction=0
  let departures=0,alternate,rerouting,cooldown=0,recheck
  const root = tid(append(container,'section','guide'))
  root.hidden = true
  root.setAttribute('aria-label','步行引导')
  const views = append(root,'div','views')
  const follow = action(views,'follow','路线跟随',()=>choose('follow'))
  const overview = action(views,'overview','路线总览',()=>choose('overview'))
  const box = append(root,'div','box')
  const legend = append(root,'small','legend')
  const spaceHint = append(root,'small','space')
  const panel = append(root,'div','panel')
  const cue=append(panel,'div','cue')
  const bearing=tid(append(cue,'span','bearing'),'bearing')
  const direction=tid(append(cue,'strong','direction'),'direction')
  const next=tid(append(cue,'span','next'),'next')
  const metric = tid(append(panel,'p','metric'),'metric')
  const course = tid(append(panel,'p','moving'),'moving')
  const status = tid(append(panel,'p','status'),'status')
  status.setAttribute('role','status')
  const retry=action(panel,'reroute','从当前位置重算本段',recalculate)
  const charge=append(panel,'small','charge')
  const steps=append(panel,'details','instructions')
  const summary=append(steps,'summary','summary')
  const items=append(steps,'ol','list')
  const start = action(panel,'start','',()=>{
    if (busy || !ready()) return
    notice = ''
    if (journey.simulated) {
      busy = true
      simulate(.12)
    } else if (canTrack(journey,caps,convert)) {
      asking = true
      render()
      decline.focus({preventScroll:true})
    }
  })
  const consent = append(panel,'div','consent')
  const policy = append(consent,'p','policy')
  const decisions = append(consent,'div','row')
  const decline = action(decisions,'decline','暂不开启',()=>{ stop(); start.focus({preventScroll:true}) })
  action(decisions,'consent','同意并定位本段',event=>{
    if (busy || !asking || !ready() || !canTrack(journey,caps,convert)) return
    asking = false
    busy = true
    render()
    tracker.start(event,journey,caps)
    if (busy) halt.focus({preventScroll:true})
  })
  const simulation = append(panel,'div','row')
  const step = action(simulation,'step','模拟前进',()=>simulate(Math.min(.99,fraction+.2)))
  const near = action(simulation,'near','模拟接近',()=>simulate(.999))
  const halt = action(panel,'stop','',()=>{ stop(); start.focus({preventScroll:true}) })
  const tracker = createTracker(host,{convert,onTracking,allowed:()=>busy && ready(),
    onPoint:point=>{
      if (point.capturedAtMs!==fix?.capturedAtMs) {
        departures=g.match(point).state==='off'?departures+1:0
        if (rerouting) { rerouting.abort();rerouting=null }
        notice=''
      }
      fix=point
      render()
      publish()
    },
    onFailure:message=>reset(message)})

  function publish(){
    if(!journey.simulated&&fix&&ready())onFix?.(alternate?{...fix,reroutePath:alternate.path}:fix)
  }
  function build(){
    const route=journey.route
    g=makeGeometry(alternate?{...journey,route:{...route,
      legs:route.legs.map((l,i)=>i===journey.station-1?alternate:l)}}:journey)
    items.replaceChildren()
    for(const step of g.instructions)append(items,'li','step-line',step.instruction||step.road||'按路线前行')
    summary.textContent='本段步行指引 · '+g.instructions.length+' 步'
  }
  async function recalculate(event){
    if(event?.type!=='click'||event.isTrusted!==true||host.navigator.userActivation?.isActive!==true||caps.navigation!==true||
       !busy||!ready()||!canTrack(journey,caps,convert)||typeof reroute!=='function'||departures<2||
       rerouting||Date.now()<cooldown||!fix||Date.now()-fix.capturedAtMs>=45000)return
    const {tripId,version,station}=journey,capturedAtMs=fix.capturedAtMs
    const request=rerouting=new AbortController()
    cooldown=Date.now()+60000
    clearTimeout(recheck)
    recheck=setTimeout(()=>render(),60000)
    render()
    try {
      const {leg}=await reroute({tripId,version,station,capturedAtMs,signal:request.signal})
      if(request.signal.aborted||!ready()||fix?.capturedAtMs!==capturedAtMs)return
      if(Date.now()-capturedAtMs>=45000||leg?.to!==g.target.id||leg.simulated===true||
        !Number.isFinite(leg.meters)||leg.meters<=0||!Number.isFinite(leg.seconds)||leg.seconds<=0||
        !drawable(leg.path))throw Error()
      alternate={...leg,rerouted:true}
      build()
      departures=0
      notice=''
      choose('follow')
      publish()
    } catch(error) {
      if(request.signal.aborted)return
      if(['EXPIRED','STALE','LIVE_DISABLED','LIVE_LIMIT','LIVE_UNKNOWN','NETWORK','GUIDE_SAMPLE'].includes(error?.code))
        return reset('重算未能完成，已停止定位。')
      notice='未能核验新路线，请先对照原路线。'
    } finally {
      if(rerouting===request){rerouting=null;render()}
    }
  }
  function ready() {
    return !destroyed && root.isConnected && doc.visibilityState === 'visible'
      && journey?.state === 'WALKING' && usable(journey,caps)
  }
  function simulate(amount) {
    if (!busy || !journey?.simulated || !ready()) return
    fraction = amount
    fix = g.simulatedFix(amount)
    render()
  }
  function choose(mode) {
    if (destroyed || !g) return
    view = mode
    render()
    onView?.(view)
  }
  function render() {
    if (!g || destroyed) return
    const mock = journey.simulated, walking = journey.state === 'WALKING'
    const enabled = mock || canTrack(journey,caps,convert)
    const match=g.match(fix)
    const progress=match.state==='on'?match.progress:null
    follow.setAttribute('aria-pressed',String(view === 'follow'))
    follow.textContent = walking ? '路线跟随' : '本段路线'
    overview.setAttribute('aria-pressed',String(view === 'overview'))
    box.hidden = external
    if (external) box.replaceChildren()
    else if(alternate&&view==='overview')diagram(box,makeGeometry(journey),view,fix,null,mock)
    else diagram(box,g,view,fix,progress,mock)
    const prefix = mock ? '模拟 · ' : ''
    legend.textContent = (mock ? '模拟' : '')+(external ? '高德地图 · 蓝线为本段' : '路线示意 · 深绿为本段')+
      (fix ? ' · 蓝点及精度圈为最近位置' : '')
    if(alternate&&view==='overview')legend.textContent+=' · 全程显示原计划'
    const spaces=view==='overview'?g.spaces:[g.spaces[g.index]]
    spaceHint.textContent=[spaces.some(s=>s?.kind==='line')?'橙色虚线标出可探索街段':'',
      spaces.some(s=>s?.kind==='area')?'橙色虚圈为建议探索范围，不代表实际边界':''].filter(Boolean).join(' · ')
    spaceHint.hidden=!spaceHint.textContent
    panel.hidden = journey.state === 'CONFIRMED'
    metric.hidden = !walking
    retry.hidden=charge.hidden=!(walking&&fix&&busy&&!mock&&caps.navigation===true&&departures>=2&&typeof reroute==='function')
    retry.disabled=!!rerouting||Date.now()<cooldown
    retry.textContent=rerouting?'正在核验新路线…':retry.disabled?'重算间隔为 1 分钟':'从当前位置重算本段'
    charge.textContent='点击后将最近位置和本站交给高德规划，计一次步行请求。每次行程最多重算 3 次。'
    steps.hidden=!walking||!g.instructions.length
    cue.hidden=!walking||!!fix&&(!progress||progress.near)
    course.hidden=!walking||!fix||mock
    course.textContent=course.hidden?'':'蓝点为最近位置 · '+(Number.isFinite(fix.heading)?
      '蓝箭头为移动方向，向'+compass(fix.heading):'移动方向未知')
    if (!walking) {
      start.hidden = consent.hidden = simulation.hidden = halt.hidden = true
      metric.textContent = ''
      status.classList.toggle('cg-alert',false)
      status.classList.toggle('cg-close',false)
      status.textContent = panel.hidden ? '' : prefix+(mock ? '本段引导演示已结束。' :
        '停留期间不定位。'+(enabledForNext() ? '出发去下一站时，可重新同意定位。' : ''))
      return
    }
    const turn=g.directions(progress)
    bearing.textContent=turn.bearing===null?'按路线核对方向':'路线建议向'+compass(turn.bearing)
    direction.textContent=turn.instruction||turn.road||'沿步行线前往'+g.target.name
    next.textContent=turn.next?'约 '+metres(turn.until)+' 后 · '+turn.next:''
    next.hidden=!turn.next
    const measure = progress ? metres(progress.meters)
      : g.leg.meters+' 米'
    metric.textContent = (alternate?(view==='overview'?'全程图为原计划 · 临时路线 ':'临时路线 · '):'')+
      (progress ? '预计剩余 ' : '本段计划 ')+measure+' · '+walkingTime((progress || g.leg).seconds)
    const accuracy = fix ? '精度约 '+Math.ceil(fix.accuracyM)+' 米。' : ''
    const text = notice ? notice+'可手动确认到达。'
      : !enabled ? '当前入口未授权定位。沿箭头查看行进方向，到站后手动确认。'
      : asking ? '前往'+g.target.name+'。不开定位也可手动确认到达。'
      : !busy ? (mock ? '合成位置演示，不读取设备位置。' : '可开启前台定位，也可手动确认到达。')
      : !fix ? '正在获取位置，核对完成后显示蓝点。'
      : departures>=2 ? accuracy+'连续两次位置偏离步行线。请核对路牌。'+(!retry.hidden?'必要时可重算本段。':'')
      : departures===1 ? accuracy+'位置可能偏离路线，等待下一次定位复核。'
      : !progress ? accuracy+'暂时无法判断沿线进度，请对照路线和路牌。'
      : progress.near&&progress.exploring ? '已接近约定到访点，核对位置后可确认并开始探索。'+accuracy
      : progress.exploring==='area' ? '已在建议探索范围附近，继续沿线前往集合点。'+accuracy
      : progress.exploring==='line' ? '已接近探索街段，继续沿线前往约定位置。'+accuracy
      : progress.near ? '已接近'+g.target.name+'。请现场核对，再手动确认到达。'+accuracy
      : accuracy+'沿本段前往'+g.target.name+'，到达后请手动确认。'
    status.textContent = prefix+text
    status.classList.toggle('cg-alert',Boolean(notice || (fix && !progress)))
    status.classList.toggle('cg-close',Boolean(progress?.near))
    start.hidden = !enabled || busy || asking
    start.textContent = mock ? '体验模拟引导' : notice ? '重新开启位置引导' : '开启位置引导'
    consent.hidden = !asking
    if (asking) policy.textContent = '仅本段前台定位。本服务将位置发给高德转换坐标，已开启的高德底图会显示蓝点。'+
      '首次后仅在移动时发送，至少间隔 '+Math.ceil(intervalMs(caps)/1000)+' 秒。'+
      '服务仅在内存保留最新转换位置，最多 45 秒，用于你主动点击重算本段，不保存轨迹。'+
      '到站、切后台、撤权或停止后需重新开启。'
    simulation.hidden = !mock || !busy
    step.disabled = fraction >= .99
    near.disabled = fraction >= .999
    halt.hidden = !busy
    halt.textContent = mock ? '结束模拟引导' : '停止定位'
  }
  function enabledForNext() {
    return journey.station < journey.stopCount && caps.guide === true && caps.location === true
      && typeof convert === 'function'
  }
  function clear() {
    tracker.stop()
    rerouting?.abort()
    rerouting=null
    clearTimeout(recheck)
    if(alternate){alternate=null;build()}
    departures=0
    const hadPoint = fix && !journey?.simulated
    fix = null
    busy = asking = false
    fraction = 0
    if (hadPoint) onFix?.(null)
  }
  function reset(message) {
    clear()
    notice = message
    render()
  }
  function stop() {
    reset(busy ? (journey.simulated ? '模拟引导已停止。' : '已停止定位。') : '')
  }
  function leave() {
    if (busy || asking) reset('已暂停引导，返回后请重新开启。')
  }
  function visibility() { if (doc.visibilityState !== 'visible') leave() }
  doc.addEventListener('visibilitychange',visibility)
  doc.addEventListener('freeze',leave)
  host.addEventListener('pagehide',leave)
  function update(j,c) {
    if (destroyed) return
    clearTimeout(expiry)
    if (!usable(j,c)) {
      clear()
      journey = caps = g = key = null
      box.replaceChildren()
      metric.textContent = status.textContent = ''
      root.hidden = true
      return
    }
    const next = [j.tripId,j.version,j.station,j.state,c.mode,c.location,c.guide,c.navigation,c.until,j.expiresAt,intervalMs(c)].join('/')
    const changed = key !== next
    if (changed) {
      const revoked = busy && !journey.simulated && !canTrack(j,c,convert) && j.state === 'WALKING'
      clear()
      notice = revoked ? '本次授权已关闭，已停止定位。' : ''
      view = j.state === 'CONFIRMED' ? 'overview' : 'follow'
      // Subsequent legs can expose consent directly. Only the trusted button
      // click above starts a watch, never this update or a return to the tab.
      asking = j.station > 1 && canTrack(j,c,convert) && doc.visibilityState === 'visible'
    }
    journey = j
    caps = c
    key = next
    build()
    root.hidden = false
    const until = j.simulated ? j.expiresAt : Math.min(j.expiresAt,c.until)
    expiry = setTimeout(()=>update(j,c),Math.min(2147483647,until-Date.now()))
    render()
    if (changed) onView?.(view)
  }
  function setMapVisible(visible) {
    if (destroyed) return
    external = visible === true
    render()
    if (external && g) {
      onView?.(view)
      publish()
    }
  }
  function destroy() {
    if (destroyed) return
    destroyed = true
    clearTimeout(expiry)
    clear()
    doc.removeEventListener('visibilitychange',visibility)
    doc.removeEventListener('freeze',leave)
    host.removeEventListener('pagehide',leave)
    root.remove()
    journey = caps = g = key = null
  }
  return {update,stop,setMapVisible,choose,destroy}
}
