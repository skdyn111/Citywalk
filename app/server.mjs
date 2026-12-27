import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createServer} from 'node:http'
import {createHmac,randomUUID} from 'node:crypto'
import {readFileSync,mkdirSync} from 'node:fs'
import {config,assertOffline} from './config.mjs'
import {Store} from './db/store.mjs'
import {liveDatabase} from './db/migrate.mjs'
import {Hub,fail} from './hub.mjs'
import {inPilotArea} from './geo/location.mjs'
import {isLocal} from './ops/scope.mjs'
import {isMapBrowser} from './desktop/browser.mjs'
import {bindings} from './bindings.mjs'
import {mapFrame} from './live/frame-server.mjs'
import {verify} from './verify.mjs'
import {readCookie,rememberCookie} from './memory.mjs'
import {acquirePreview,assertGateway,h5Cookies,h5Assets} from './h5-policy.mjs'
import {continuous,sessionMs,planMs} from '../public/policy.mjs'
import {businessFile} from '../public/paths.mjs'

const assets=new Map([['/','web/index.html'],['/experience/','experience/index.html'],['/experience/index.html','experience/index.html'],['/experience','experience/index.html'],['/tech/','web/index.html'],['/guide','docs/guide.html'],['/geo/','geo/index.html']])
for(const file of ['web/style.css','web/app.mjs','web/plaza.svg','planning/client.mjs','planning/turn-input.mjs','planning/spatial-intent.mjs',
 'geo/index.html','geo/demo.css','geo/demo.mjs','geo/architecture.svg','geo/location.mjs','geo/convert.mjs','geo/map.mjs',
 'db/erd.svg','experience/index.mjs','experience/replace-place.mjs','experience/replace-place.css','experience/place-repair.mjs','experience/instant-feedback.mjs','experience/instant-feedback.css','experience/my-trips.mjs','experience/recap-share.mjs','experience/recap-share.css','experience/departure.mjs','experience/index.css','experience/lakeside.svg','experience/navigation.mjs']){
  assets.set('/'+file,file)
}
const extraLive=['geo/browser-adapter.mjs','live/frame-client.mjs','experience/desktop-map.mjs','experience/desktop-map.css']
const liveFiles=new Map([...assets].filter(([path])=>path.startsWith('/experience/')||path==='/planning/client.mjs'||path==='/planning/turn-input.mjs'||path==='/planning/spatial-intent.mjs'||path==='/geo/location.mjs'))
for(const name of extraLive)liveFiles.set('/'+name,name)
export const liveAsset=path=>liveFiles.get(path)
const types={mjs:'text/javascript',css:'text/css',html:'text/html',svg:'image/svg+xml'}
const guideFiles=['control.mjs','geometry.mjs','tracker.mjs','control.css']
const v10name='cw103tech'
const protections={
 'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
 'Origin-Agent-Cluster':'?1','X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin','Cross-Origin-Opener-Policy':'same-origin',
 'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
 'Permissions-Policy':'geolocation=(), camera=(), microphone=(), payment=()'
}
// Only for the authenticated loopback desktop document. Chromium 159 assigns
// an out-of-process frame when the top document explicitly requests OAC.
// Keep browser defaults (never ?0), deny document.domain in both frames.
export function desktopDocumentHeaders(origin,location=false){
  const headers={...protections}
  delete headers['Origin-Agent-Cluster']
  headers['Permissions-Policy']='document-domain=(), geolocation='+(location?'(self)':'()')+', camera=(), microphone=(), payment=()'
  headers['Content-Security-Policy']+='; frame-src '+origin
  return headers
}
export function handsetDocument(bytes,capabilities,mapOrigin){
  const headers={...protections}
  headers['Permissions-Policy']='document-domain=(), geolocation='+(capabilities.location?'(self)':'()')+', camera=(), microphone=(), payment=()'
  if(capabilities.map&&/^https:\/\/[a-z0-9.-]+$/.test(mapOrigin))
    headers['Content-Security-Policy']+='; frame-src '+mapOrigin
  return {headers,bytes:Buffer.from(bytes.toString().replace('</head>','<meta name="cw-handset" content="1"></head>'))}
}
// Ordinary location responses stay redacted. A handset planning page can
// request a temporary display point after separate confirmation.
export async function productLocation(app,ctx,{displayStart,...data}){
  if(displayStart!==undefined&&displayStart!==true)fail('INPUT','定位显示选项无效。',400)
  const {lng,lat,ref,startRef,accuracyM,crs,simulated,serverNowMs,expiresAtMs}=
    await app.run(ctx,'location/resolve',data)
  const result={ref,startRef,accuracyM,crs,simulated,serverNowMs,expiresAtMs}
  if(displayStart===true&&data.consent===true&&data.reviewed===true){
    const c=app.capabilities
    if(c.mode==='live'&&c.enabled===true&&c.continuous===true&&c.location===true&&
       c.map===true&&c.mapPreview===true&&startRef&&crs==='GCJ-02'&&simulated===false&&
       Number.isFinite(accuracyM)&&accuracyM>0&&accuracyM<=200&&inPilotArea(lng,lat)&&
       Number.isSafeInteger(serverNowMs)&&Number.isSafeInteger(expiresAtMs)&&expiresAtMs>serverNowMs)
      result.mapPoint={lng,lat}
  }
  return result
}
async function readJSON(req){
  if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']||''))fail('TYPE','仅接受 JSON。',415)
  let n=0,chunks=[]
  for await(const chunk of req){
    n+=chunk.length
    if(n>16384)fail('SIZE','请求过大。',413)
    chunks.push(chunk)
  }
  try{
    const value=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(value&&typeof value==='object'&&!Array.isArray(value))return value
  }catch{}
  fail('JSON','请求格式无效。',400)
}
export async function start(options={}){return serve(options,null)}

// This separate entry cannot supply a live gateway, clock, budget or arbitrary DB.
export async function startH5(options={}){
  if(!options||Object.keys(options).some(k=>!['port','mapPort','label'].includes(k)))throw Error('H5_OPTIONS')
  const {port=0,mapPort=0,label}=options
  if(!Number.isInteger(port)||port<0||port>65535)throw Error('H5_PORT')
  const {createMapBridge}=await import('../mobile/map-bridge.mjs')
  const profile=await acquirePreview({mapPort,label})
  try{return await serve({port,file:profile.file},{...profile,createMapBridge})}
  catch(err){await profile.release();throw err}
}
// Only the server-owned release loader can create an admissible live profile.
const running=new WeakSet()
// Production bootstrap and private Linux profiles are not part of this source release.
export async function startProduction() { throw Error('PRODUCTION_PROFILE_NOT_DISTRIBUTED') }
async function serve({port=config.port,file=config.db,clock=Date.now,limits,live=null,desktop=null},preview,batch=false){
  if(!live)throw Error('REAL_PROVIDER_REQUIRED')
  assertOffline()
  const host=config.host
  const pathOf=f=>resolve(f instanceof URL?fileURLToPath(f):f)
  if(!preview&&/[\\/]\.qa[\\/]h5-[^\\/]+\.sqlite$/i.test(pathOf(file)))throw Error('H5_RESERVED')
  const persistent=pathOf(file)===pathOf(config.db)
  const local=isLocal(live?.policy)
  const production=preview?.production
  const ongoing=!!production&&continuous(live?.policy)
  const purpose=production?'h5':local?live.policy.audience:undefined
  if(live&&!production&&(!local||!limits||live.transport!==undefined||typeof live.accept!=='function'||clock!==Date.now||
    !isMapBrowser(desktop)||pathOf(file)!==pathOf(liveDatabase(purpose))))
    throw Error('真实环境须独立授予、访问控制和专库。')
  if(production)bindings(live,clock)
  if(local){
    const ports=purpose==='auto'?[4995]:[4996]
    if(!ports.includes(port)||live.policy.origin!=='http://127.0.0.1:'+port||!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(desktop.origin)||desktop.origin===live.policy.origin||new URL(desktop.origin).origin!==desktop.origin)throw Error('本机专场端口不匹配。')
    bindings(live,clock)
  }
  const sources=new Map(preview?h5Assets(liveFiles,!!production):live?liveFiles:assets)
  if(ongoing)sources.set('/r1/consent.mjs','r1/consent.mjs')
  for(const name of guideFiles)sources.set('/guide/'+name,'../guide/'+name)
  sources.set('/experience/walk-map.mjs','experience/walk-map.mjs')
  for(const name of ['experience/recap-map.css','experience/recap-map.mjs','experience/stop-guide.mjs','experience/stop-guide.css','r1/street.css','r1/street.mjs'])sources.set('/'+name,name)
  if(batch){
    for(const path of sources.keys())if(!/^\/(?:experience|guide|planning|geo)\//.test(path))sources.delete(path)
    for(const key of ['/','/r1/','/r1'])sources.set(key,'r1/index.html')
  }
  if(local||batch){
    if(local)sources.set('/experience/','r1/index.html')
    for(const name of ['batch2.css','diy.mjs','real-map.css','real-map.mjs','main.mjs','ui.mjs','api.mjs','smart.mjs','street.mjs','base.css','smart.css','street.css','state.mjs'])sources.set('/r1/'+name,'r1/'+name)
  }
  let frame=preview?null:mapFrame(live,clock),mapServer
  if(port!==config.port&&persistent)throw Error('持久测试库仅绑定固定回环端口。')
  const files=new Map([...sources].map(([path,name])=>[path,{
    bytes:readFileSync(new URL(name,import.meta.url)),type:types[name.split('.').at(-1)]+'; charset=utf-8'
  }]))
  let store,hub,product,origin,testing=false
  const csrf=new Map(),budget=new Map()
  const rateKey=randomUUID()
  const health=(req,res)=>{
    if(!ongoing||req.method!=='GET'||req.url!=='/healthz'||req.socket.remoteAddress!==host||
       req.headers.host!==host+':'+req.socket.localPort||req.headers['x-forwarded-proto'])return false
    const ready=!!product&&!!frame&&!live.signal?.aborted
    res.writeHead(ready?200:503,{'Cache-Control':'no-store','Content-Type':'application/json'})
    res.end(JSON.stringify({ok:ready}))
    return true
  }
  const server=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:8000},async(req,res)=>{
    if(health(req,res))return
    const respond=(status,data)=>{if(!res.writableEnded&&!res.destroyed){
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(data))
    }}
    for(const [k,v] of Object.entries(protections))res.setHeader(k,v)
    let ctx
    try{
      if(!hub)fail('BOOT','本机服务尚未就绪。',503)

      if(req.socket.remoteAddress!==host||live&&live.accept(req)!==true)fail('HOST','入口未获授权。',403)
      if(preview){
        assertGateway(req,production)
        res.setHeader('Permissions-Policy','document-domain=(), geolocation=(), camera=(), microphone=(), payment=()')
        if(req.url==='/'){res.writeHead(302,{Location:'/experience/'});res.end();return}
      }else if(frame&&req.headers.host===frame.host)return await frame.serve(req,res,product)
      if(req.headers.host!==new URL(origin).host)fail('HOST','入口无效。',403)
      const ordinary=req.url.startsWith('/product/')
      if(batch&&!ordinary&&!files.has(req.url))fail('NOT_FOUND','无此入口。',404)
      const app=ordinary?product:hub
      const audience=ordinary?(live?'live':'demo'):'tech'
      const cookieName=batch?'cwBatch280':preview?h5Cookies.name:ordinary?(local?'cwBatch280'+purpose:'cw103demo'):v10name
      const path=ordinary?'/product/':'/api/'
      const attrs=preview?h5Cookies.attrs:'; Path='+path+'; HttpOnly; SameSite=Strict'+(live&&!local?'; Secure':'')
      if(req.url==='/experience'){res.writeHead(302,{Location:'/experience/'});res.end();return}
      if(live&&!ordinary&&!sources.has(req.url))fail('NOT_FOUND','无此入口。',404)
      if(req.method==='GET'&&files.has(req.url)){
        if(ordinary)fail('NOT_FOUND','无此入口。',404)
        if(!live&&req.url==='/')res.setHeader('X-Citywalk-Local',batch?'batch-21':'10.3.0-pre.2')
        let {bytes,type}=files.get(req.url)
        const entry=['/experience/','/experience/index.html'].includes(req.url)
        if(production&&entry){
          const page=handsetDocument(bytes,product.capabilities,frame?.origin)
          for(const [k,v] of Object.entries(page.headers))res.setHeader(k,v)
          bytes=page.bytes
          if(ongoing){
            const entryScript=req.url==='/experience/'?'/r1/main.mjs':'./index.mjs'
            bytes=Buffer.from(bytes.toString().replace('src="'+entryScript+'"','src="/r1/consent.mjs"'))
          }
        }else if(local&&entry){
          if(live.styleCookie)res.setHeader('Set-Cookie',live.styleCookie)
          res.removeHeader('Origin-Agent-Cluster')
          for(const [key,value] of Object.entries(desktopDocumentHeaders(desktop.origin,product.capabilities.location)))res.setHeader(key,value)
          bytes=Buffer.from(bytes.toString().replace('</head>','<meta name="cw-map" content="'+desktop.origin+'"></head>'))
        }
        res.writeHead(200,{'Content-Type':type});res.end(bytes);return
      }
      const allowMemory=ordinary
      const remember=(secret,until)=>rememberCookie(res,cookieName,attrs,secret,until,clock(),
        purpose==='personal'&&live.persistGuest?live.persistGuest.bind(live):undefined)
      if(req.method!=='POST'||!/^\/(?:api|product)\/[a-z-]+(?:\/[a-z-]+)?$/.test(req.url))fail('NOT_FOUND','无此入口。',404)
      if(req.headers.origin!==origin||req.headers['x-citywalk']!==(ordinary?'v103-product':'v10-local')||
        (req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))fail('ORIGIN','请求来源不匹配。',403)
      const action=req.url.slice(path.length)
      const data=await readJSON(req)
      const token=readCookie(req,cookieName)
      if(token){try{ctx=store.auth(token,audience,{renew:ongoing&&['session','status'].includes(action)})}catch(e){if(!(e.status===401||e.status===403||e.status===410))throw e}}
      const limit=(key,maximum)=>{
        const now=clock(),q=(budget.get(key)||[]).filter(t=>t>now-60000)
        if(q.length>=maximum){res.setHeader('Retry-After',Math.ceil((q[0]+60000-now)/1000));fail('RATE','操作过于频繁，请稍候。',429)}
        q.push(now);budget.set(key,q)
      }
      const empty=()=>{if(Object.keys(data).length)fail('INPUT','不接受额外参数。',400)}
      if(ordinary&&(action==='verify'||(!live&&action.startsWith('map/'))||action==='new'&&Object.hasOwn(data,'fault')))fail('FEATURE','普通体验入口不提供该操作。',403)
      if(action==='verify'){
        if(Object.keys(data).some(k=>k!=='id')||'id' in data&&typeof data.id!=='string')fail('INPUT','检查项无效。',400)
        limit('verify',24)
        if(testing)fail('BUSY','正在验证。',429)
        testing=true
        try{return respond(200,await verify(data.id))}finally{testing=false}
      }
      if(action==='session'||action==='status'){
        empty()
        let unavailable=false,persistFailed=false
        if(!ctx&&action==='session'){
          if(ongoing){
            limit('create:'+createHmac('sha256',rateKey).update(req.headers['x-cw-ip']).digest('hex'),12)
          }
          limit('create',ongoing?120:30)
          const recovery=allowMemory&&readCookie(req,cookieName+'_remember')
          const restored=recovery&&store.restoreSession(recovery,audience)
          ctx=restored?.ctx??store.createSession(audience)
          res.setHeader('Set-Cookie',cookieName+'='+ctx.token+attrs)
          if(restored){
            const {priorSid,secret,expiresAt}=restored
            if(priorSid){
              csrf.delete(priorSid);budget.delete(priorSid)
              app.dropSession(priorSid)
              frame?.after({sid:priorSid},'logout',{closed:true})
            }
            persistFailed=!remember(secret,expiresAt)
          }else if(recovery){
            unavailable=true
            if(ongoing)remember(null,0)
          }
        }
        if(!ctx)return respond(200,ordinary?{connected:false,capabilities:app.capabilities}:{connected:false})
        if(!csrf.has(ctx.sid))csrf.set(ctx.sid,{nonce:randomUUID(),until:ctx.expiresAt})
        else if(ongoing)csrf.get(ctx.sid).until=ctx.expiresAt
        const state=await app.run(ctx,'state')
        if(unavailable)state.memory.unavailable=true
        if(persistFailed)state.memory.persistFailed=true
        if(ordinary){state.locationUsed=!!state.usage.business?.used.location;delete state.usage;delete state.actor}
        return respond(200,{connected:true,nonce:csrf.get(ctx.sid).nonce,...state})
      }
      if(!ctx)fail('SESSION','会话已结束，请重新连接。',401)
      if(!csrf.has(ctx.sid)||csrf.get(ctx.sid).nonce!==req.headers['x-cw-nonce'])fail('NONCE','请先刷新会话状态。',403)
      limit(ctx.sid,180)
      if(ongoing&&action==='new')limit('plan:'+ctx.sid,15)
      const disconnect=['guide/convert','guide/reroute'].includes(action)?new AbortController():null
      if(disconnect)res.once('close',()=>{if(!res.writableFinished)disconnect.abort()})
      const result=ordinary&&action==='location/resolve'
        ?await productLocation(app,ctx,data)
        :await app.run(ctx,action,data,disconnect?.signal)
      if(ordinary&&result){
        if(action==='memory/enable'||action==='memory/disable'){
          const ok=remember(result.secret,result.memory.expiresAt)
          delete result.secret
          if(!ok)result.memory.persistFailed=true
        }
        frame?.after(ctx,action,result)
        delete result.usage;delete result.actor
      }
      if(result.closed){
        res.setHeader('Set-Cookie',cookieName+'='+attrs+'; Max-Age=0')
        if(allowMemory&&result.erased&&!remember(null,0))result.persistFailed=true
        csrf.delete(ctx.sid);budget.delete(ctx.sid)
      }
      respond(200,result)
    }catch(e){
      const status=Number.isInteger(e.status)&&e.status>=400&&e.status<=599?e.status:500
      const publicError=status!==500&&/^[A-Za-z0-9_]{2,64}$/.test(e.code||'')
      respond(status,{...(publicError&&e.issue?{issue:e.issue,issues:[e.issue]}:{}),...(publicError&&e.editableRef?{ref:e.editableRef}:{}),code:publicError?e.code.toUpperCase():'INTERNAL',message:publicError?e.message:'操作未完成。请核对最新状态，未自动重发。'})
    }
  })
  const listen=(s,n)=>new Promise((resolve,reject)=>{s.once('error',reject);s.listen({port:n,host,exclusive:true},resolve)})
  // Both listeners and the per-DB lock must be acquired before recovery.
  try{
    await listen(server,port)
    origin=preview?preview.origin:live?live.policy.origin:'http://'+host+':'+server.address().port
    if(preview){
      mapServer=createServer({maxHeaderSize:8192,requestTimeout:10000,headersTimeout:8000},async(req,res)=>{
        if(health(req,res))return
        if(production&&production.accept(req,true)!==true){res.writeHead(403);res.end();return}
        if(!frame){res.writeHead(503);res.end();return}
        try{await frame.handle(req,res)}
        catch{if(!res.headersSent)res.writeHead(403);res.end()}
      })
      await listen(mapServer,preview.mapPort)
    }
    if(file===config.db)mkdirSync(new URL('./var/',import.meta.url),{recursive:true})
    store=new Store(file,{clock,authorized:!!live,audience:purpose,sessionUntil:live?live.policy.expiresAt:Infinity,
      publicService:ongoing,sessionMs:ongoing?sessionMs:local?Math.min(10800000,live.policy.expiresAt-clock()):config.sessionMs,
      planMs:ongoing?planMs:config.planMs,...(limits?{limits}:{})})
    store.recoverExclusive({preserveProgress:ongoing})
    hub=new Hub(store,{clock});product=new Hub(store,{clock,live,multi:local||batch||!!production})
    if(preview)frame=preview.createMapBridge({origin,mapOrigin:preview.mapOrigin,product,clock})
  }catch(e){
    if(mapServer?.listening)mapServer.close()
    if(server.listening)server.close()
    store?.close()
    throw e
  }
  const interval=setInterval(()=>{
    hub.sweep();product.sweep();frame?.sweep()
    try{store.cleanup()}catch{console.error('无法清理到期记录。请关闭本机服务核查独立库。')}
    for(const [key,row] of csrf)if(row.until<=clock())csrf.delete(key)
    for(const [key,q] of budget)if(q.at(-1)<clock()-60000)budget.delete(key)
  },15000)
  interval.unref()
  let closing
  const close=()=>closing??=(async()=>{
    clearInterval(interval)
    const stop=s=>new Promise(done=>s.close(done))
    try{
      await Promise.all([stop(server),...(mapServer?[stop(mapServer)]:[])])
      frame?.close();hub.close();product.close();store.close()
    }finally{await preview?.release()}
  })()
  return {origin,close,...(preview?{port:server.address().port,mapPort:mapServer.address().port,mapOrigin:preview.mapOrigin}:{})}
}
