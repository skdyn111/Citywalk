// Served only on the isolated map host. The parent is app/live/frame-client.mjs.
import {createMap,loadMapSdk,drawWalk,validLine} from './map-amap.mjs'

const target=document.querySelector('meta[name=parent-origin]').content
const plot=document.getElementById('plot')
const send=type=>parent.postMessage(type,target)
const abort=new AbortController()
let map,expiry,poll,observer,geometry,deadlineMs,serverUntil
const home={lng:116.414,lat:39.949}
let seq=0,preview=false
function stop(){
  if(abort.signal.aborted)return
  abort.abort()
  clearTimeout(expiry)
  clearTimeout(poll)
  observer?.disconnect()
  removeEventListener('message',guide)
  try{map?.destroy()}finally{send('cw-map-stopped')}
}
function check(ok){if(!ok||abort.signal.aborted||document.hidden)throw Error('MAP_STOP')}
const point=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&x>=115&&x<=118&&y>=39&&y<=42
function shape(route){
  if(preview&&['home','candidates','pending'].includes(route.kind)){
    const {kind,points}=route
    check(Array.isArray(points)&&points.every(p=>point(p.lng,p.lat))&&
      (kind==='home'?points.length<=1:kind==='pending'?points.length>=2&&points.length<=10:
        points.length>=1&&points.length<=150))
    return {kind,points,legs:[]}
  }
  const {checked,simulated,legs,timeline}=route
  check(checked===true&&simulated===false&&Array.isArray(legs)&&legs.length>0&&legs.length<=9&&
    Array.isArray(timeline)&&timeline.length===legs.length+1&&timeline.every(p=>point(p.lng,p.lat)))
  const at=i=>({lng:timeline[i].lng,lat:timeline[i].lat})
  return {kind:'route',points:timeline,spaces:route.spaces,places:[],legs:legs.map(({path,parts},i)=>{
    check(validLine(path))
    if(parts!==undefined)check(Array.isArray(parts)&&parts.length>0&&parts.length<=64&&
      parts.every(p=>['walk','transit'].includes(p?.mode)&&validLine(p.path)))
    return {from:at(i),to:at(i+1),polyline:path,
      ...(parts?{parts:parts.map(({mode,path})=>({mode,path}))}:{})}
  })}
}
function select(index,center){
  if(!Number.isInteger(index)||!geometry.points[index])return false
  plot.dataset.selected=String(index)
  for(const node of plot.querySelectorAll('.map-marker'))node.classList.toggle('active',+node.dataset.index===index)
  if(center)map.focus(geometry.points[index])
  return true
}
function pick(index){
  if(!abort.signal.aborted&&Date.now()<deadlineMs&&select(index,false))send({type:'cw-pick',seq,index})
}
let currentView, currentStation,temporary
function render(next,station=0,view='overview',path){
  if(currentView)map.renderRoute(null,false)
  temporary=path
  delete plot.dataset.selected
  geometry=next
  currentView=view
  currentStation=station
  const {kind,points}=geometry
  let shown={kind,count:points.length,legs:0}
  if(kind==='route'){
    const route=path?{...geometry,rerouted:true,legs:geometry.legs.map((l,i)=>i+1===station?
      {...l,polyline:path,from:{lng:path[0][0],lat:path[0][1]}}:l)}:geometry
    shown=drawWalk(map,route,station,view)
  }
  else if(points.length){
    map.renderPoints(points.map(({lng,lat},i)=>[i,lng,lat]),kind==='candidates',kind!=='home')
    if(kind==='home')map.focus(points[0])
  }
  else if(seq)map.focus(home)
  plot.dataset.renderedKind=shown.kind
  plot.dataset.count=String(shown.count)
  plot.dataset.legs=String(shown.legs)
  if(kind==='route'&&station>0)select(station,false)
}
async function post(action,headers={}){
  check(true)
  const r=await fetch('/product/map/'+action,{method:'POST',headers,mode:'same-origin',
    credentials:'same-origin',redirect:'error',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(4000)])})
  check(r.ok)
  return r
}
async function status(){
  const started=Date.now()
  const response=await post('status')
  check(response.status===204&&visibleLabels())
  const until=Number(response.headers.get('X-CW-Map-Until'))
  if(until>serverUntil){
    const now=Date.now()
    const remaining=response.headers.get('X-CW-Map-Remaining')
    const next=remaining===null?until:started+Number(remaining)
    check(Number.isSafeInteger(until)&&now<deadlineMs&&Number.isSafeInteger(next)&&
      next>deadlineMs&&next<=started+120000)
    clearTimeout(expiry)
    serverUntil=until
    deadlineMs=next
    expiry=setTimeout(stop,next-now)
  }
  poll=setTimeout(()=>status().catch(stop),5000)
}
function visibleLabels(){
  const bounds=plot.getBoundingClientRect()
  return ['.amap-logo','.amap-copyright'].every(selector=>{
    const el=plot.querySelector(selector)
    const rect=el?.getBoundingClientRect()
    const img=el?.querySelector('img')
    return (selector!=='.amap-copyright'||el?.textContent?.trim())&&(!img||img.complete&&img.naturalWidth>0)&&
      rect?.width>0&&rect.height>0&&rect.left>=bounds.left-1&&rect.right<=bounds.right+1&&
      rect.top>=bounds.top-1&&rect.bottom<=bounds.bottom+1
  })
}
async function start({route,mapConfig:c,station,view}){
  const now=Date.now()
  serverUntil=c?.expiresAtMs
  deadlineMs=c?.remainingMs===undefined?serverUntil:c.clientExpiresAtMs
  check(c?.origin===location.origin&&c.available===true&&c.bootstrap&&Number.isSafeInteger(c.expiresAtMs)&&
    Number.isSafeInteger(deadlineMs)&&deadlineMs>now&&deadlineMs-now<=120000&&plot.clientWidth&&plot.clientHeight)
  if(c.remainingMs!==undefined)check(Number.isSafeInteger(c.remainingMs)&&deadlineMs-now<=c.remainingMs&&c.remainingMs<=120000)
  preview=c.preview===true
  geometry=shape(route)
  expiry=setTimeout(stop,Math.max(1,deadlineMs-Date.now()))
  const {id}=await (await post('bind',{'X-Map-Ticket':c.bootstrap})).json()
  check(/^[0-9a-f-]{36}$/.test(id))
  // Public tab discriminator only. Neither the ticket nor a business ID enters a URL.
  history.replaceState(null,'','/embed/'+id)
  const config=await (await post('arm')).json()
  check(config.expires===serverUntil&&Date.now()<deadlineMs&&!window.AMap&&!window._AMapSecurityConfig)
  const AMap=await loadMapSdk(config)
  check(Date.now()<deadlineMs)
  const p=geometry.points[0]||home
  map=createMap(AMap,plot,()=>{},pick,[p.lng,p.lat])
  await map.ready
  check(Date.now()<deadlineMs)
  render(geometry,station,view)
  const deadline=performance.now()+4500
  while(!visibleLabels()){
    check(performance.now()<deadline)
    await new Promise(resolve=>setTimeout(resolve,100))
  }
  await status()
  check(visibleLabels())
  document.getElementById('plus').onclick=map.zoomIn
  document.getElementById('minus').onclick=map.zoomOut
  document.getElementById('fit').onclick=()=>geometry.points.length?map.fit():map.focus(home)
  document.querySelector('nav').hidden=false
  plot.dataset.ready='true'
  let w=plot.clientWidth,h=plot.clientHeight
  observer=new ResizeObserver(()=>{
    try{
      const nw=plot.clientWidth,nh=plot.clientHeight
      if(nw===w&&nh===h)return
      check(map.refresh({layout:true,shrank:nw<w||nh<h}))
      // Recheck the SDK's own attribution after the parent removes the
      // preparation size, including when a narrow phone rotates.
      if(!visibleLabels()){
        delete plot.dataset.ready
        requestAnimationFrame(()=>{
          if(!visibleLabels())return stop()
          if(!abort.signal.aborted)plot.dataset.ready='true'
        })
      }
      w=nw;h=nh
    }catch{stop()}
  })
  observer.observe(plot)
  addEventListener('message',guide)
  send('cw-map-loaded')
}
function guide(e){
  if(e.origin!==target||e.source!==parent||!e.data)return
  const {type,station,view,point:p,reroutePath:path}=e.data
  try{
    check(Date.now()<deadlineMs)
    if(preview&&type==='cw-layer'&&e.data.seq===seq+1){
      seq++
      return render(shape(e.data.route),station,view)
    }
    if(preview&&e.data.seq!==seq)return
    if(type==='cw-focus')return select(e.data.index,true)
    if(type!=='cw-guide'||geometry.kind!=='route')return
    check(Number.isInteger(station)&&station>=0&&
      station<=geometry.legs.length&&['overview','follow','arrived'].includes(view))
    if(p!==null)check(view!=='arrived'&&station>0&&point(p.lng,p.lat)&&Number.isFinite(p.accuracyM)&&p.accuracyM>0&&p.accuracyM<=50&&
      (p.heading===undefined||Number.isFinite(p.heading)&&p.heading>=0&&p.heading<360))
    if(path!==undefined)check(p&&view==='follow'&&validLine(path))
    const changed=temporary?.length!==path?.length||path?.some(([x,y],i)=>temporary[i][0]!==x||temporary[i][1]!==y)
    if(currentStation!==station||currentView!==view||changed)render(geometry,station,view,path)
    if(view!=='arrived')map.displayGuide(null,p,view)
  }catch{stop()}
}
function receive(e){
  if(e.origin!==target||e.source!==parent||e.data?.type!=='cw-map')return
  removeEventListener('message',receive)
  start(e.data).catch(stop)
}
if(parent!==window&&parent===top&&isSecureContext&&location.protocol==='https:'&&target!==location.origin){
  addEventListener('message',receive)
  addEventListener('pagehide',stop,{once:true})
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop()})
  send('cw-map-ready')
}
