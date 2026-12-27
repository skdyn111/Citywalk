// Server only. Never read the environment. Each send must be authorized by its caller.
import {isLocal} from '../ops/scope.mjs'
import {continuous} from '../../public/policy.mjs'
import {directionEndpoint} from '../planning/protocol.mjs'
const targets = new Map([
  ['text','https://restapi.amap.com/v5/place/text'],
  ['around','https://restapi.amap.com/v5/place/around'],
  ['walk','https://restapi.amap.com/v5/direction/walking'],
  ['coord_convert','https://restapi.amap.com/v3/assistant/coordinate/convert'],
  ['llm','https://api.deepseek.com/chat/completions'],
  ['init','https://restapi.amap.com/v3/log/init'],
  ['styles','https://webapi.amap.com/v4/map/styles'],
  ['litetile','https://restapi.amap.com/v4/map/litetile'],
])
const failures = {
  LIVE_STOP:[403,'认证、限流或安全校验未通过，已停止外部服务。'],
  LIVE_DISABLED:[403,'外部服务未授权或已停止。'],
  LIVE_INPUT:[400,'外部请求条件无效。'],
  LIVE_UNKNOWN:[504,'外部请求结果未知，未自动重发。'],
  LIVE_REJECTED:[502,'外部响应未通过校验。'],
  LIVE_LIMIT:[429,'本次外部请求额度已用尽。'],
}
class LiveError extends Error {
  constructor(code) {
    const [status,message] = failures[code]
    super(message)
    this.code=code
    this.status=status
    this.unknown=code==='LIVE_UNKNOWN'
  }
}
export function ensure(ok,code='LIVE_REJECTED') { if(!ok) throw new LiveError(code) }
export function input(ok) { ensure(ok,'LIVE_INPUT') }
const key = v=>typeof v==='string' && /^[A-Za-z0-9_-]{8,256}$/.test(v)
const origin = value=>typeof value==='string' && value.length<262 &&
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) &&
  !value.endsWith('.localhost')
// A handset uses the vendor's JS SDK with a server-side security code proxy.
// Its map_direct reservation grants a boot, never a count of browser tile GETs.
export function mobileMap(options) {
  const p=options.policy
  return p?.audience==='h5' && p.mapDelivery==='amap-js-v2' && options.isolatedMap===true &&
    origin(options.mapOrigin) && typeof options.mapTransport==='function'
}
export function permitted(options,kind) {
  const {policy:p,credentials:c,now=Date.now,signal} = options
  const time = now()
  if (!(origin(p?.origin)||isLocal(p)) || p.enabled!==true || p.licenseVerified!==true ||
      p.hardStopVerified!==true || signal?.aborted || !Number.isSafeInteger(time) || time<0 ||
      !Number.isSafeInteger(p.expiresAt) || time>=p.expiresAt || !continuous(p)&&p.expiresAt>time+(isLocal(p)?10800000:3600000) ||
      !Array.isArray(p.allowed) || !p.allowed.includes(kind) || !c) return false
  const configured=[c.amapWebKey,c.deepseekKey,c.amapSecurityCode,c.amapJsKey].filter(v=>v!=null)
  if (new Set(configured).size!==configured.length || !configured.every(key)) return false
  if (kind==='map') return (p.directGuardVerified===true || mobileMap(options)) && key(c.amapSecurityCode) && key(c.amapJsKey)
  if (kind==='llm') return key(c.deepseekKey)
  return ['text','around','walk','coord_convert'].includes(kind) && key(c.amapWebKey)
}

export function decode(bytes) {
  try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes) }
  catch { ensure(false) }
}

export function noSecrets(text,c) {
  for (const secret of [c.amapWebKey,c.amapSecurityCode,c.deepseekKey]) {
    if(secret) ensure(!text.includes(secret))
  }
}
export function parse(text,c) {
  let json
  try { json=JSON.parse(text) } catch { ensure(false) }
  ensure(json && Object.getPrototypeOf(json)===Object.prototype)
  noSecrets(JSON.stringify(json),c)
  return json
}

async function consume(response,max,signal) {
  const length=response.headers.get('content-length')
  ensure(!response.redirected && response.status===200 && response.body &&
    (length===null || /^\d+$/.test(length) && Number(length)<=max))
  const chunks=[]
  let size=0
  for await(const piece of response.body) {
    ensure(!signal.aborted,'LIVE_UNKNOWN')
    size+=piece.byteLength
    ensure(size<=max)
    chunks.push(piece)
  }
  ensure(size>0)
  return Buffer.concat(chunks)
}

// Private endpoints, one transport invocation. Timeout includes receiving the entire body.
// Discard all vendor error strings, URLs, headers, credentials and network exception text.
export async function exchange(options,target,params,signal,deadline=Infinity,routeMode='walk') {
  const {now=Date.now,credentials:c,policy:p} = options
  const map=target==='init'||target==='styles'||target==='litetile', model=target==='llm', kind=map?'map':target
  const transport=isLocal(p)?options.wire:(map?options.mapTransport:undefined)??options.transport??globalThis.fetch
  ensure(targets.has(target) && permitted(options,kind) && typeof transport==='function' && !signal?.aborted,'LIVE_DISABLED')
  const direction=target==='walk'
  if(direction)ensure(directionEndpoint(routeMode)&&(routeMode==='walk'||p.routeModes?.includes(routeMode)),'LIVE_DISABLED')
  const url = new URL(direction?directionEndpoint(routeMode):targets.get(target))
  const headers = {Accept:'application/json'}
  let body
  if(model) {
    body=JSON.stringify(params)
    headers['Content-Type']='application/json'
    headers.Authorization='Bearer '+c.deepseekKey
  } else {
    url.search=new URLSearchParams(params)
    url.searchParams.set('key',map?c.amapJsKey:c.amapWebKey)
    if(map) {
      url.searchParams.set('jscode',c.amapSecurityCode)
      headers.Accept='application/json, application/javascript, application/octet-stream'
      if(mobileMap(options)){
        ensure(p.origin===options.mapOrigin,'LIVE_DISABLED')
        headers.Referer=p.origin+'/'
      }
    } else url.searchParams.set('output','json')
  }
  // Allow the same 12 s cold connection plus the public sender's pacing
  // queue for three guests. Earlier workflow and lease deadlines still win.
  // There is only one attempt, even when the outcome is unknown.
  const localRest=isLocal(p)&&['text','around','walk'].includes(target)
  const timeout=Math.min(model||continuous(p)?15000:localRest?12000:7000,Math.min(deadline,p.expiresAt)-now())
  ensure(timeout>0,'LIVE_DISABLED')
  const controller=new AbortController()
  const combined=AbortSignal.any([controller.signal,options.signal,signal].filter(Boolean))
  const timer=setTimeout(()=>controller.abort(new DOMException('请求已超时','TimeoutError')),timeout)
  let rejectAbort
  const cancelled=new Promise((_,reject)=>{
    rejectAbort=()=>reject(new LiveError('LIVE_UNKNOWN'))
    combined.addEventListener('abort',rejectAbort,{once:true})
  })
  const task=async()=>{
    const response=await transport(url,{method:model?'POST':'GET',headers,body,
      credentials:'omit',cache:'no-store',redirect:'error',signal:combined},direction?routeMode:undefined)
    try {
      if([401,402,403,429].includes(response.status)){
        ensure(false,'LIVE_STOP')
      }
      const bytes=await consume(response,model||target==='init'?65536:1048576,combined)
      const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      ensure(!combined.aborted && now()<deadline && permitted(options,kind),'LIVE_UNKNOWN')
      noSecrets(bytes,c)
      if(map)return {bytes,type}
      ensure(type==='application/json')
      return parse(decode(bytes),c)
    } finally {
      if(response.body && !response.body.locked) void response.body.cancel().catch(()=>{})
    }
  }
  try { return await Promise.race([cancelled,task()]) }
  catch(e) {
    if(e instanceof LiveError){
      if(e.code==='LIVE_STOP')options.halt?.('TRANSPORT_REFUSED',kind)
      throw e
    }
    const code=String(e.cause?.code??e.code??'')
    if(/CERT|SELF_SIGNED|ISSUER|UNABLE_TO_VERIFY|ERR_TLS|ERR_SSL|CRL_/.test(code)){
      options.halt?.('TLS',kind)
      throw new LiveError('LIVE_STOP')
    }
    throw new LiveError('LIVE_UNKNOWN')
  }
  finally {
    clearTimeout(timer)
    combined.removeEventListener('abort',rejectAbort)
    controller.abort()
  }
}
