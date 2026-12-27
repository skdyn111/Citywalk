// Only geometry and marker indexes cross the origin boundary. Never send raw
// place records, business IDs, form text, names or unverified walking lines.
import {drawable,mapSpaces} from '../../guide/geometry.mjs'
const inside=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)&&x>=115&&x<=118&&y>=39&&y<=42
const point=p=>inside(p?.lng,p?.lat)
const xy=({lng,lat})=>({lng,lat})
const validView=(layer,station,view)=>Number.isInteger(station)&&station>=0&&
  station<=(layer?.legs?.length??0)&&(view==='overview'||station>0&&['follow','arrived'].includes(view))
export function mapGeometry(r,preview=false){
  if(preview&&r?.kind==='home')return {kind:'home',points:point(r.start)?[xy(r.start)]:[]}
  if(preview&&r?.kind==='candidates'){
    if(!Array.isArray(r.points)||!r.points.length||r.points.length>150||!r.points.every(point))return null
    return {kind:'candidates',points:r.points.map(xy)}
  }
  if(r?.simulated!==false)return null
  if(preview&&r.checked===false&&Array.isArray(r.stops)){
    const points=[r.origin,...r.stops,...(r.end?[r.end]:[])]
    if(points.length<2||points.length>10||!points.every(point))return null
    return {kind:'pending',points:points.map(xy)}
  }
  if(r.checked!==true||r.feasible!==true||r.validation!=='amap_checked'||
    !Array.isArray(r.legs)||!r.legs.length||r.legs.length>9||!Array.isArray(r.timeline)||
    r.timeline.length!==r.legs.length+1||!r.timeline.every(point)||
    !r.legs.every((l,i)=>drawable(l?.path)&&
      (l.parts===undefined||Array.isArray(l.parts)&&l.parts.length>0&&l.parts.length<=64&&
        l.parts.every(p=>['walk','transit'].includes(p?.mode)&&drawable(p.path)))&&
      ((!preview&&l.from===undefined&&l.to===undefined)||
        l.from===r.timeline[i].id&&l.to===r.timeline[i+1].id)))return null
  const copy=path=>path.map(([x,y])=>[x,y])
  return {checked:true,simulated:false,legs:r.legs.map(({path,parts})=>({path:copy(path),
      ...(parts?{parts:parts.map(part=>({mode:part.mode,path:copy(part.path)}))}:{})})),
    timeline:r.timeline.map(xy),...mapSpaces(r)}
}

// The product page never executes the third-party SDK or shares a session cookie with it.
export async function mountLiveMap({container,mapConfig:c,deadline=c?.expiresAtMs,route,onStop,onPick,station=0,view='overview',signal}){
  const fail=()=>Error('底图暂不可用，请继续使用逐站行程。')
  let geometry=mapGeometry(route,c?.preview===true),seq=0
  if(!c?.available||!c.bootstrap||!Number.isSafeInteger(c.expiresAtMs)||!Number.isSafeInteger(deadline)||
    deadline<=Date.now()||deadline>Date.now()+120000||c.origin===location.origin||
    !/^https:\/\/[a-z0-9.-]+$/.test(c.origin)||!geometry||!validView(geometry,station,view)||document.hidden)throw fail()
  const frame=document.createElement('iframe')
  frame.title='高德步行地图'
  frame.setAttribute('sandbox','allow-scripts allow-same-origin')
  frame.setAttribute('allow',"geolocation 'none'; camera 'none'; microphone 'none'")
  frame.setAttribute('width','100%');frame.setAttribute('height','100%')
  if(c.preview)frame.dataset.preparing='true'
  frame.referrerPolicy='no-referrer'
  frame.src=c.origin+'/embed/'
  return new Promise((resolve,reject)=>{
    let sent=false,done=false,closed=false
    // Initial handset SDK callback (23 s), renderer (15 s), attribution and
    // status checks share the existing lease. Never reload a failed script.
    const start=setTimeout(destroy,c.preview?55000:18000)
    let expiry=setTimeout(destroy,Math.max(0,deadline-Date.now()))
    function destroy(){
      if(closed)return
      closed=true;clearTimeout(start);clearTimeout(expiry)
      signal?.removeEventListener('abort',destroy)
      window.removeEventListener('message',receive);window.removeEventListener('pagehide',destroy)
      document.removeEventListener?.('visibilitychange',hide)
      frame.remove()
      if(!done)reject(fail())
      onStop?.()
    }
    const hide=()=>{if(document.hidden)destroy()}
    function renew(until){
      if(!done||closed||document.hidden||!Number.isSafeInteger(until)||until<=Date.now()||until>Date.now()+120000)return destroy()
      clearTimeout(expiry)
      expiry=setTimeout(destroy,until-Date.now())
    }
    function send(data){
      if(closed||!done||document.hidden||!frame.contentWindow)return false
      frame.contentWindow.postMessage(c.preview?{...data,seq}:data,c.origin)
      return true
    }
    function show(next,pick=onPick,station=0,view='overview'){
      if(!c.preview)return false
      const layer=mapGeometry(next,true)
      if(!validView(layer,station,view))return false
      geometry=layer||{kind:'home',points:[]}
      onPick=pick
      seq++
      return send({type:'cw-layer',route:geometry,station,view})&&!!layer
    }
    function marker(index){
      return Number.isInteger(index)&&index>=0&&index<(geometry.timeline||geometry.points).length
    }
    function focus(index){
      return marker(index)&&send({type:'cw-focus',index})
    }
    function display({station,point,view}){
      if(!geometry.checked||!validView(geometry,station,view))return
      const valid=station>0&&view!=='arrived'&&inside(point?.lng,point?.lat)&&
        Number.isFinite(point?.accuracyM)&&point.accuracyM>0&&point.accuracyM<=50&&
        Number.isSafeInteger(point.capturedAtMs)&&Date.now()>=point.capturedAtMs&&Date.now()-point.capturedAtMs<45000
      const course=valid&&Number.isFinite(point.heading)&&point.heading>=0&&point.heading<360
      const temporary=valid&&view==='follow'&&drawable(point.reroutePath)
      send({type:'cw-guide',station,view,
        point:valid?{lng:point.lng,lat:point.lat,accuracyM:point.accuracyM,...(course?{heading:point.heading}:{})}:null,
        ...(temporary?{reroutePath:point.reroutePath.map(([x,y])=>[x,y])}:{})})
    }
    function receive(e){
      if(closed||e.origin!==c.origin||e.source!==frame.contentWindow)return
      if(e.data==='cw-map-ready'&&!sent){
        sent=true
        const mapConfig=c.remainingMs===undefined?c:{...c,clientExpiresAtMs:deadline}
        e.source.postMessage({type:'cw-map',mapConfig,route:geometry,station,view},c.origin)
      }else if(e.data==='cw-map-loaded'&&sent&&!done){
        if(c.preview)delete frame.dataset.preparing
        done=true;clearTimeout(start);resolve({destroy,display,renew,show,focus})
      }else if(done&&e.data?.type==='cw-pick'&&e.data.seq===seq&&marker(e.data.index)){
        onPick?.(e.data.index)
      }else if(e.data==='cw-map-stopped')destroy()
    }
    window.addEventListener('message',receive)
    window.addEventListener('pagehide',destroy,{once:true})
    document.addEventListener?.('visibilitychange',hide)
    if(signal?.aborted)return destroy()
    signal?.addEventListener('abort',destroy,{once:true})
    container.replaceChildren(frame)
  })
}
