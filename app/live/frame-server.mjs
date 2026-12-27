// A dedicated HTTPS map host terminates at the same private backend.
// Only a short-lived map nonce may cross origins. No application cookie leaves its host.
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
// Explicit V9.3 SDK origin allowlist, used in the isolated child document only.
const scripts=['webapi.amap.com','jsapi-service.amap.com','mapplugin.amap.com']
const hosts=[...scripts,'jsapi.amap.com','a.amap.com','o4.amap.com','vdata.amap.com',
  'lbs-st.amap.com','aos-cdn-image.amap.com',...[1,2,3,4,5].map(n=>'jsapi-data'+n+'.amap.com'),
  ...[1,2,3,4].flatMap(n=>['vdata0'+n+'.amap.com','webst0'+n+'.is.autonavi.com',
    'webrd0'+n+'.is.autonavi.com','wprd0'+n+'.is.autonavi.com'])]
const allow=names=>names.map(n=>'https://'+n).join(' ')
const https=v=>typeof v==='string'&&v.length<=260&&/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v)
export const isolated=spec=>spec?.isolatedMap===true&&https(spec.mapOrigin)&&https(spec.policy?.origin)&&spec.mapOrigin!==spec.policy.origin
const script=file=>readFileSync(new URL(file,import.meta.url))
const deny=()=>{throw Object.assign(Error('本次地图访问无效。'),{code:'MAP_GATE',status:403})}
export function mapFrame(spec,clock){
  if(!isolated(spec))return null
  const origin=spec.mapOrigin,parent=spec.policy.origin
  const frame=Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="parent-origin" content="'+parent+'"><title>步行地图</title><link rel="stylesheet" href="/frame.css"><body><div id="map"></div><script type="module" src="/frame.mjs"></script></body></html>')
  const files=new Map([
    ['/embed/',['text/html',frame]],
    ['/frame.css',['text/css',Buffer.from('html,body,#map{height:100%;width:100%;margin:0;overflow:hidden}')]],
    ['/frame.mjs',['text/javascript',script('./frame.mjs')]],
    ['/browser.mjs',['text/javascript',script('./browser.mjs')]],
  ])
  const leases=new Map()
  function sweep(){for(const [id,r] of leases)if(r.until<=clock())leases.delete(id)}
  function after(ctx,action,out){
    if(out?.closed||['discard','confirm','map/revoke'].includes(action)){
      for(const [id,r] of leases)if(r.ctx.sid===ctx.sid)leases.delete(id)
    }
    if(action!=='map/redeem'||!out?.mapConfig)return
    const c=out.mapConfig, bid=c.serviceHost.split('/')[3]
    if(c.origin!==origin||!bid||!ctx||ctx.audience!=='live')deny()
    const nonce=randomUUID()
    leases.set(bid,{ctx,nonce,prefix:c.serviceHost+'/',until:Math.min(c.expiresAtMs,ctx.expiresAt)})
    c.bootstrap=nonce
  }
  async function serve(req,res,app){
    sweep()
    if(!app.capabilities.map)deny()
    const url=req.url
    if(req.method==='GET'&&files.has(url)){
      if(url==='/embed/'&&req.headers['sec-fetch-dest']!=='iframe')deny()
      res.removeHeader('X-Frame-Options')
      res.setHeader('Cross-Origin-Resource-Policy',url==='/embed/'?'cross-origin':'same-origin')
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' "+allow(scripts)+"; style-src 'self' https://webapi.amap.com; img-src 'self' data: "+allow(hosts)+"; connect-src 'self' "+allow(hosts)+"; form-action 'none'; base-uri 'none'; frame-ancestors "+parent)
      const [type,bytes]=files.get(url)
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});res.end(bytes);return
    }
    if(req.headers['sec-fetch-site']!=='same-origin')deny()
    const bid=url.match(/^\/product\/map\/([a-f0-9-]{36})\//)?.[1], row=leases.get(bid)
    if(!row)deny()
    const name='__Secure-cwmap'+bid
    if(req.method==='POST'&&url==='/product/map/'+bid+'/bind'){
      if(!row.nonce||req.headers.origin!==origin||req.headers['x-map-ticket']!==row.nonce||
        req.headers['transfer-encoding']||Number(req.headers['content-length']||0)!==0)deny()
      row.nonce=null;row.cookie=randomUUID()
      res.setHeader('Set-Cookie',name+'='+row.cookie+'; Path=/product/map/'+bid+'/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age='+Math.max(1,Math.ceil((row.until-clock())/1000)))
      res.writeHead(204);res.end();return
    }
    if(req.method!=='GET'||!row.cookie||!url.startsWith(row.prefix)||
      !(req.headers.cookie||'').split(/;\s*/).includes(name+'='+row.cookie))deny()
    const out=await app.proxy(row.ctx,bid,{method:req.method,url,headers:req.headers})
    if(leases.get(bid)!==row||clock()>=row.until)deny()
    res.writeHead(200,{'Content-Type':out.type});res.end(out.bytes)
  }
  return {host:new URL(origin).host,origin,serve,after,sweep,close:()=>leases.clear()}
}
