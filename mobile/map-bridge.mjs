import {isolated} from '../app/live/frame-server.mjs'
import {sdkScripts,sdkOrigins,sdkHosts} from '../app/desktop/map-sdk.mjs'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'

const deny=()=>{throw Object.assign(Error('地图暂不可用。'),{status:403,code:'MAP_GATE'})}
function check(condition){if(!condition)deny()}
const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const path=new RegExp('^/product/map/('+uuid+')/'+uuid+'/_AMapService$')
const cookieName=id=>'__Host-cwMap-'+id
const mapCookie=new RegExp('^(__Host-cwMap-'+uuid+')=('+uuid+')$')
const asset=file=>readFileSync(new URL(file,import.meta.url))
const files=new Map([
  ['/frame.css',['text/css',Buffer.concat([asset('../app/desktop/map-frame.css'),
    Buffer.from('\n#plot:not([data-ready=true]){visibility:hidden}\n')])]],
  ['/frame.mjs',['text/javascript',asset('./map-child.mjs')]],
  ['/map-amap.mjs',['text/javascript',asset('../app/desktop/map-amap.mjs')]],
  ['/map-wheel.mjs',['text/javascript',asset('../app/desktop/map-wheel.mjs')]]
])
function shell(parent){
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta name="parent-origin" content="'+parent+'"><title>步行地图</title>'+
    '<link rel="stylesheet" href="/frame.css"></head><body><div id="plot"></div>'+
    '<nav hidden aria-label="地图操作"><button id="plus" aria-label="放大">+</button>'+
    '<button id="minus" aria-label="缩小">−</button><button id="fit" aria-label="缩放至当前图层全貌">全览</button></nav>'+
    '<script type="module" src="/frame.mjs"></script></body></html>'
}
function cookies(header){
  const values=new Map()
  if(header!==undefined)for(const value of header.split(/;\s*/)){
    const item=mapCookie.exec(value)
    check(item&&!values.has(item[1]))
    values.set(item[1],item[2])
  }
  return values
}

function gateway(req,host){
  const h=req.headers
  check(req.socket.remoteAddress==='127.0.0.1'&&h.host===host&&h['x-forwarded-proto']==='https')
  for(const key of ['host','x-forwarded-proto','origin','sec-fetch-site','sec-fetch-dest','x-map-ticket','referer','cookie']){
    check((req.headersDistinct[key]?.length??0)<=1)
  }
  for(const key of ['forwarded','x-forwarded-host','x-forwarded-for','x-real-ip','x-cw-desktop','x-citywalk',
    'x-cw-nonce','authorization','proxy-authorization','transfer-encoding','upgrade']){
    check(h[key]===undefined)
  }
  check(!h['content-length']||h['content-length']==='0')
}

export function createMapBridge({origin,mapOrigin,product,clock=Date.now}){
  check(isolated({isolatedMap:true,mapOrigin,policy:{origin}}))
  const host=new URL(mapOrigin).host
  const leases=new Map(),tickets=new Map()
  let closed=false,pending=0,tail
  // The mobile map sender is single-flight. Queue only unreserved requests,
  // rechecking the live scope before dispatch. Never replay a failed send.
  function ordered(send){
    check(pending<15)
    pending++
    const result=tail?tail.then(send):send()
    const next=result.then(done,done)
    function done(){pending--;if(tail===next)tail=undefined}
    tail=next
    return result
  }
  function enabled(){
    const c=product?.capabilities
    if(closed||c?.map!==true||c.mode!=='live'||c.enabled!==true||!Number.isSafeInteger(c.until)||clock()>=c.until){
      for(const row of leases.values())drop(row)
      deny()
    }
    return c.until
  }
  function drop(row){
    leases.delete(row.id)
    tickets.delete(row.ticket)
    row.abort.abort()
  }
  const getRef=(ctx,bid)=>product.mapScope?product.mapScope(ctx,bid):product.store.current(ctx,bid)
  const sessionCookie=(row,res)=>{
    const ttl=Math.max(1,Math.ceil((row.until-clock())/1000))
    res.setHeader('Set-Cookie',cookieName(row.id)+'='+row.cookie+'; Secure; HttpOnly; Path=/; SameSite=Strict; Partitioned; Max-Age='+ttl)
  }
  function current(row){
    check(row&&leases.get(row.id)===row&&clock()<row.until)
    const ref=getRef(row.ctx,row.bid)
    const preview=row.preview&&['DRAFT','READY','CHECKING'].includes(ref.state)
    check(ref.bid===row.bid&&clock()<ref.expires&&(preview||ref.state==='GRANTED'||
      row.walk&&ref.state==='CONFIRMED'&&product.capabilities.walkMap===true))
    if(ref.revision!==row.revision){
      // Only the Hub can transfer a running gate to a new revision. Old
      // bootstrap tickets and configuration requests never follow it.
      check(row.preview&&row.continuous&&row.state==='ready'&&!row.walk)
      row.revision=ref.revision
    }
    return ref
  }
  // Called only after successful Hub.run. Never forward the private path or the
  // business identifiers to the iframe. The parent receives a short-lived nonce.
  function after(ctx,action,result){
    if(action==='map/renew'){
      const row=[...leases.values()].find(v=>v.ctx.sid===ctx.sid&&v.ctx.uid===ctx.uid&&
        (v.walk?v.walk===result?.tripId:v.preview&&v.continuous&&!result?.tripId))
      const ref=current(row)
      const end=enabled()
      const until=result.expiresAtMs
      const now=clock()
      check(row.state==='ready'&&Number.isSafeInteger(until)&&until>row.until&&until<=Math.min(end,ref.expires,ctx.expiresAt,now+120000))
      row.until=until
      row.refreshCookie=true
      result.remainingMs=until-now
      delete result.tripId
      return
    }
    if(action==='confirm'){
      for(const row of leases.values())if(row.ctx.sid===ctx.sid){
        if(row.bid===result?.receipt?.bid&&product.capabilities.walkMap===true&&result?.journey?.route&&row.state==='ready'&&row.continuous){
          // Several planning actions can complete between two status polls.
          if(row.preview){
            try{row.revision=getRef(ctx,row.bid).revision}
            catch{drop(row);continue}
          }
          row.walk=result.journey.tripId
        }else drop(row)
      }
    }
    if(result?.closed||['map/revoke','discard','logout','erase','location/renew'].includes(action)||
       action.startsWith('walk/')&&!result?.journey?.route){
      for(const row of leases.values())if(row.ctx.sid===ctx.sid||result?.erased&&row.ctx.uid===ctx.uid)drop(row)
    }
    if(action!=='map/redeem'){check(!result?.mapConfig);return}
    const c=result?.mapConfig
    check(ctx?.audience==='live'&&result?.ok===true&&c?.available===true&&c.origin===mapOrigin&&
      typeof c.jsKey==='string'&&/^[A-Za-z0-9_-]{8,256}$/.test(c.jsKey))
    const bid=path.exec(c.serviceHost)?.[1]
    check(bid)
    const end=enabled()
    const ref=getRef(ctx,bid)
    const now=clock(),until=Math.min(end,ctx.expiresAt,c.expiresAtMs,ref.expires)
    const preview=product.capabilities.mapPreview===true
    check((ref.state==='GRANTED'||preview&&['DRAFT','READY'].includes(ref.state)||
      ref.state==='CONFIRMED'&&c.walk&&product.capabilities.walkMap===true)&&
      ref.bid===bid&&Number.isSafeInteger(until)&&until>now&&until-now<=120000)
    sweep()
    for(const row of leases.values())if(row.ctx.sid===ctx.sid)drop(row)
    const id=randomUUID(),ticket=randomUUID()
    const row={id,ticket,ctx,bid,revision:ref.revision,walk:c.walk,preview,continuous:c.continuous===true,prefix:c.serviceHost,jsKey:c.jsKey,
      until,bindBy:Math.min(until,now+15000),state:'issued',abort:new AbortController()}
    leases.set(id,row)
    tickets.set(ticket,row)
    result.mapConfig={available:true,origin:mapOrigin,expiresAtMs:until,remainingMs:until-now,bootstrap:ticket,...(preview?{preview}:{})}
  }
  function sweep(){
    for(const row of leases.values())if(clock()>=row.until||row.state==='issued'&&clock()>=row.bindBy)drop(row)
  }
  function close(){closed=true;for(const row of leases.values())drop(row)}
  async function handle(req,res){
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
    res.setHeader('Permissions-Policy','geolocation=(), camera=(), microphone=(), payment=(), document-domain=()')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    try{
      gateway(req,host)
      enabled()
      const {headers:h,method,url}=req
      check(!h.origin||h.origin===mapOrigin)
      const jar=cookies(h.cookie)
      if(method==='GET'&&url==='/embed/'){
        check(h['sec-fetch-site']==='same-site'&&h['sec-fetch-dest']==='iframe')
        res.setHeader('Cross-Origin-Resource-Policy','same-site')
        res.setHeader('Referrer-Policy','strict-origin-when-cross-origin')
        // Match the controlled SDK document only on the isolated live
        // handset host. The business document keeps its strict script policy.
        const sdkEval=product.capabilities.mapPreview===true?" 'unsafe-eval'":''
        res.setHeader('Content-Security-Policy',"default-src 'none'; base-uri 'none'; form-action 'none'; "+
          "script-src 'self'"+sdkEval+sdkOrigins(sdkScripts)+"; style-src 'self'; style-src-elem 'self' 'unsafe-inline'; "+
          "style-src-attr 'none'; img-src 'self' data: blob:"+sdkOrigins(sdkHosts)+
          "; connect-src 'self'"+sdkOrigins(sdkHosts)+"; worker-src blob:; frame-ancestors "+origin)
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'})
        return res.end(shell(origin))
      }
      check(h['sec-fetch-site']==='same-origin')
      if(method==='GET'&&files.has(url)){
        const [type,bytes]=files.get(url)
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
        return res.end(bytes)
      }
      const json=out=>{res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(out))}
      if(method==='POST')check(h.origin===mapOrigin)
      if(method==='POST'&&url==='/product/map/bind'){
        const row=tickets.get(h['x-map-ticket'])
        current(row)
        check(clock()<row.bindBy&&row.state==='issued'&&h.referer===mapOrigin+'/embed/')
        tickets.delete(row.ticket)
        row.state='bound'
        row.cookie=randomUUID()
        sessionCookie(row,res)
        return json({id:row.id})
      }
      // This public discriminator prevents two tabs from mixing up their leases.
      // A Referer alone is never a credential. Disallow missing or ambiguous cookies.
      const prefix=mapOrigin+'/embed/'
      check(h.referer?.startsWith(prefix)&&!h['x-map-ticket'])
      const row=leases.get(h.referer.slice(prefix.length))
      current(row)
      check(row.cookie&&jar.get(cookieName(row.id))===row.cookie)
      if(method==='POST'&&url==='/product/map/arm'){
        check(row.state==='bound')
        row.state='armed'
        return json({available:true,service_host:'/_AMapService',js_key:row.jsKey,expires:row.until})
      }
      if(method==='POST'&&url==='/product/map/status'){
        check(row.state==='ready')
        if(row.refreshCookie){sessionCookie(row,res);row.refreshCookie=false}
        res.setHeader('X-CW-Map-Until',String(row.until))
        res.setHeader('X-CW-Map-Remaining',String(row.until-clock()))
        res.writeHead(204)
        return res.end()
      }
      const op=url.split('?')[0]
      const init=op==='/_AMapService/v3/log/init'
      const tile=row.preview&&op==='/_AMapService/v4/map/litetile'
      check(method==='GET'&&(init?row.state==='armed':(tile||op==='/_AMapService/v4/map/styles')&&row.state==='ready'))
      if(init)row.state='pending'
      const abort=new AbortController()
      res.once('close',()=>{if(!res.writableFinished)abort.abort()})
      const signal=AbortSignal.any([row.abort.signal,abort.signal,AbortSignal.timeout(Math.max(1,row.until-clock()))])
      try{
        // Hub.proxy rechecks the scope and reservation. live/map.mjs enforces
        // query, media, credential and response rules before returning bytes.
        const out=await ordered(async()=>{
          enabled()
          check(!signal.aborted)
          if(current(row).state==='CHECKING')throw Object.assign(Error('MAP_WAIT'),{code:'BUSY'})
          return product.proxy(row.ctx,row.bid,{method,url:row.prefix+url.slice('/_AMapService'.length),
            headers:{host,'sec-fetch-site':h['sec-fetch-site'],referer:h.referer,origin:h.origin},signal})
        })
        enabled()
        current(row)
        check(!signal.aborted&&(tile&&out.type==='image/png'||
          ['application/json','application/octet-stream','application/javascript'].includes(out.type)))
        if(init)row.state='ready'
        res.writeHead(200,{'Content-Type':out.type})
        return res.end(out.bytes)
      }catch(e){
        if(init||!['BUSY','LOCKED'].includes(e.code))drop(row)
        throw e
      }
    }catch{
      if(!res.headersSent&&!res.destroyed){
        res.writeHead(403,{'Content-Type':'application/json; charset=utf-8'})
        res.end('{"ok":false,"code":"MAP_GATE"}')
      }
    }
  }
  return Object.freeze({origin:mapOrigin,handle,after,sweep,close})
}
