export function wheelControl(map,root,invoke){
 let ready=false,zoomUntil=0,last=-Infinity
 // An interrupted animation may omit zoomend. Unblock a later, separate gesture.
 const complete=()=>{ready=true},start=()=>{zoomUntil=performance.now()+1500},end=()=>{zoomUntil=0}
 map.on('complete',complete);map.on('zoomstart',start);map.on('zoomend',end)
 const wheel=e=>{
  if(!ready||!root.isConnected||!e.isTrusted||!e.cancelable||e.defaultPrevented||
   e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.buttons||!Number.isFinite(e.deltaY)||
   !e.deltaY||Math.abs(e.deltaX)>Math.abs(e.deltaY))return
  const hit=root.ownerDocument.elementFromPoint(e.clientX,e.clientY)
  if(!root.contains(hit)||!root.contains(e.target)||
   hit.closest('button,a,input,textarea,select,[contenteditable],#zoom,.amap-logo,.amap-copyright,.amap-controls'))return
  e.preventDefault()
  // Treat a burst of wheel/trackpad updates as one gesture, including its inertial tail.
  const now=performance.now(),burst=now-last<300
  last=now
  if(burst||now<zoomUntil||!e.defaultPrevented)return
  invoke(map,e.deltaY<0?'zoomIn':'zoomOut',e)
 }
 root.addEventListener('wheel',wheel,{capture:true,passive:false})
 return ()=>{
  root.removeEventListener('wheel',wheel,true)
  map.off('complete',complete);map.off('zoomstart',start);map.off('zoomend',end)
 }
}
