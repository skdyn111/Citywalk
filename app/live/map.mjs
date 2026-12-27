// One server gate per bid and revision. The fixed serviceHost prefix never grants general HTTP access.
import {randomUUID} from 'node:crypto'
import {decode,ensure,exchange,mobileMap,noSecrets,parse,permitted} from './transport.mjs'

const validId=v=>typeof v==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v)
const allow=ok=>ensure(ok,'LIVE_DISABLED')
const queryKeys=new Set(('key callback platform logversion sdkversion appname csid output sig s '+
  'styleid styleId version v scale lang eventId product t resolution mob vt dpr').split(' '))
const tileKeys=new Set([...queryKeys,'x','y','z','traffic','zoom','size'])
const calls=new Map([['/v3/log/init','init'],['/v4/map/styles','styles']])

function binding(scope) {
  const parts=[scope?.userId,scope?.sessionId,scope?.bid,scope?.revision]
  allow(parts.every(validId))
  return parts.join('/')
}

function inspect({url,method,headers:h},lease,origin,jsKey,mobile) {
  allow(method==='GET' && h?.host===new URL(origin).host && h['sec-fetch-site']==='same-origin' &&
    !h['transfer-encoding'] && !h['content-length'] && (!h.origin || h.origin===origin) &&
    (!h.referer || h.referer.startsWith(origin+'/')) &&
    typeof url==='string' && url.length<=4096 && !/[\\#\s]/.test(url))
  const [raw,query,...remainder]=url.split('?')
  allow(!remainder.length && raw.startsWith(lease.prefix))
  if(mobile)allow(h.referer?.startsWith(origin+'/embed/') && validId(h.referer.slice((origin+'/embed/').length)))
  const path=raw.slice(lease.prefix.length)
  const target=mobile&&path==='/v4/map/litetile'?'litetile':calls.get(path)
  allow(target && (target==='init'?lease.init==='new':lease.init==='ok'))
  const params=new URLSearchParams(query)
  // The mobile SDK can encode its own frame URL twice before query encoding.
  // Match only the bound frame, never forward the per-tab path or decode arbitrary input.
  if(mobile&&target==='init'&&params.has('appname')){
    const names=params.getAll('appname')
    allow(names.length===1)
    const name=names[0],encoded=encodeURIComponent(h.referer)
    if(name===h.referer||name===encoded||name===encodeURIComponent(encoded))params.set('appname',origin+'/')
    else allow(!/(?:^\s*[a-z][a-z0-9+.-]*:|\/\/|\/embed\/)/i.test(name))
  }
  const keys=target==='litetile'?tileKeys:queryKeys
  for(const [k,v] of params)allow(keys.has(k) && params.getAll(k).length===1 &&
    v.length<=512 && !/[\u0000-\u001f<>\\#%&]/.test(v))
  const cb=params.get('callback')
  allow(!params.has('key') || params.get('key')===jsKey)
  allow(cb===null || (target==='init' && cb.length<=100 &&
    /^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(cb) &&
    !/(?:__proto__|prototype|constructor|eval|Function)/i.test(cb)))
  return {target,params,cb}
}

function verified({bytes,type},target,callback,c,mobile) {
  if(target==='styles' && type==='application/octet-stream')return {bytes,type}
  if(target==='litetile' && ['application/octet-stream','image/png'].includes(type))return {bytes,type}
  // Live JS 2.0 serves its successful init JSONP as octet-stream. Require
  // the original callback, then parse and rebuild. Never forward these bytes.
  const sdkInit=mobile && target==='init' && !!callback && type==='application/octet-stream'
  ensure(sdkInit || type==='application/json' || (target==='init' && callback &&
    ['text/javascript','application/javascript','application/x-javascript'].includes(type)))
  let text=decode(bytes).trim()
  if(callback) {
    text=text.replace(/;$/,'')
    const wrapped=text.startsWith(callback+'(') && text.endsWith(')')
    ensure(!sdkInit || wrapped)
    if(wrapped)text=text.slice(callback.length+1,-1)
  }
  const data=parse(text,c)
  if(target==='init')ensure(['1',1].includes(data.status) && ['10000',10000].includes(data.infocode) && data.info==='OK')
  else ensure(String(data.status)!=='0' && (data.infocode==null || String(data.infocode)==='10000'))
  const safe=JSON.stringify(data).replaceAll('<','\\u003c')
  const result=callback?callback+'('+safe+');':safe
  noSecrets(result,c)
  return {bytes:Buffer.from(result),type:callback?'application/javascript':'application/json'}
}

export function createLiveMapGate(options={}) {
  const {now=Date.now,reserve,settle,credentials:c,policy}=options
  const mobile=mobileMap(options)
  const controller=new AbortController(),spent=new Set()
  let lease
  function stop() { controller.abort();lease=null }
  function enabled() {
    allow(permitted(options,'map') && typeof reserve==='function' && typeof settle==='function' &&
      !controller.signal.aborted)
  }
  function check(scope) {
    enabled()
    allow(lease && binding(scope)===lease.key && now()<lease.expiresAtMs)
  }
  function debit(scope,op,kind) {
    allow(validId(op) && !spent.has(op))
    spent.add(op)
    try {
      const id=reserve({scope,op,kind})
      allow(validId(id))
      return id
    } catch(e) {
      // The business ledger is single-flight. An optional SDK request that
      // reached a busy ledger made no reservation and must not be replayed.
      if(mobile&&kind==='map_proxy'&&e?.code==='BUSY')throw e
      stop()
      ensure(false,e?.code==='LIMIT'?'LIVE_LIMIT':'LIVE_DISABLED')
    }
  }
  function settleOnce(id,status) {
    try {
      const result=settle(id,status)
      allow(result!==false && typeof result?.then!=='function')
    } catch { stop(); allow(false) }
  }
  return Object.freeze({
    issue(scope,op) {
      enabled()
      allow(!lease)
      const key=binding(scope)
      const id=debit(scope,op,'map_init')
      const ticket=randomUUID(),expiresAtMs=Math.min(policy.expiresAt,now()+15000)
      settleOnce(id,'ok')
      enabled()
      lease={key,ticket,expiresAtMs}
      return {ok:true,ticket,expiresAtMs}
    },
    redeem(scope,ticket,op,scopeUntil=Infinity) {
      check(scope)
      allow(validId(ticket) && ticket===lease.ticket)
      // Keep the bridge and gate deadlines aligned when a plan is about to
      // expire but a confirmed walk can continue under its own deadline.
      const expiresAtMs=Math.min(policy.expiresAt,now()+120000,scopeUntil)
      allow(Number.isSafeInteger(expiresAtMs)&&expiresAtMs>now())
      const id=debit(scope,op,'map_direct')
      // This charges issuance of the SDK boot permission, not subresources fetched by the SDK.
      const prefix='/product/map/'+scope.bid+'/'+randomUUID()+'/_AMapService'
      settleOnce(id,'ok')
      check(scope)
      lease={key:lease.key,prefix,expiresAtMs,init:'new',remaining:15}
      return {ok:true,mapConfig:{available:true,origin:policy.origin,jsKey:c.amapJsKey,
        serviceHost:prefix,expiresAtMs}}
    },
    async proxy(scope,request,op) {
      check(scope)
      allow(lease.prefix && !request?.signal?.aborted)
      const {target,params,cb}=inspect(request,lease,policy.origin,c.amapJsKey,mobile)
      ensure(lease.remaining>0,'LIVE_LIMIT')
      const id=debit(scope,op,'map_proxy')
      lease.remaining--
      if(target==='init')lease.init='pending'
      let result
      try {
        check(scope)
        const signal=request.signal?AbortSignal.any([request.signal,controller.signal]):controller.signal
        const response=await exchange(options,target,params,signal,lease.expiresAtMs)
        check(scope)
        result=verified(response,target,cb,c,mobile)
      } catch(e) {
        stop()
        settleOnce(id,e?.unknown?'unknown':'failed')
        // A vendor denial can be delivered in a 200 JSON/JSONP envelope.
        if(mobile&&e?.code==='LIVE_REJECTED')options.halt?.('MAP_REJECTED')
        throw e
      }
      settleOnce(id,'ok')
      check(scope)
      if(target==='init')lease.init='ok'
      return result
    },
    // Called only by the Hub immediately after its own successful transition.
    // No fresh credential, budget, SDK load or extension of the original lease.
    advance(previous,next) {
      if(!mobile||!policy.mapPreview||lease?.init!=='ok')return false
      try{
        check(previous)
        if(!['userId','sessionId','bid'].every(k=>previous[k]===next[k]))return false
        lease.key=binding(next)
        return true
      }catch{return false}
    },
    renew(scope,walkUntil) {
      check(scope)
      const time=now()
      allow(policy.walkMap===true&&policy.audience==='h5'&&lease.init==='ok'&&lease.remaining>0&&
        lease.expiresAtMs-time<=35000&&Number.isSafeInteger(walkUntil))
      const end=Math.min(policy.expiresAt,walkUntil,time+120000)
      allow(end>lease.expiresAtMs)
      // Retain the same binding, prefix and remaining proxy count. No new SDK boot.
      lease.expiresAtMs=end
      return {ok:true,expiresAtMs:end}
    },
    revoke(scope) {
      if(lease)allow(binding(scope)===lease.key)
      stop()
      return {ok:true,revoked:true}
    },
    stop,
  })
}
