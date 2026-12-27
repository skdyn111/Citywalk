// The controlled desktop browser serves the child frame via signed, single-use requests.
// This parent has no SDK, map credentials, or H5 /product/map/* lease.
import {routeLayer} from '../experience/desktop-map.mjs'
import {el,button,glyph} from './ui.mjs'

const empty=()=>({kind:'none',stops:[],legs:[]})
const pin=p=>[p.lng,p.lat]
const point=p=>p?.simulated!==true&&Number.isFinite(p?.lng)&&Number.isFinite(p?.lat)&&
  p.lng>=115&&p.lng<=118&&p.lat>=39&&p.lat<=42
const loopback=/^http:\/\/127\.0\.0\.1:\d{1,5}$/
const failures=new Map([
 ['MAP_EXPIRED','地图使用时间已到。'],['MAP_DENIED','地图未获授权。'],
 ['MAP_NETWORK','地图连接中断。'],['MAP_SDK','地图组件暂时无法加载。'],
 ['MAP_INSTANCE_LIMIT','地图实例暂时不可用。'],['MAP_ATTRIBUTION','地图署名未能完整加载。'],
 ['MAP_RESERVATION','地图额度不可用。'],['MAP_SECURITY','地图安全校验未通过。'],
 ...['BROWSER','PROJECT','SESSION','VENDOR'].map(s=>['MAP_'+s+'_LIMIT','地图可用次数已用完。']),
])
const retryable=new Set(['MAP_INSTANCE_LIMIT','MAP_NETWORK','MAP_SDK','MAP_ATTRIBUTION'])

// Only planning layers belong to a bid. The basemap belongs to the session.
export function overlayExpiry(mode,planUntil,pointUntil){
 const plan=mode==='home'?Infinity:Number.isSafeInteger(planUntil)?planUntil:0
 return Math.min(plan,pointUntil==null?Infinity:Number.isSafeInteger(pointUntil)?pointUntil:0)
}
export function mapLifetime(now,until,overlay=Infinity){
 if(!Number.isSafeInteger(until)||until<=now)return {action:'stop'}
 return overlay>now?{action:'keep',until:Math.min(until,overlay)}:{action:'clear',until}
}

function desktopOrigin(){
 const src=document.querySelector('meta[name="cw-map"]')?.content
 if(window!==top||location.pathname!=='/experience/'||!loopback.test(location.origin)||
    !loopback.test(src)||src===location.origin)return null
 try{if(new URL(src).origin===src)return src}catch{}
 return null
}

// Only positions and paths go to the isolated frame. Names, ids and form data stay here.
function project({mode,group,selected,route,focus,start}){
 if(mode==='home'){
  const known=point(start)&&start.admitted!==false&&(!start.expiresAtMs||start.expiresAtMs>Date.now())
  return {layer:known?{kind:'points',start:true,stops:[pin(start)],legs:[]}:{...empty(),start:true},
    expires:known?start.expiresAtMs:undefined,
    hint:known?'已选起点及周边':'北京街区 · 请先选择起点'}
 }
 if(mode==='choices'){
  const options=group?.options
  if(Array.isArray(options)&&options.length&&options.length<=150&&options.every(point)){
   return {layer:{kind:'points',stops:options.map(pin),legs:[]},index:options.findIndex(o=>o.id===selected),
    options,hint:'地图编号对应地点列表'}
  }
  return {layer:empty(),hint:'暂无可显示点位，请核对地点'}
 }
 if(mode==='route'&&Array.isArray(route?.stops)&&route.stops.length){
  const layer=routeLayer(route)
  if(layer.kind!=='none'&&layer.stops.length===1+route.stops.length+Number(!!route.end)){
   return {layer,index:Number.isInteger(focus)&&focus>=0&&focus<route.stops.length?focus+1:-1,
    count:route.stops.length,routeId:route.id,hint:layer.kind==='pending'?'待核验 · 仅显示点位':layer.parts?'紫线乘车 · 绿线步行':'点编号查看对应站点'}
  }
 }
 return {layer:empty(),hint:'无法显示路线，请核对站点'}
}

export function createRealMap({api,container,onPick,onStop,onOrigin,onToggle,notice}){
 const origin=desktopOrigin()
 const host=el(container,'div','real-map')
 host.id='desktop-map'
 const plot=el(host,'div','map-host')
 const status=el(host,'div','real-status')
 const hint=el(status,'span','real-hint')
 hint.setAttribute('role','status')
 const fresh=button(status,'刷新','refresh-map',refresh,'real-action')
 const rebuild=button(status,'重新加载','rebuild-map',boot,'real-action')
 const toggle=glyph(status,'expand','展开地图','map-expand',()=>onToggle?.())
 let frame,ready=false,seq=0,active=null,signature='',denied=false,warning='',canRebuild=true
 let timeout,expiry,refreshTimeout,cooldown
 host.hidden=true
 function deadline(){
  const app=api.app,cap=app.capabilities
  if(!origin||!app.connected||app.simulated===true||cap?.mode!=='live'||!cap.enabled||
    !Number.isSafeInteger(cap.until)||!Number.isSafeInteger(app.expiresAt))return 0
  return Math.min(cap.until,app.expiresAt)
 }
 function watch(){
  clearTimeout(expiry)
  const {action,until}=mapLifetime(Date.now(),deadline(),active?.expires)
  if(action==='stop'){
   drop('地图授权已结束。请重新核对会话。')
   return false
  }
  if(action==='clear'){
   // Forget all old coordinates, ids and selection handlers. Invalidate
   // in-flight picks with a new sequence without recreating the iframe.
   active={layer:empty(),hint:'上次规划已到期，请重新匹配地点。'}
   signature=''
   draw()
  }
  expiry=setTimeout(watch,Math.max(0,until-Date.now()))
  return true
 }
 function send(type,data){
  if(ready&&frame?.isConnected&&deadline()>Date.now())
   frame.contentWindow?.postMessage({type,seq,...data},origin)
 }
 function drop(message,again=false){
  clearTimeout(timeout);clearTimeout(expiry);clearTimeout(refreshTimeout);clearTimeout(cooldown)
  ready=false;warning=''
  frame?.remove()
  frame=null
  fresh.hidden=true
  rebuild.hidden=!again||!canRebuild
  toggle.hidden=toggle.getAttribute('aria-expanded')!=='true'
  host.dataset.state='stopped'
  hint.textContent=message
  denied=!again||!canRebuild
  if(denied){active=null;signature=''}
 }
 function boot(){
  if(frame||denied||host.hidden)return
  if(!watch())return
  host.dataset.state='loading'
  fresh.hidden=rebuild.hidden=true
  toggle.hidden=false
  hint.textContent='正在加载高德地图…'
  frame=document.createElement('iframe')
  frame.title='高德出行地图'
  frame.referrerPolicy='no-referrer'
  frame.setAttribute('sandbox','allow-scripts allow-same-origin')
  frame.setAttribute('allow',"geolocation 'none';camera 'none';microphone 'none'")
  frame.src=origin+'/map-frame.html'
  plot.replaceChildren(frame)
  timeout=setTimeout(()=>drop('地图加载超时，可继续使用列表。',true),45000)
 }
 function label(){
  if(ready)hint.textContent=warning||active?.hint||''
 }
 function draw(){
  const layer=active?.layer??empty()
  seq++
  send('cw-layer',{...layer,...(active?.index>=0?{selected:active.index}:{})})
  label()
 }
 function refresh(){
  if(!ready||fresh.disabled||!active||!watch())return
  fresh.disabled=true
  hint.textContent='正在刷新地图…'
  refreshTimeout=setTimeout(()=>drop('地图刷新超时，可继续使用列表。',true),12000)
  send('cw-refresh')
 }
 function receive(event){
  if(!frame?.isConnected||event.source!==frame.contentWindow||event.origin!==origin||!event.data)return
  const d=event.data
  if(d.type==='cw-stop')return drop((failures.get(d.code)||'地图已停止。')+'可使用列表。',retryable.has(d.code))
  if(deadline()<=Date.now())return drop('地图授权已结束。请重新核对会话。')
  if(active?.expires<=Date.now()&&!watch())return
  if(d.type==='cw-ready'&&!ready){
   clearTimeout(timeout)
   ready=true
   canRebuild=d.canRebuild!==false
   host.dataset.state='ready'
   fresh.hidden=fresh.disabled=false
   draw()
   return
  }
  if(!ready)return
  if(d.type==='cw-warning'){
   if(d.canRebuild===false)canRebuild=false
   warning=d.warning==='MAP_LOW'?'地图额度即将用完':d.warning?'部分地图资源未能加载':''
   return label()
  }
  if(d.type==='cw-refreshed'||d.type==='cw-refresh-failed'){
   clearTimeout(refreshTimeout);clearTimeout(cooldown)
   if(d.type==='cw-refresh-failed')hint.textContent=d.code==='MAP_REFRESH_RATE'?'刷新过快，请稍候':'地图暂时无法刷新'
   cooldown=setTimeout(()=>{fresh.disabled=false;label()},1500)
   return
  }
  if(!active||host.hidden||d.seq!==seq)return
  if(d.type==='cw-rendered'&&d.kind!==active.layer.kind)return drop('地图图层未能显示，可重新加载或查看列表。',true)
  if(d.type!=='cw-pick'||!Number.isInteger(d.index)||!active.layer.stops[d.index]||
    container.hidden||container.inert||container.closest('[aria-busy="true"]'))return
  const i=d.index
  if(active.options){
   const opt=active.options[i]
   if(!opt?.admitted)return notice?.('此地点不可选，请查看列表提示。')
   active.index=i
   return onPick?.(opt.id)
  }
  if(active.count){
   if(!i||i>active.count)return onOrigin?.()
   active.index=i
   onStop?.(i-1)
  }
 }
 function show(view){
  if(!host.isConnected)container.prepend(host)
  window.addEventListener('message',receive)
  window.addEventListener('pagehide',stop)
  host.hidden=false
  toggle.setAttribute('aria-expanded',String(!!view.expanded))
  toggle.title=view.expanded?'收起地图':'展开地图'
  toggle.setAttribute('aria-label',toggle.title)
  if(deadline()<=Date.now())return drop('地图未获授权。请手动选择地点。')
  if(denied){toggle.hidden=!view.expanded;return}
  const next=project(view)
  next.expires=overlayExpiry(view.mode,api.app.ref?.expires,next.expires)
  const key=JSON.stringify([next.layer,next.options?.map(o=>o.id),next.routeId])
  const update=signature!==key||active?.index>=0&&!(next.index>=0)
  const focus=next.index>=0&&next.index!==active?.index
  active=next
  signature=key
  if(!watch())return
  if(!frame){
   if(host.dataset.state!=='stopped')boot()
   else toggle.hidden=!view.expanded
   return
  }
  if(active!==next)return
  if(update)draw()
  else if(focus)send('cw-focus',{index:next.index})
 }
 function clear(){
  if(active){active=null;signature='';draw()}
  host.hidden=true
  if(frame)watch()
 }
 function stop(){
  clear()
  drop('')
  denied=false;canRebuild=true
  delete host.dataset.state
  window.removeEventListener('message',receive)
  window.removeEventListener('pagehide',stop)
  host.remove()
 }
 return {show,clear,stop}
}
