// Only this module may be exposed from live/. A restrictive CSP may block the SDK.
// No inline script, fallback CDN, tracking, position acquisition or automatic retries.
const loaded=new WeakSet()
const validPath=/^\/product\/map\/[a-f\d-]{36}\/[a-f\d-]{36}\/_AMapService$/
const callback='citywalkSdkReady'
function check(ok) { if(!ok)throw Error('地图暂不可用，请使用文字行程。') }

async function sdk(config,win,doc,signal) {
  check(!loaded.has(win) && !(callback in win) && !win.AMap && !win._AMapSecurityConfig)
  loaded.add(win)
  win._AMapSecurityConfig={serviceHost:config.origin+config.serviceHost}
  return new Promise((resolve,reject)=>{
    const script=doc.createElement('script')
    let seen=false,done=false,poll
    const timer=setTimeout(fail,Math.min(15000,config.expiresAtMs-Date.now()))
    function clean() {
      done=true
      clearInterval(poll)
      clearTimeout(timer)
      delete win[callback]
      script.onload=script.onerror=null
      signal.removeEventListener('abort',fail)
    }
    function fail() {
      if(done)return
      clean()
      script.remove()
      reject(Error('地图加载失败，请使用文字行程。'))
    }
    function ready() {
      if(done || !seen || typeof win.AMap?.Map!=='function')return
      clean()
      resolve(win.AMap)
    }
    win[callback]=message=>{
      if(done)return
      if(typeof message==='string' && message!=='OK' || String(message?.status)==='0' ||
         message?.info && message.info!=='OK')return fail()
      seen=true
      ready()
      if(!done && !poll)poll=setInterval(ready,50)
    }
    signal.addEventListener('abort',fail,{once:true})
    script.async=true
    script.charset='utf-8'
    script.referrerPolicy='origin'
    script.src='https://webapi.amap.com/maps?v=2.0&key='+encodeURIComponent(config.jsKey)+'&callback='+callback
    script.onerror=fail
    script.onload=ready
    try { doc.head.append(script) } catch { fail() }
  })
}

const inside=([lng,lat])=>Number.isFinite(lng) && lng>=115 && lng<=118 &&
  Number.isFinite(lat) && lat>=39 && lat<=42

export async function mountLiveMap({container,mapConfig:c,route,onStop,signal,
  browser=globalThis.window,doc=globalThis.document}={}) {
  const left=c?.expiresAtMs-Date.now()
  check(container && c?.available===true && browser?.location?.origin===c.origin &&
    /^https:\/\//.test(c.origin) && validPath.test(c.serviceHost) &&
    typeof c.jsKey==='string' && /^[A-Za-z0-9_-]{8,256}$/.test(c.jsKey) &&
    Number.isSafeInteger(c.expiresAtMs) && left>0 && left<=120000 && !signal?.aborted)
  let map,objects=[],closed=false
  const abort=new AbortController()
  const timer=setTimeout(destroy,left)
  function destroy() {
    if(closed)return
    closed=true
    clearTimeout(timer)
    abort.abort()
    browser.removeEventListener('pagehide',destroy)
    signal?.removeEventListener('abort',destroy)
    try { map?.destroy() } finally {
      if(browser._AMapSecurityConfig?.serviceHost===c.origin+c.serviceHost)delete browser._AMapSecurityConfig
      objects=[]
      map=null
      onStop?.()
    }
  }
  browser.addEventListener('pagehide',destroy,{once:true})
  signal?.addEventListener('abort',destroy,{once:true})
  try {
    const AMap=await sdk(c,browser,doc,abort.signal)
    check(!closed && Date.now()<c.expiresAtMs)
    map=new AMap.Map(container,{viewMode:'2D',zoom:14,center:[116.397,39.908],resizeEnable:true})
    function render(next) {
      check(!closed && Date.now()<c.expiresAtMs)
      if(objects.length)map.remove(objects)
      objects=[]
      if(!next)return
      check(next.checked===true && next.simulated===false && Array.isArray(next.legs) &&
        next.legs.length>=1 && next.legs.length<=9 && Array.isArray(next.timeline) &&
        next.timeline.length===next.legs.length+1)
      for(const leg of next.legs) {
        check(Array.isArray(leg.path) && leg.path.length>=2 && leg.path.length<=10000 &&
          leg.path.every(p=>Array.isArray(p)&&p.length===2&&inside(p)))
        objects.push(new AMap.Polyline({path:leg.path,strokeColor:'#23614a',strokeWeight:6,
          strokeOpacity:0.95,lineJoin:'round',lineCap:'round',showDir:true}))
      }
      for(const [i,p] of next.timeline.entries()) {
        const position=[p.lng,p.lat]
        check(inside(position))
        objects.push(new AMap.Marker({position,title:i?'第 '+i+' 站':'起点'}))
      }
      map.add(objects)
      map.setFitView(objects,true,[48,48,48,48],16)
    }
    render(route)
    return Object.freeze({destroy,render})
  } catch {
    destroy()
    check(false)
  }
}
