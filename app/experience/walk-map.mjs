// A handover can only exist in this JS realm, for the same live DOM node.
// No session identifier, map ticket or approval goes into history or storage.
const transfers=new WeakMap()
// Compare server deadlines to each other, never to the phone clock. Counting
// from request start also consumes transit time and any wait for the iframe.
function localDeadline({expiresAtMs,remainingMs},started){
  if(!Number.isSafeInteger(expiresAtMs))throw Error()
  if(remainingMs===undefined)return expiresAtMs
  if(!Number.isSafeInteger(remainingMs)||remainingMs<=0||remainingMs>120000)throw Error()
  return started+remainingMs
}
// The iframe stays attached above the redrawable panel. Unknown requests never
// auto-retry. A lease can renew during authorized planning and a server-verified active walk.
export function walkMap({slot,ask,call,changed,notify}){
  const adopt=transfers.get(slot)
  if(adopt){
    transfers.delete(slot)
    return adopt({ask,call,changed,notify})
  }
  let instance, generation=0, limit=0, serverLimit=0, timer, button, point, station=0, view='overview', getState, currentRoute, pick, selected, inherited
  let mounting
  const refresh=()=>{if(button)button.textContent=instance?'关闭高德底图':'打开高德底图'}
  function draw(){instance?.display({station,point,view})}
  function clear(){
    clearTimeout(timer)
    generation++
    mounting?.abort()
    mounting=null
    const old=instance
    instance=null;point=null;limit=serverLimit=0;inherited=null
    old?.destroy()
    slot.replaceChildren()
    refresh()
    changed(false)
  }
  function schedule(){
    clearTimeout(timer)
    const state=getState?.(), now=Date.now()
    const deadline=state?.journey?.route?state.journey.expiresAt:state?.capabilities?.mapPreview&&state.ref?.expires
    if(!instance||!deadline||!state.capabilities.walkMap||document.hidden||
       Math.min(deadline,state.capabilities.until)<=serverLimit)return
    const current=generation
    timer=setTimeout(async()=>{
      if(current!==generation||document.hidden||Date.now()>=limit||!instance)return
      try{
        // One local, non-vendor permission decision before expiry. No SDK reload.
        const started=Date.now()
        const next=await call('map/renew')
        if(current!==generation||!instance)return
        const end=localDeadline(next,started)
        if(document.hidden||Date.now()>=limit||next.expiresAtMs<=serverLimit||end<=limit||end>Date.now()+120000)throw Error()
        instance.renew(end)
        limit=end
        serverLimit=next.expiresAtMs
        schedule()
      }catch{
        if(current===generation){clear();notify('底图未能续期，已保留路线示意和逐站安排。')}
      }
    },Math.max(0,limit-now-25000))
  }
  async function toggle(route,canContinue){
    if(instance){
      clear()
      return call('map/revoke')
    }
    const reason=canContinue?'可沿用至行程执行。前台会定期复核短期授权，切到后台即收起。开启位置引导时，地图可显示已转换的当前位置。':'限本次详情查看。'
    if(!await ask('打开高德底图？','将加载高德资源，显示候选点或已核验路线。'+reason+' 每次重新打开都需重新授权并计次。','同意打开'))return
    const attempt=++generation
    const hide=()=>{if(document.hidden&&generation===attempt)clear()}
    const current=()=>generation===attempt&&!document.hidden
    document.addEventListener('visibilitychange',hide)
    try{
      if(!current())return
      // Explicit reopen also retires an earlier tab or a lease left by a lost response.
      await call('map/revoke')
      if(!current())return
      const {ticket}=await call('map/issue',{consent:true,continuous:canContinue})
      if(!current())return
      const started=Date.now()
      const {mapConfig}=await call('map/redeem',{ticket})
      const {mountLiveMap}=await import('/live/frame-client.mjs')
      if(attempt!==generation||document.hidden||!mapConfig)throw Error()
      const deadline=localDeadline(mapConfig,started)
      // The map needs a visible, nonzero viewport to emit its first frame.
      slot.classList.remove('folded')
      mounting=new AbortController()
      const mounted=await mountLiveMap({signal:mounting.signal,container:slot,mapConfig,deadline,route,station,view,onPick:pick,onStop:()=>{
        if(attempt!==generation)return
        clear()
        notify('底图已收起，仍可按逐站安排继续。')
      }})
      if(attempt!==generation||document.hidden){mounted.destroy();throw Error()}
      mounting=null
      instance=mounted
      if(Number.isInteger(selected))instance.focus?.(selected)
      limit=deadline
      serverLimit=mapConfig.expiresAtMs
      refresh();changed(true);if(station||route?.checked)draw();schedule()
      slot.scrollIntoView({block:'nearest'})
    }catch{
      if(attempt===generation)clear()
      throw Error('底图未能打开。可继续查看示意图，重新打开需再次确认。')
    }finally{document.removeEventListener('visibilitychange',hide)}
  }
  const client={
    clear,
    handover(){
      const state=getState?.()
      if(!instance||document.hidden||Date.now()>=limit||!state?.capabilities.walkMap||
        !state.journey?.tripId||!state.nonce)return false
      inherited={tripId:state.journey.tripId,nonce:state.nonce}
      clearTimeout(timer)
      transfers.set(slot,hooks=>{
        ;({ask,call,changed,notify}=hooks)
        getState=button=currentRoute=pick=selected=point=undefined
        return client
      })
      return true
    },
    resumes(state){
      const prior=inherited
      inherited=null
      return !!instance&&!!prior&&state.connected&&state.capabilities?.walkMap===true&&prior.nonce===state.nonce&&
        prior.tripId===state.journey?.tripId&&state.journey.expiresAt>Date.now()+(serverLimit-limit)&&!!state.journey.route
    },
    toggle(){return toggle(currentRoute,getState().capabilities.walkMap===true)},
    active:()=>!!instance,
    open(){if(!instance)return toggle(currentRoute,getState().capabilities.walkMap===true)},
    focus(index){selected=index;instance?.focus?.(index)},
    show(route,onPick){
      selected=undefined
      currentRoute=route
      pick=route?.kind==='candidates'?i=>{selected=i;onPick?.(i)}:onPick
      if(instance)instance.show?.(route,pick,station,view)
    },
    attach(el,state,route,run,onPick,initialView='overview'){
      button=el;getState=state
      const journey=state().journey
      station=journey?.route===route?journey.station:0
      point=null
      view=initialView
      this.show(route,onPick)
      if(el)el.onclick=()=>run(()=>toggle(currentRoute,state().capabilities.walkMap===true))
      refresh();if(station||route?.checked)draw();schedule()
    },
    view(next){view=next;draw()},
    fix(next){point=instance?next:null;draw()}
  }
  return client
}
