import {loadMapSdk,createMap,drawWalk,validLine,validParts} from './map-amap.mjs'

// This cross-origin document receives positions, paths and small integer indexes only.
const origin=document.querySelector('meta[name=cw-parent]')?.content
const plot=document.getElementById('plot')
let controller,layer,seq=0,closed=false,until,pulse,stopLayout
const emit=(type,fields={})=>parent.postMessage({type,...fields},origin)
const coord=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&
 p[0]>=115&&p[0]<=118&&p[1]>=39&&p[1]<=42
function valid({stops,legs,kind,parts}){
 return ['none','points','pending','route'].includes(kind)&&
   Array.isArray(stops)&&stops.length<=150&&stops.every(coord)&&Array.isArray(legs)&&
   (kind==='route'?legs.length>0&&legs.length===stops.length-1&&
     legs.every(validLine)&&(parts===undefined||Array.isArray(parts)&&parts.length===legs.length&&parts.every(validParts)):legs.length===0)
}
async function post(action){
 const r=await fetch('/map/'+action,{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(10500)})
 const reply=await r.json()
 if(!r.ok||reply.ok===false)throw Object.assign(Error('MAP_STOP'),{code:reply.code,retryMs:reply.retryMs})
 return reply
}
function select(index,center){
 if(!layer?.stops[index])return
 if(center){
  const [lng,lat]=layer.stops[index]
  controller.focus({lng,lat})
 }
 plot.dataset.selected=String(index)
 for(const n of plot.querySelectorAll('.map-marker'))n.classList.toggle('active',+n.dataset.index===index)
}
function pick(index){
 if(!closed&&layer?.stops[index]){
  select(index,false)
  emit('cw-pick',{seq,index})
 }
}
function mark(){
 // The parent sends only the count confirmed manually, never a location history.
 if(layer?.kind==='route'&&Number.isInteger(layer.progress)&&layer.progress>=0&&layer.progress<layer.stops.length){
  for(const el of plot.querySelectorAll('.map-marker')){
   const i=Number(el.dataset.index)
   if(i>0)el.dataset.progress=i<=layer.progress?'arrived':'pending'
  }
 }
 if(plot.dataset.selected!=null)select(+plot.dataset.selected,false)
}
function render(data){
 controller.renderRoute(null,false)
 delete plot.dataset.selected
 layer=null
 plot.dataset.renderedKind='none'
 plot.dataset.count='0'
 plot.dataset.legs='0'
 if(!valid(data))return
 const {stops,legs,kind}=data
 let shown={kind,count:stops.length,legs:legs.length}
 if(kind==='route'){
  const point=i=>({lng:stops[i][0],lat:stops[i][1]})
  const route={legs:legs.map((polyline,i)=>({from:point(i),to:point(i+1),polyline,parts:data.parts?.[i]})),places:[],spaces:data.spaces}
  shown=drawWalk(controller,route,data.station,data.view)
 }else if(stops.length)controller.renderPoints(stops.map(([x,y],i)=>[i,x,y]),kind==='points'&&!data.start,true)
 else if(data.start)controller.focus({lng:116.414,lat:39.949})
 layer=data
 plot.dataset.renderedKind=shown.kind
 plot.dataset.count=String(shown.count)
 plot.dataset.legs=String(shown.legs)
 if(Number.isInteger(data.selected))select(data.selected,false)
 requestAnimationFrame(mark)
}
function watchLayout(initial){
 let previous=initial,query,timer
 const settle=()=>{
  const [w,h,ratio]=size()
  if(closed||document.hidden||!w||!h)return
  const [oldW,oldH,oldRatio]=previous
  const dpr=ratio!==oldRatio
  if(w===oldW&&h===oldH&&!dpr)return
  previous=[w,h,ratio]
  try{controller.refresh({layout:true,shrank:w<oldW||h<oldH,dpr})}catch{close()}
 }
 function schedule(){
  clearTimeout(timer)
  timer=setTimeout(settle,120)
 }
 function monitor(){
  query?.removeEventListener('change',monitor)
  query=matchMedia('(resolution: '+devicePixelRatio+'dppx)')
  query.addEventListener('change',monitor)
  schedule()
 }
 const observer=new ResizeObserver(schedule)
 observer.observe(plot)
 document.addEventListener('visibilitychange',schedule)
 window.addEventListener('resize',schedule)
 monitor()
 // Chrome 159 silently changes DPR under Device Mode at a fixed CSS size.
 // In that case neither matchMedia nor device-pixel-content-box fires.
 // Read only the scalar here. Layout is scheduled only on an actual change.
 const density=setInterval(()=>{
  if(!document.hidden&&devicePixelRatio!==previous[2])schedule()
 },250)
 return ()=>{
  clearInterval(density)
  query.removeEventListener('change',monitor)
  document.removeEventListener('visibilitychange',schedule)
  window.removeEventListener('resize',schedule)
  observer.disconnect()
  clearTimeout(timer)
 }
}
const size=()=>[plot.clientWidth,plot.clientHeight,devicePixelRatio]
function close(error){
 if(closed)return
 closed=true
 clearTimeout(until);clearTimeout(pulse)
 stopLayout?.()
 window.removeEventListener('message',receive)
 controller?.destroy()
 emit('cw-stop',{code:error?.code})
}
function receive(e){
 if(closed||e.origin!==origin||e.source!==parent||!e.data)return
 const d=e.data
 try{
  if(d.type==='cw-layer'&&Number.isSafeInteger(d.seq)&&d.seq>seq){
   seq=d.seq
   render(d)
   emit('cw-rendered',{seq,kind:plot.dataset.renderedKind})
  }else if(d.type==='cw-focus'&&d.seq===seq&&Number.isInteger(d.index))select(d.index,true)
  else if(d.type==='cw-refresh'){
   post('refresh').then(r=>{
    if(closed)return
    if(r.ok&&controller.refresh()){
     plot.dataset.refreshCount=String(Number(plot.dataset.refreshCount)+1)
     emit('cw-refreshed')
    }else emit('cw-refresh-failed')
   }).catch(e=>{
    if(closed)return
    if(e.code&&e.code!=='MAP_REFRESH_RATE')return close(e)
    emit('cw-refresh-failed',{code:e.code,retryMs:e.retryMs})
   })
  }
 }catch(e){close(e)}
}
async function check(){
 try{
  const {warning,canRebuild}=await post('status')
  if(!closed){
   if(warning||canRebuild===false)emit('cw-warning',{warning,canRebuild})
   pulse=setTimeout(check,5000)
  }
 }catch(e){close(e)}
}
async function boot(){
 if(parent===window||parent!==top||location.origin!=='http://127.0.0.1:'+location.port||
   !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)||location.origin===origin)return
 window.addEventListener('pagehide',close,{once:true})
 const deadline=performance.now()+4000
 while(!plot.clientWidth||!plot.clientHeight){
  if(closed||performance.now()>=deadline)throw Error('NO_LAYOUT')
  await new Promise(resolve=>setTimeout(resolve,40))
 }
 const config=await post('config')
 if(closed)return
 until=setTimeout(()=>close({code:'MAP_EXPIRED'}),Math.max(0,config.expires-Date.now()))
 const AMap=await loadMapSdk(config).catch(async e=>{
  // Report an explicit SDK callback refusal to the existing ticketed desktop
  // channel before detaching. No vendor text, script URL or keys cross it.
  if(!closed&&e.message==='MAP_SDK_REJECTED'){
   await post('denied')
   throw Object.assign(e,{code:'MAP_DENIED'})
  }
  throw e
 })
 if(closed)return
 const initial=size()
 controller=createMap(AMap,plot,()=>{},pick,[116.414,39.949])
 await controller.ready
 if(closed)return
 // The SDK can signal complete before its original attribution is filled.
 // Wait locally, without sending anything or supplying our own copyright.
 const untilLabel=performance.now()+4500
 while(!closed&&document.querySelector('.amap-logo,.amap-copyright')){
  const label=document.querySelector('.amap-copyright'),logo=document.querySelector('.amap-logo')
  if(label?.getBoundingClientRect().width>0&&logo?.getBoundingClientRect().width>0)break
  if(performance.now()>=untilLabel)return close({code:'MAP_ATTRIBUTION'})
  await new Promise(resolve=>setTimeout(resolve,100))
 }
 if(closed)return
 const ready=await post('ready')
 if(!ready.ok)throw Error('AUTH')
 if(closed)return
 document.querySelector('nav').hidden=false
 document.getElementById('plus').onclick=controller.zoomIn
 document.getElementById('minus').onclick=controller.zoomOut
 document.getElementById('fit').onclick=()=>layer?.stops.length?controller.fit():controller.focus({lng:116.414,lat:39.949})
 stopLayout=watchLayout(initial)
 plot.dataset.refreshCount='0'
 plot.dataset.ready='true'
 window.addEventListener('message',receive)
 emit('cw-ready',{canRebuild:ready.canRebuild})
 pulse=setTimeout(check,5000)
}
boot().catch(async error=>{
 // A refused direct resource can surface as a generic script failure. Query
 // only the local gate for its public stop code, never retry the SDK request.
 if(!closed&&!error.code){
  try{await post('status')}catch(e){if(e.code)error=e}
 }
 close(error)
})
