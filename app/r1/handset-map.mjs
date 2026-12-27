// H5 uses a short-lived, consented, isolated map frame. No vendor script or
// location API is exposed by this adapter. The server owns the current grant.
import {walkMap} from '../experience/walk-map.mjs'
import {mapGeometry} from '../live/frame-client.mjs'
import {button,el,glyph,modal} from './ui.mjs'

const walkUrl='/experience/index.html#batch-walk'
const home={kind:'home'}

// Keep the authorised iframe alive only where the browser supports atomic
// DOM moves. A full document navigation always requires an explicit reopen.
async function enterWithMap(slot,lease,release){
  const res=await fetch('/experience/index.html',{redirect:'error',credentials:'same-origin',
    signal:AbortSignal.timeout(6000),cache:'no-store'})
  if(!res.ok)throw Error()
  const page=new DOMParser().parseFromString(await res.text(),'text/html')
  if(!page.querySelector('meta[name=cw-handset]')||!page.getElementById('map-slot')||!lease.active())throw Error()
  const current=[...document.querySelectorAll('link[rel=stylesheet]')]
  const css=[...page.querySelectorAll('link[rel=stylesheet]')]
  const load=css.map(link=>new Promise((resolve,reject)=>{
    const resource=document.createElement('link')
    resource.rel='stylesheet'
    resource.href=new URL(link.getAttribute('href'),res.url).href
    resource.media='not all'
    const timer=setTimeout(reject,6000)
    resource.onload=()=>{clearTimeout(timer);resolve(resource)}
    resource.onerror=()=>{clearTimeout(timer);reject()}
    document.head.append(resource)
  }))
  const styles=await Promise.all(load)
  if(!lease.handover())throw Error()
  release()
  const old=document.getElementById('app')
  document.body.append(...page.body.children)
  const replacement=document.getElementById('map-slot')
  replacement.parentNode.moveBefore(slot,replacement)
  replacement.remove()
  slot.id='map-slot'
  slot.className=''
  old.remove()
  current.forEach(node=>node.remove())
  styles.forEach(node=>node.media='all')
  history.replaceState(null,'',walkUrl)
  await import('../experience/index.mjs')
}

export function createRealMap({api,container,run,onPick,onStop,onOrigin,onToggle,notice,homePoint}){
  const host=el(container,'div','real-map handset-map')
  const plot=el(host,'div','map-host')
  const status=el(host,'div','real-status')
  const hint=el(status,'span','real-hint')
  hint.setAttribute('role','status')
  const open=button(status,'打开高德地图','handset-map',consent,'real-action')
  const expand=glyph(status,'expand','展开地图','map-expand',onToggle)
  let view,pending=false,approved=false,bid,issuedRef,activeLayer,transferring=false
  let previewRef=api.app.previewOnly?api.app.ref:null
  let entrySignal,unlock,loading,pointExpiry
  const previewOnly=()=>!!previewRef&&previewRef===api.app.ref
  function releaseSetup(){
    entrySignal=null
    unlock?.()
    unlock=null
  }
  const available=()=>{
    const {capabilities:c,ref,connected,expiresAt}=api.app
    return window===top&&isSecureContext&&location.protocol==='https:'&&
      !!document.querySelector('meta[name=cw-handset]')&&connected&&c?.enabled===true&&c.mode==='live'&&
      c.map===true&&Math.min(c.until,expiresAt,ref?.expires??Infinity)>Date.now()&&
      (c.mapPreview===true||ref?.state==='GRANTED'&&view?.route?.checked)
  }
  function label(){
    const live=lease.active()
    host.dataset.state=live?'ready':pending?'loading':'stopped'
    open.textContent=live?'关闭地图':'打开高德地图'
    open.hidden=!live&&!available()
    open.disabled=pending
    expand.hidden=!live&&!view?.expanded
    hint.textContent=pending?'正在加载高德底图…':!live?(available()?'可选高德底图 · 不会自动定位':'地图暂未开放，可按列表规划'):
      view.mode==='choices'?'点编号选择地点':view.mode==='route'?
        (view.route?.checked?(view.route.transport==='transit'?'紫线乘车 · 绿线步行':'绿线为已核验路线')+(activeLayer?.spaces?' · 橙色虚线为建议探索范围':''):'待核验 · 仅显示站点'):
        activeLayer?.points?.length?'起 · 本次定位的起点':'北京街区 · 选择出发地点'
  }
  function mapChanged(live){
    if(view?.mode==='home'){
      if(live)return show(view)
      clearTimeout(pointExpiry)
      activeLayer=null
      lease.show(home,pick)
    }
    label()
  }
  const lease=walkMap({slot:plot,notify:notice,changed:mapChanged,ask:()=>{
    const allowed=approved&&available()&&!document.hidden
    approved=false
    return allowed
  },call:async(action,payload={})=>{
    if(!api.app.ref&&action==='map/revoke'&&!api.app.journey?.route){
      try{previewRef=await api.ensure(view.draftMode,entrySignal,true)}
      catch(e){
        // The server may already have created this empty preview. Read once,
        // never replay a creation, ticket or SDK request on a lost response.
        if(e.uncertain){
          const state=await api.request('status',{},AbortSignal.timeout(2500))
          if(state.previewOnly&&state.ref?.mode===view.draftMode)previewRef=state.ref
        }
        throw e
      }
      if(document.hidden)throw Error()
    }
    if(api.app.ref){
      if(action==='map/issue'){
        issuedRef=api.app.ref
        bid=issuedRef.bid
      }
      const result=await api.business(action,payload,entrySignal)
      if(action==='map/redeem')releaseSetup()
      return result
    }
    const {tripId,version,station}=api.app.journey
    return api.request(action,{tripId,version,station,op:crypto.randomUUID(),...payload})
  }})
  function toggle(event,initial=false){
    if(!event.isTrusted||pending||document.hidden||transferring||!lease.active()&&!available())return
    const update=async()=>{
      approved=!lease.active()
      pending=true
      label()
      try{await lease.toggle()}
      catch{
        if(!document.hidden&&(!bid||bid===api.app.ref?.bid))
          notice('地图未能更新。可按列表继续，重新打开需再次确认。')
      }
      finally{pending=false;approved=false;releaseSetup();label()}
    }
    if(!initial)return run(update,'正在更新地图…')
    // Only serialise the short session/lease requests, never wait for the
    // SDK's first frame while holding the page's interaction lock.
    return run(()=>new Promise(resolve=>{
      entrySignal=AbortSignal.timeout(6000)
      unlock=resolve
      loading=update()
    }),'正在连接地图服务…')
  }
  // A location reservation changes the business revision. The server can
  // carry only an initialised map across that change, never a pending ticket.
  function waitForPreview(proceed){
    if(!pending||!loading)return false
    modal('底图正在加载',(body,close)=>{
      el(body,'p','','加载完成后继续单次定位。也可以先收起底图，稍后再自行打开。')
      const resume=()=>{
        if(!body.isConnected)return
        close()
        if(!document.hidden&&previewOnly())return proceed()
      }
      const actions=el(body,'div','sheetbar')
      button(actions,'取消定位','dismiss',close)
      button(actions,'收起底图并继续','skip-map-load',()=>{lease.clear();return resume()},'primary')
      // Even a brief background trip cancels this still-unspent approval.
      const hide=()=>{if(document.hidden&&body.isConnected)close()}
      document.addEventListener('visibilitychange',hide)
      loading.then(()=>{
        document.removeEventListener('visibilitychange',hide)
        return resume()
      })
    })
    return true
  }
  function consent(event){
    if(lease.active())return toggle(event)
    if(!event.isTrusted||pending||!available())return
    modal('打开高德底图？',(body,close)=>{
      el(body,'p','','将加载高德地图，显示你选择的地点和已核验路线。'+
        (api.app.capabilities.walkMap?'可沿用至本次出行，前台会定期复核授权。':'')+
        '定位需另行同意。若有有效的单次定位，首页地图将显示转换后的起点。切到后台会收起地图，每次重开均需同意并计次。')
      const actions=el(body,'div','sheetbar')
      button(actions,'暂不开启','decline-map',close)
      button(actions,'同意打开','allow-map',e=>{if(e.isTrusted){close();toggle(e)}},'primary')
    })
  }
  function pick(index){
    if(container.hidden||container.inert||container.closest('[aria-busy=true]')||!available())return
    if(view.mode==='choices'){
      const p=view.group?.options[index]
      if(p?.admitted)onPick(p.id)
      else notice('请从列表选择可用地点。')
    }else if(view.mode==='route'&&index>0&&index<=view.route?.stops?.length)onStop(index-1)
    else onOrigin()
  }
  function show(next){
    view=next
    clearTimeout(pointExpiry)
    host.hidden=false
    delete container.dataset.parked
    if((lease.active()||pending&&bid)&&(!available()||bid!==api.app.ref?.bid||
       pending&&issuedRef!==api.app.ref))lease.clear()
    const start=view.mode==='home'&&lease.active()?homePoint?.():null
    if(start)pointExpiry=setTimeout(()=>show(view),Math.max(1,start.expiresAtMs-Date.now()))
    const route=view.mode==='choices'?{kind:'candidates',points:view.group?.options}:
      view.mode==='route'?view.route:start?{kind:'home',start:{lng:start.lng,lat:start.lat}}:home
    const layer=mapGeometry(route,true)
    if(!layer||!activeLayer||JSON.stringify(layer)!==JSON.stringify(activeLayer)){
      // Sending an empty layer also removes a previous checked route.
      lease.attach(null,()=>api.app,layer?route:home,run,pick)
    }
    activeLayer=layer
    const i=view.mode==='choices'?view.group?.options?.findIndex(p=>p.id===view.selected):
      view.mode==='route'&&view.focus>=0?view.focus+1:-1
    if(i>=0)lease.focus(i)
    expand.setAttribute('aria-expanded',String(!!view.expanded))
    expand.setAttribute('aria-label',view.expanded?'收起地图':'展开地图')
    label()
  }
  function clear(){
    clearTimeout(pointExpiry)
    if(lease.active()&&api.app.capabilities?.walkMap&&api.app.journey?.route&&api.app.journey.state==='CONFIRMED'){
      // Retain dimensions until the user chooses to continue. Never reparent
      // using appendChild, which would re-request the SDK with an old ticket.
      container.dataset.parked='true'
      return
    }
    lease.clear()
    host.hidden=true
    activeLayer=null
  }
  function enterWalk(){
    if(transferring)return true
    if(!lease.active()||!api.app.journey?.route||!api.app.capabilities.walkMap||!Element.prototype.moveBefore)return false
    transferring=true
    enterWithMap(plot,lease,()=>{
      activeLayer=view=bid=undefined
      api.release()
    }).catch(()=>{lease.clear();location.replace(walkUrl)})
    return true
  }
  return {show,clear,stop:lease.clear,enterWalk,previewOnly,waitForPreview,
    openInitial:event=>toggle(event,true)}
}
