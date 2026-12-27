// Separate from the HTTPS H5 client. Only controlled desktop HTML advertises cw-map.
import {drawable,mapSpaces} from '../../guide/geometry.mjs'
const blank=()=>({kind:'none',stops:[],legs:[]})
const xy=p=>[p.lng,p.lat]
const faults=new Map([
 ['MAP_INSTANCE_LIMIT','当前地图实例积压过多，请稍后重建。'],
 ['MAP_NETWORK','地图网络中断，可稍后重建。'],
 ['MAP_ATTRIBUTION','地图署名未加载完整，请稍后重新加载。'],
 ['MAP_SDK','地图组件暂时不可用，可稍后重建。'],
 ['MAP_BROWSER_LIMIT','本次浏览器地图额度已用完。'],
 ['MAP_PROJECT_LIMIT','地图项目累计额度已用完。'],
 ['MAP_SESSION_LIMIT','本次会话地图额度已用完。'],
 ['MAP_VENDOR_LIMIT','地图服务商已限流，本场停止请求。'],
 ['MAP_EXPIRED','本次地图授权已结束。'],
 ['MAP_RESERVATION','未获地图调用额度，已停止请求。'],
 ['MAP_DENIED','地图服务未获授权。'],
 ['MAP_SECURITY','地图安全检查未通过，已停止请求。']
])
const point=p=>Number.isFinite(p?.lng)&&Number.isFinite(p?.lat)&&p.lng>=115&&p.lng<=118&&p.lat>=39&&p.lat<=42

export function routeLayer(r){
 if(r?.simulated!==false)return blank()
 if(r.checked===false){
  const places=[r.origin,...(r.stops||[]),...(r.end?[r.end]:[])]
  return places.every(point)?{kind:'pending',stops:places.map(xy),legs:[]}:blank()
 }
 if(r.checked!==true||r.feasible!==true||r.validation!=='amap_checked'||!Array.isArray(r.timeline)||
   !r.timeline.every(point)||!Array.isArray(r.legs)||!r.legs.length||r.timeline.length!==r.legs.length+1||
   r.legs.some((l,i)=>!l?.from||!l.to||l.from!==r.timeline[i].id||l.to!==r.timeline[i+1].id||!drawable(l.path)))return blank()
 const layer={kind:'route',stops:r.timeline.map(xy),legs:r.legs.map(l=>l.path.map(([x,y])=>[x,y])),...mapSpaces(r)}
 if(r.transport==='transit'){
  if(r.legs.some(l=>!Array.isArray(l.parts)||!l.parts.length||l.parts.length>64||
    l.parts.some(p=>!['walk','transit'].includes(p?.mode)||!drawable(p.path))))return blank()
  layer.parts=r.legs.map(l=>l.parts.map(({mode,path})=>({mode,path:path.map(([x,y])=>[x,y])})))
 }
 return layer
}
function node(host,tag,content,cls){
 const el=document.createElement(tag)
 if(content)el.textContent=content
 if(cls)el.className=cls
 if(tag==='button')el.type='button'
 host.append(el)
 return el
}
export function startDesktopMap(origin,changed=()=>{}){
 if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)||location.origin===origin||
   location.origin!=='http://127.0.0.1:'+location.port)return
 const style=node(document.head,'link')
 style.rel='stylesheet'
 style.href='./desktop-map.css'
 const host=node(document.querySelector('#layout aside'),'div')
 host.id='desktop-map'
 const plot=node(host,'div',null,'map-host')
 const bar=node(host,'div',null,'line')
 const hint=node(bar,'span','','hint')
 hint.setAttribute('role','status')
 const fresh=node(bar,'button','刷新地图','text')
 const rebuild=node(bar,'button','重建地图','text')
 const toggle=node(bar,'button','收起','text')
 fresh.dataset.testid='refresh-map'
 rebuild.dataset.testid='rebuild-map'
 toggle.dataset.testid='toggle-map'
 let frame,ready=false,folded=false,dirty=false,firstLoad,refreshTimeout,cooldown,seq=0,layer=blank(),rows=[],pick
 function send(type,fields={}){
  if(folded){dirty=true;return}
  if(ready)frame?.contentWindow?.postMessage({type,seq,...fields},origin)
 }
 function drop(message,locked=false){
  clearTimeout(firstLoad);clearTimeout(refreshTimeout);clearTimeout(cooldown)
  folded=dirty=false
  ready=false
  frame?.remove()
  frame=null
  hint.textContent=message
  toggle.hidden=fresh.hidden=true
  rebuild.hidden=false
  rebuild.disabled=locked
  toggle.textContent='收起'
  toggle.setAttribute('aria-expanded','true')
  rebuild.textContent='重新加载地图'
  host.dataset.state='stopped'
  delete host.dataset.preparing
  changed()
 }
 function start(){
  drop('正在加载高德地图…')
  host.dataset.state='loading'
  host.dataset.preparing='true'
  toggle.hidden=false
  changed()
  rebuild.disabled=true
  rebuild.textContent='重建地图'
  const f=document.createElement('iframe')
  f.title='高德出行地图'
  f.referrerPolicy='no-referrer'
  f.setAttribute('sandbox','allow-scripts allow-same-origin')
  f.setAttribute('allow',"geolocation 'none';camera 'none';microphone 'none'")
  f.width='100%'
  f.height=360
  f.src=origin+'/map-frame.html'
  frame=f
  plot.replaceChildren(f)
  firstLoad=setTimeout(()=>drop('地图加载超时，可继续查看文字行程。'),45000)
 }
 function legend(){
  hint.textContent=folded?'地图已收起。':layer.start?(layer.stops.length?'起点及周边':'北京街区 · 匹配起点后可定位'):
   layer.view==='arrived'?'当前地点及周边':layer.view==='follow'?'蓝线 · 前往第 '+layer.station+' 站':
   ({none:'高德地图 · 可拖动缩放',points:'编号对应候选地点',pending:'待核验 · 仅显示点位',
    route:layer.parts?(layer.station?'蓝线为当前段 · ':'')+'紫线乘车 · 绿线步行':layer.station?'蓝线为当前段 · 绿线为其余路段':'绿线为全程路线 · 点编号查看站点'})[layer.kind]
  if(!folded&&layer.spaces&&layer.kind==='route'&&layer.view!=='follow'&&layer.view!=='arrived')
   hint.textContent+=' · 橙色虚线为建议探索范围'
 }
 function highlight(i,fromMap=false){
  const item=rows[i]
  if(!item)return
  for(const row of rows)row.classList.toggle('cw-focused',row===item)
  layer.selected=i
  if(fromMap){
   const fold=item.closest('details')
   if(fold)fold.open=true
   item.scrollIntoView({block:'nearest'})
   // Optional local choice only. A marker cannot submit a request or report arrival.
   pick?.(i)
  }else send('cw-focus',{index:i})
 }
 function receive(event){
  if(!frame||event.source!==frame.contentWindow||event.origin!==origin||!event.data)return
  const d=event.data
  if(d.type==='cw-stop'){
   const locked=faults.has(d.code)&&!['MAP_INSTANCE_LIMIT','MAP_NETWORK','MAP_SDK','MAP_ATTRIBUTION'].includes(d.code)
   return drop((faults.get(d.code)||'地图连接中断。')+'可继续查看文字行程。',locked)
  }
  if(d.type==='cw-ready'&&!ready){
   clearTimeout(firstLoad)
   ready=true
   rebuild.disabled=d.canRebuild===false
   toggle.hidden=false
   fresh.disabled=false
   fresh.hidden=rebuild.hidden=folded
   delete host.dataset.preparing
   host.dataset.state=folded?'folded':'ready'
   changed()
   legend()
   send('cw-layer',layer)
  }
  if(!ready)return
  if(d.type==='cw-rendered'&&d.seq===seq&&d.kind==='none'&&layer.kind!=='none')return drop('地图图层未能显示，请核对逐站安排。')
  if(d.type==='cw-pick'&&d.seq===seq&&Number.isInteger(d.index))highlight(d.index,true)
  if(d.type==='cw-refreshed'||d.type==='cw-refresh-failed'){
   clearTimeout(refreshTimeout)
   const rate=d.code==='MAP_REFRESH_RATE'
   if(rate)hint.textContent='刷新过快，请稍候再试。'
   else if(d.type==='cw-refreshed')legend()
   else hint.textContent='暂时无法刷新，请稍后重试。'
   const ms=rate&&Number.isInteger(d.retryMs)?Math.max(1,Math.min(d.retryMs,1500)):1500
   clearTimeout(cooldown)
   cooldown=setTimeout(()=>{fresh.disabled=false;if(rate)legend()},ms)
  }
  if(d.type==='cw-warning'){
   if(d.canRebuild===false)rebuild.disabled=true
   if(!folded&&d.warning)hint.textContent=d.warning==='MAP_LOW'?'地图额度即将用完，可继续查看文字行程。':'部分地图资源加载失败，可继续查看文字行程。'
  }
 }
 function draw(next,targets=[],selected,onPick){
  layer=next
  rows=targets
  pick=onPick
  seq++
  if(ready)legend()
  if(Number.isInteger(selected))layer.selected=selected
  send('cw-layer',layer)
 }
 function candidates(items,selection){
  const entries=items.flatMap(g=>g.options)
  const targets=selection?.rows??[...document.querySelectorAll('#work label.radio')]
  if(entries.length!==targets.length||!entries.every(point))return
  draw({kind:'points',stops:entries.map(xy),legs:[]},targets,selection?.selected,selection?.onPick)
  if(selection)return
  targets.forEach((row,i)=>{
   row.querySelector('b')?.prepend(String(i+1)+' · ')
   row.addEventListener('click',()=>highlight(i))
   row.querySelector('input')?.addEventListener('change',()=>highlight(i))
  })
 }
 function routes(items,selected=0,onPreview){
  const cards=[...document.querySelectorAll('#work article.route')]
  if(!cards.length||cards.length!==items.length)return
  const pick=i=>{
   cards.forEach((c,j)=>{
    c.classList.toggle('cw-focused',i===j)
    c.querySelector('[data-map-preview]').setAttribute('aria-pressed',String(i===j))
   })
   const layer=routeLayer(items[i])
   draw(layer,layer.stops.map(()=>cards[i]))
   onPreview?.(i)
  }
  cards.forEach((card,i)=>{
   const b=node(card,'button',items[i].checked?'在地图查看路线':'在地图查看点位','text')
   b.dataset.testid='map-route-'+i
   b.dataset.mapPreview='true'
   b.onclick=()=>pick(i)
  })
  pick(selected)
 }
 function timeline(r,list,selected=0,{station=0,view='overview',reveal,progress}={}){
  const targets=[...list.children]
  draw({...routeLayer(r),station,view,...(Number.isInteger(progress)?{progress}:{})},targets,selected)
  targets.forEach((row,i)=>{
   const focus=()=>{reveal?.(i);highlight(i)}
   const pin=row.querySelector('.pin')
   pin.tabIndex=0
   pin.setAttribute('role','button')
   pin.setAttribute('aria-label','在地图查看'+r.timeline[i].name)
   pin.onkeydown=e=>{
    if(e.key==='Enter'||e.key===' '){e.preventDefault();focus()}
   }
   row.addEventListener('click',focus)
  })
 }
 fresh.onclick=()=>{
  fresh.disabled=true
  hint.textContent='正在刷新…'
  refreshTimeout=setTimeout(()=>drop('刷新超时，可继续查看文字行程。'),12000)
  send('cw-refresh')
 }
 rebuild.onclick=()=>{if(!rebuild.disabled)start()}
 toggle.onclick=()=>{
  if(!frame)return
  folded=!folded
  host.dataset.state=folded?'folded':ready?'ready':'loading'
  toggle.setAttribute('aria-expanded',String(!folded))
  toggle.textContent=folded?'展开地图':'收起'
  fresh.hidden=folded||!ready
  rebuild.hidden=folded
  if(ready||folded)legend()
  else hint.textContent='正在加载高德地图…'
  if(!folded&&dirty){dirty=false;send('cw-layer',layer)}
  changed()
 }
 window.addEventListener('message',receive)
 window.addEventListener('pagehide',()=>{
  drop('')
  window.removeEventListener('message',receive)
 },{once:true})
 start()
 return {host,candidates,routes,timeline,focus:i=>highlight(i),clear:()=>draw(blank()),
  page(show){
   host.hidden=!show
   if(folded){
    dirty=false
    toggle.onclick()
   }
   draw(blank())
  },
  home(start){
   draw(point(start)?{kind:'points',start:true,stops:[xy(start)],legs:[]}:{...blank(),start:true})
  },
  view(view){
   if(layer.kind==='route')draw({...layer,view},rows,layer.station)
  }
 }
}
