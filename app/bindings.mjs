import {isLocal} from './ops/scope.mjs'
import {continuous,walkMs} from '../public/policy.mjs'
import {isolated} from './live/frame-server.mjs'
import {mobileMap,permitted} from './live/transport.mjs'
import {createLiveProvider} from './live/provider.mjs'
import {createLiveMapGate} from './live/map.mjs'
import {createAmapConverter} from './geo/amap-convert.mjs'

// This factory is server-only. No HTTP fields or environment variables activate it.
// A deployment must supply a separate grant, policy, credentials and a durable cost guard.
export function bindings(spec,clock){
  if(!spec)return {capability:()=>({mode:'demo',navigation:false,map:false,location:false,model:true,modelState:'available'}),real:false}
  const {policy}=spec
  const stop=new AbortController()
  const ongoing=continuous(policy)
  function halt(reason,kind){
    if(ongoing&&typeof spec.suspend==='function'){
      const channel=kind??(reason==='MAP_REJECTED'?'map':reason==='MODEL_USAGE'?'llm':'text')
      return spec.suspend(channel,reason)
    }
    if(stop.signal.aborted)return
    stop.abort()
    try{spec.halt?.(reason)}catch{}
  }
  const signal=spec.signal?AbortSignal.any([stop.signal,spec.signal]):stop.signal
  function active(){
    if(signal.aborted)return false
    try{return policy?.enabled===true&&policy.licenseVerified===true&&policy.hardStopVerified===true&&
      Number.isSafeInteger(policy.expiresAt)&&policy.expiresAt>clock()&&(ongoing||policy.expiresAt<=clock()+(isLocal(policy)?10800000:3600000))&&
      Array.isArray(policy.allowed)&&typeof spec.permit==='function'&&spec.permit('session')===true}catch{return false}
  }
  if(!active())throw Error('真实服务缺少独立授权或费用控制。')
  const has=k=>active()&&policy.allowed.includes(k)&&(k==='navigation'||permitted({...spec,now:clock},k))
  const capability=()=>{
    const modelState=!has('llm')?'disabled':spec.modelHeld?.()?'held':spec.modelState?.()??'available'
    return {mode:'live',enabled:active(),until:policy.expiresAt,...(ongoing?{continuous:true,walkMs}:{}),location:has('coord_convert')&&(!isLocal(policy)||policy.audience==='personal'),
    guide:policy.guide===true&&policy.audience==='h5'&&has('coord_convert'),guideIntervalMs:16000,
    walkMap:policy.walkMap===true&&policy.audience==='h5'&&has('map')&&isolated(spec),
    navigation:has('navigation')&&has('walk'),map:has('map')&&isolated(spec),
    mapPreview:policy.mapPreview===true&&mobileMap(spec)&&has('map')&&isolated(spec),
    model:modelState==='available',modelState}
  }
  return {capability,real:true,h5:policy.audience==='h5',observePlace:policy.audience==='auto'?row=>spec.observePlace?.(row):undefined,observeIntent:policy.audience==='auto'?raw=>spec.observeIntent?.(raw):undefined,finish:spec.finish,available:spec.available,
    providers(reservation,mode){
      const authorize=(kind,transport='walk')=>has(kind)&&reservation(kind,transport)
      const provider=createLiveProvider({...spec,mode,signal,halt,now:clock,authorize})
      const convert=createAmapConverter({authorize,send:req=>provider.send(req),now:clock})
      return {provider,convert}
    },
    map(reserve,settle){if(!capability().map)throw Object.assign(Error('地图未授权。'),{code:'MAP_DISABLED',status:403})
      return createLiveMapGate({...spec,signal,halt,policy:{...policy,origin:spec.mapOrigin},now:clock,reserve,settle})},
    permit(kind,dispatch,ctx){
      const group=kind.startsWith('map_')?'map':kind==='location'?'coord_convert':kind
      return has(group)&&spec.permit(kind,dispatch,{uid:ctx.uid,sid:ctx.sid,transport:ctx.transport??'walk'})===true
    }}
}
