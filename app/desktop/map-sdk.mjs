import {check} from './map-gate.mjs'
// The CSP and the browser interceptor must agree. No wildcard script origins.
export const sdkScripts=Object.freeze(['webapi.amap.com','jsapi-service.amap.com','mapplugin.amap.com'])
export const sdkHosts=Object.freeze([...sdkScripts,'jsapi.amap.com','a.amap.com','o4.amap.com',
 'vdata.amap.com','lbs-st.amap.com','aos-cdn-image.amap.com',
 ...[1,2,3,4,5].map(n=>'jsapi-data'+n+'.amap.com'),
 ...[1,2,3,4].flatMap(n=>['vdata0'+n+'.amap.com','webst0'+n+'.is.autonavi.com','webrd0'+n+'.is.autonavi.com','wprd0'+n+'.is.autonavi.com'])])
export const sdkOrigins=hosts=>hosts.map(host=>' https://'+host).join('')
export async function sdk({req,res,env,send,signal,store}){
 const u=new URL(req.url,'http://127.0.0.1')
 check(req.headers?.['sec-fetch-site']!=='cross-site','SDK','地图来源不符',403)
 const ids=[env.AMAP_JS_KEY,env.AMAP_SECURITY_CODE]
 if(env.AMAP_WEB_KEY!==undefined)ids.push(env.AMAP_WEB_KEY)
 check(ids.every(id=>typeof id==='string'&&/^[!-~]{1,256}$/.test(id))&&new Set(ids).size===ids.length,'SDK','地图配置无效',403)

 const part=u.pathname.slice('/_AMapService'.length)
 const valid=/^\/(?:v3\/log\/init|v4\/map\/(?:styles|litetile))$/.test(part)
 const allowed='key callback platform logversion sdkversion appname csid output sig s styleid styleId version v z x y scale lang traffic zoom size eventId product t resolution mob vt dpr'.split(' ')
 const cb=u.searchParams.get('callback')
 check(valid&&u.search.length<=4096&&[...u.searchParams.keys()].every(k=>allowed.includes(k)&&u.searchParams.getAll(k).length===1)
  &&(cb===null||cb.length<=101&&/^[a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*$/.test(cb))&&(!u.searchParams.has('key')||u.searchParams.get('key')===env.AMAP_JS_KEY),'SDK','未允许的地图请求',403)
 const target=new URL(part,part==='/v4/map/styles'?'https://webapi.amap.com':'https://restapi.amap.com')
 target.search=u.search;target.searchParams.set('key',env.AMAP_JS_KEY);target.searchParams.set('jscode',env.AMAP_SECURITY_CODE)
 // Server has already validated Host. Never invent a production Referer or forward a query.
 const host=req.headers?.host,origin='http://'+host+'/'
 const headers=/^127\.0\.0\.1:\d{1,5}$/.test(host)&&req.headers.referer===origin?{Referer:origin}:{}
 store.sdk('proxy',120)
 const response=await send(target,{headers,signal:AbortSignal.any([signal,AbortSignal.timeout(7000)]),redirect:'error'})
 check(response.ok&&response.body,'SDK','地图未就绪',502)
 const pieces=[];let total=0
 for await(const chunk of response.body){total+=chunk.length;check(total<=6291456,'SDK','地图响应过大',502);pieces.push(chunk)}
 let bytes=Buffer.concat(pieces)
 const noEcho=()=>check(!ids.slice(1).some(id=>bytes.includes(Buffer.from(id))),'SDK','无效响应',502)
 noEcho()
 let type=response.headers.get('content-type')?.split(';')[0]
 if(part!=='/v3/log/init'&&type==='application/json'){
  let data
  try{data=JSON.parse(bytes.toString('utf8'))}catch{check(false,'SDK','地图响应格式错误',502)}
  if(String(data?.status)==='0'||/^1\d{4}$/.test(data?.infocode)&&String(data.infocode)!=='10000'){
   const limited=['10003','10004','10044'].includes(String(data?.infocode))
   throw Object.assign(Error('MAP_DENIED'),{tag:limited?'HTTP_429':'DENIED_HTTP'})
  }
 }
 if(part==='/v3/log/init'&&cb){
  let text=bytes.toString().trim().replace(/;$/,'')
  if(text.startsWith(cb+'(')&&text.endsWith(')'))text=text.slice(cb.length+1,-1)
  let data
  try{data=JSON.parse(text)}catch{check(false,'SDK','无效回调',502)}
  bytes=Buffer.from(cb+'('+JSON.stringify(data)+');')
  noEcho()
  type='application/javascript'
 }else check(['application/json','image/png','application/octet-stream'].includes(type),'SDK','资源类型不符',502)
 res.writeHead(200,{'Content-Type':type});res.end(bytes)
}
