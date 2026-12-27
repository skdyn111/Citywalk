import {sdkScripts,sdkHosts} from './map-sdk.mjs'
import {createHash} from 'node:crypto'
export function check(ok,tag){if(!ok)throw Object.assign(Error(tag),{tag})}
const sha=data=>createHash('sha256').update(data).digest('hex')
export const routes=new Map([['/v3/log/init','init'],['/v4/map/styles','styles'],['/v4/map/litetile','litetile']])
const dataHost=/^jsapi-data[1-5]\.amap\.com$/
const publicTypes=['script','fetch','image','xhr','font','stylesheet','media']
export function category(u,method,type,body,headers,env,home){
 const tile=method==='POST'&&u.hostname==='jsapi.amap.com'&&u.pathname==='/web_map/get_tile'
 check(u.origin==='https://'+u.hostname&&!u.username&&!u.password&&sdkHosts.includes(u.hostname)&&
  !routes.has(u.pathname)&&!u.pathname.includes('%')&&
  !/\/(?:place|direction|geocode|assistant|distance|poi|search|walking|route|navigation|around)(?:\/|$)/i.test(u.pathname)&&
  (method==='GET'&&!body||tile&&body&&body.length<=65536&&!body.includes(Buffer.from(env.AMAP_SECURITY_CODE)))&&
  (!headers.referer||headers.referer===home)&&(!headers.origin||headers.origin+'/'===home)&&
  (type!=='script'||sdkScripts.includes(u.hostname))&&
  ![...u.searchParams].some(([k,v])=>k.toLowerCase()==='jscode'||v.includes(env.AMAP_SECURITY_CODE))&&
  !u.href.includes(env.AMAP_SECURITY_CODE),'DIRECT_POLICY')
 if(u.pathname==='/maps'){
  check(u.hostname==='webapi.amap.com'&&headers.referer===home&&type==='script'&&
   u.searchParams.size===3&&u.searchParams.get('key')===env.AMAP_JS_KEY&&
   u.searchParams.get('v')==='2.0'&&u.searchParams.get('callback')==='citywalkSdkReady','SCRIPT_SCOPE')
  return 'sdk'
 }
 return tile?'tile':dataHost.test(u.hostname)?'data':publicTypes.includes(type)?type:'other'
}
// The vendor's SDK can discard a viewport while resources for it are still queued.
// Errors of a single drawing resource must not revoke a healthy SDK or proxy.
const optional=new Set(['data','tile','image','litetile','styles'])
const isolated=new Set(['BROWSER_CANCELLED','REPEAT_BLOCKED','UPSTREAM_TEMPORARY','RESOURCE_TIMEOUT','REQUEST_ABORTED','ECONNRESET',
 'ECONNREFUSED','EAI_AGAIN','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','ENOTFOUND','EPIPE',
 'ERR_STREAM_PREMATURE_CLOSE','ECONNABORTED'])
function denial(e,job){
 if(e?.tag)return e.tag
 if(e?.name==='TimeoutError'||e?.name==='AbortError'||e?.code==='ABORT_ERR'){
  if(job.cancel.signal.aborted)return job.browserCode
  if(job.timer?.aborted)return job.windowLimited?'DEADLINE':'RESOURCE_TIMEOUT'
  if(job.closed())return 'STOPPED'
  return e?.name==='TimeoutError'||job.signal?.reason?.name==='TimeoutError'?'RESOURCE_TIMEOUT':'REQUEST_ABORTED'
 }
 return /^(?:E[A-Z0-9_]{2,42}|Z_[A-Z_]+|CERT_[A-Z_]{2,42}|UNABLE_TO_[A-Z_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|CRL_[A-Z_]{2,42})$/.test(e?.code||'')?e.code:'TRANSPORT'
}
// Last observed transport milestone, not a claim about upstream billing or receipt.
export function phase(s){
 if(s.fulfillStartMs!=null)return 'BROWSER_DELIVERY'
 if(s.decodedMs!=null)return 'BODY_DECODED'
 if(s.headersMs!=null)return 'HTTP_RECEIVED'
 if(s.tlsMs!=null||s.tlsReusedMs!=null)return s.requestWrittenMs!=null?'WRITTEN_BEFORE_HEADERS':'TLS_BEFORE_WRITE_FINISH'
 if(s.tcpMs!=null)return 'TCP_BEFORE_TLS'
 if(s.socketMs!=null)return 'SOCKET_BEFORE_TCP'
 return s.dispatchMs==null?'BEFORE_DISPATCH':'DISPATCH_BEFORE_SOCKET'
}
export async function verifyInit(response,url,job){
 const bytes=Buffer.from(await response.clone().arrayBuffer())
 check(bytes.length<=65536,'INIT_REJECTED')
 const cb=url.searchParams.get('callback')
 let body=bytes.toString().trim().replace(/;$/,'')
 if(cb&&body.startsWith(cb+'(')&&body.endsWith(')'))body=body.slice(cb.length+1,-1)
 let data
 try{data=JSON.parse(body)}catch{check(false,'INIT_REJECTED')}
 const auth=String(data?.status)==='1'&&String(data?.infocode)==='10000'&&data?.info==='OK'
 job.mark('authorization',{auth,infoCode:/^100[0-9]{2}$/.test(String(data?.infocode))?String(data.infocode):null})
 check(auth,'INIT_REJECTED')
}
// Bound every request to its own job across Playwright, local HTTP and the TLS client.
export class Gate{
 constructor(ledger,env,transport,viewport=()=>0){
  this.l=ledger;this.env=env;this.transport=transport
  this.action='initial';this.lanes={data:Promise.resolve(),tile:Promise.resolve()};this.active=0;this.jobs=[]
  this.deadline=ledger.expires;this.abort=new AbortController();this.seen=new Map()
  this.viewport=viewport;this.epoch=0;this.refreshAt=-Infinity
  this.last=Date.now();this.issued=new WeakMap()
 }
 fail(tag){this.l.fail(tag)}
 close(){this.closed=true;this.abort.abort();this.seen.clear()}
 // A one-shot user action advances the generation only. No refresh timer or network replay.
 redrawStatus(){
  const now=performance.now()
  if(this.closed||this.l.stop)return {ok:false,code:'MAP_STOPPED',status:403}
  if(!this.l.valid()||Date.now()>=this.deadline)return {ok:false,code:'MAP_EXPIRED',status:403}
  const retryMs=Math.ceil(1500-(now-this.refreshAt))
  if(retryMs>0)return {ok:false,code:'MAP_REFRESH_RATE',retryMs,status:429}
  this.refreshAt=now
  this.epoch++
  return {ok:true,status:200}
 }
 redraw(){return this.redrawStatus().ok}
 browserFailed(req){
  const job=this.issued.get(req)
  // route.abort after a recorded transport/permission failure also emits requestfailed.
  if(!job||job.done)return
  const code=req.failure?.()?.errorText
  job.browserCode=code==='net::ERR_ABORTED'?'BROWSER_CANCELLED':
   /^net::ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_ABORTED|NETWORK_CHANGED|TIMED_OUT|INTERNET_DISCONNECTED)$/.test(code)?'REQUEST_ABORTED':
   /^net::ERR_(?:BLOCKED_|CERT_|SSL_|UNSAFE_|ACCESS_DENIED|BAD_SSL_)/.test(code)?'BROWSER_SECURITY':'BROWSER_FAILED'
  job.mark('browserCancelled')
  job.cancel.abort()
  // If the network/response checks are in flight, let their catch take precedence
  // over cancellation, so a denied HTTP status or unsafe payload remains fatal.
  if(!job.running)job.finish(job.browserCode)
 }
 get pending(){return this.jobs.filter(r=>!r.done).length}
 begin(kind,cat,host,req){
  check(!this.closed&&!this.l.stop,'CLOSED')
  const start=this.last=Date.now(),id=this.l.enqueue(this.action,kind,cat,host)
  if(this.jobs.length>=128)this.jobs=this.jobs.filter(j=>!j.done)
  const job={id,kind,category:cat,action:this.action,epoch:this.epoch,manual:performance.now()-this.refreshAt<9000,stages:{stage:'queue'},
   cancel:new AbortController(),closed:()=>this.closed||this.l.stop,
   mark:(key,extra={})=>{
    if(job.done)return
    job.stages.stage=key
    job.stages[key+'Ms']=Date.now()-start
    Object.assign(job.stages,extra)
    this.l.mark(id,job.stages,extra.http)
   },
   reserve:()=>{
    check(!this.closed&&!job.done&&!this.l.stop&&!this.abort.signal.aborted&&job.action===this.action,'STOPPED')
    const time=this.l.reserve(id,this.deadline)
    job.reserved=true
    job.mark('reserved',{remainingMs:Math.min(this.l.expires,this.deadline)-time})
   },
   finish:(error=null)=>{
    if(job.done)return
    // A cancellation cannot supersede policy, billing, TLS or unsafe-payload denials.
    if(error==='HTTP_ERROR'&&[408,500,502,503,504].includes(job.stages.http))error='UPSTREAM_TEMPORARY'
    if(job.browserCode&&(!error||isolated.has(error)))error=job.browserCode
    if(isolated.has(error)){
     if(job.closed())error='STOPPED'
     else if(Date.now()>=Math.min(this.l.expires,this.deadline))error='DEADLINE'
     else if(this.l.valid?.()===false)error='EXPIRED'
    }
    job.stages.isolated=optional.has(cat)&&!job.script&&isolated.has(error)
    job.stages.durationMs=Date.now()-start
    if(error)job.stages.phase=phase(job.stages)
    if(job.delivery){
     job.delivery.done=true
     job.delivery.ok=!error
    }
    if(error&&!job.stages.isolated)this.fail(error)
    this.last=Date.now()
    job.done=true;job.failure=error
    this.l.mark(id,job.stages)
    this.l.finish(id,error)
   },
   delivered:(key,extra={})=>{
    job.mark(key,extra)
    if(job.stages.deliveredMs!=null&&job.stages.browserFinishedMs!=null)job.finish()
   }
  }
  this.jobs.push(job);if(req)this.issued.set(req,job)
  return job
 }
 async send(job,u,opt){
  check(opt.redirect==='error','STOPPED')
  check(!opt.signal?.aborted,'REQUEST_ABORTED')
  const id=sha([opt.method||'GET',u.href,opt.headers.range||'',sha(opt.body||'')].join('\n'))
  const previous=this.seen.get(id)
  // Hold only an opaque fingerprint and dispatch state, never response bytes. Only a
  // new SDK request can enter here. A changed viewport never retries a failed transfer.
  const drawable=job.kind==='direct'&&optional.has(job.category)&&!job.script
  if(previous){
   const manual=job.manual&&job.epoch>previous.epoch
   const moved=previous.ok&&Number.isSafeInteger(job.viewport)&&Number.isSafeInteger(previous.viewport)&&
    job.viewport>previous.viewport
   check(drawable&&previous.category===job.category&&previous.done&&(manual||moved),'REPEAT_BLOCKED')
   job.mark('redraw',{repeat:manual?'manual':'viewport'})
  }
  job.reserve()
  this.seen.set(id,job.delivery={category:drawable?job.category:null,done:false,ok:false,viewport:job.viewport,epoch:job.epoch})
  const left=Math.min(this.l.expires,this.deadline)-Date.now()
  check(left>=200&&!this.closed&&!this.l.stop,'DEADLINE')
  // The initial script may still be streaming after successful headers.
  // Give only this one transfer more time. No replay or new reservation.
  const cap=job.kind==='proxy'?7000:job.category==='sdk'?20000:12000
  const timeoutMs=Math.min(left,cap)
  job.windowLimited=left<=cap
  job.timer=AbortSignal.timeout(timeoutMs)
  opt.signal=job.signal=AbortSignal.any([this.abort.signal,job.cancel.signal,job.timer,...(opt.signal?[opt.signal]:[])])
  // The durable reservation may have blocked while an operator stopped the batch.
  check(this.l.valid()===true&&!job.closed(),'EXPIRED')
  job.mark('dispatch',{timeoutMs,deadlineType:job.windowLimited?'window':'resource'})
  const r=await this.transport(u,opt,job.mark)
  check(r.ok&&r.body,'HTTP_ERROR')
  check(!job.closed(),'STOPPED')
  check(this.l.valid()===true&&Date.now()<this.deadline,'EXPIRED')
  return r
 }
 async proxy(job,u,opt){
  try{
   check(job.kind==='proxy'&&routes.get(u.pathname)===job.category&&u.origin===(job.category==='styles'?'https://webapi.amap.com':'https://restapi.amap.com')&&
    (opt.method||'GET')==='GET'&&!opt.body&&!u.username&&!u.password&&
    u.searchParams.get('key')===this.env.AMAP_JS_KEY&&u.searchParams.get('jscode')===this.env.AMAP_SECURITY_CODE&&
    (!opt.headers.Referer||opt.headers.Referer===this.home)&&this.main,'PROXY_SCOPE')
   if(job.category==='init'){check(!this.init,'INIT_REPEAT');this.init=true}
   job.mark('proxyValidated',{sameReferer:opt.headers.Referer===this.home})
   const r=await this.send(job,u,opt)
   if(job.category==='init')await verifyInit(r,u,job)
   return r
  }catch(e){job.finish(denial(e,job));throw e}
 }
 async direct(route){
  let job,release,active=false
  try{
   const req=route.request(),u=new URL(req.url()),method=req.method()
   const body=method==='POST'?req.postDataBuffer():undefined
   const headers={}
   for(const h of ['accept','accept-language','user-agent','origin','referer','range','content-type']){
    if(req.headers()[h])headers[h]=req.headers()[h]
   }
   const cat=category(u,method,req.resourceType(),body,headers,this.env,this.home)
   check(this.main?cat!=='sdk':cat==='sdk'&&this.configured&&this.approved,'SDK_ORDER')
   this.main=true
   job=this.begin('direct',cat,u.hostname,req)
   job.script=req.resourceType()==='script'
   // Limit simultaneous handshakes for the tile endpoint, independently of the
   // existing data queue. Sample at arrival, never after waiting for the lane.
   const view=optional.has(cat)?this.viewport():0
   if(cat==='tile'||cat==='data'){
    const previous=this.lanes[cat]
    this.lanes[cat]=new Promise(done=>{release=done})
    await previous
   }
   job.viewport=typeof view==='number'?view:await view
   if(job.done)return
   job.mark('dequeue',{sameReferer:headers.referer===this.home,activeAtStart:this.active})
   check(this.active<20,'DIRECT_ACTIVE')
   check(!this.closed&&!this.l.stop,'STOPPED')
   check(Date.now()+250<Math.min(this.deadline,this.l.expires),'DEADLINE')
   this.active++;active=true;job.running=true
   const r=await this.send(job,u,{method,body,headers,redirect:'error'})
   const bytes=Buffer.from(await r.arrayBuffer())
   check(bytes.length<=8388608&&!bytes.includes(Buffer.from(this.env.AMAP_SECURITY_CODE)),'UNSAFE_RESPONSE')
   if(cat==='sdk')check(r.status===200&&['application/javascript','text/javascript','application/x-javascript'].includes(r.headers.get('content-type')?.split(';')[0]),'SDK_MIME')
   check(!job.cancel.signal.aborted,job.browserCode)
   check(!job.done&&!job.closed(),'STOPPED')
   check(Date.now()<Math.min(this.deadline,this.l.expires),'DEADLINE')
   check(this.l.valid()===true,'EXPIRED')
   const returned={'cache-control':'no-store'}
   for(const h of ['content-type','access-control-allow-origin','access-control-allow-credentials','cross-origin-resource-policy','content-range']){
    if(r.headers.has(h))returned[h]=r.headers.get(h)
   }
   job.mark('fulfillStart')
   try{await route.fulfill({status:r.status,headers:returned,body:bytes})}
   catch{check(false,job.browserCode||'FULFILL_FAILED')}
   check(!job.cancel.signal.aborted,job.browserCode)
   job.delivered('delivered')
  }catch(e){
   if(job)job.finish(denial(e,job))
   else if(!this.closed)this.fail(e.tag||'DIRECT_POLICY')
   await route.abort('failed').catch(()=>{})
  }finally{if(active){this.active--;job.running=false}release?.()}
 }
}
