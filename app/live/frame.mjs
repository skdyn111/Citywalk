import {mountLiveMap} from './browser.mjs'
const targetOrigin=document.querySelector('meta[name=parent-origin]').content
const stop=()=>parent.postMessage('cw-map-stopped',targetOrigin)
async function receive(e){
  if(e.origin!==targetOrigin||e.source!==parent||e.data?.type!=='cw-map')return
  removeEventListener('message',receive)
  try{
    const {mapConfig:c,route}=e.data
    if(c.origin!==location.origin||c.expiresAtMs<=Date.now())throw Error()
    const bid=c.serviceHost.match(/^\/product\/map\/([0-9a-f-]{36})\//)?.[1]
    if(!bid||!c.bootstrap)throw Error()
    const response=await fetch('/product/map/'+bid+'/bind',{method:'POST',headers:{'X-Map-Ticket':c.bootstrap},
      mode:'same-origin',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(4000)})
    if(response.status!==204)throw Error()
    delete c.bootstrap
    await mountLiveMap({container:document.getElementById('map'),mapConfig:c,route,onStop:stop})
    parent.postMessage('cw-map-loaded',targetOrigin)
  }catch{stop()}
}
if(parent!==window){
  addEventListener('message',receive)
  parent.postMessage('cw-map-ready',targetOrigin)
}
