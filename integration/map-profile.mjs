// Server only. Reuse the application's per-attempt ledger, TLS transport and
// halt path. This module never opens a credential file or enables a profile.
import {network} from '../app/ops/network.mjs'
import {isolated} from '../app/live/frame-server.mjs'

export const mapLimits=Object.freeze({map_init:10,map_direct:10,map_proxy:150})
const check=ok=>{if(!ok)throw Object.assign(Error('地图服务配置无效。'),{code:'MAP_POLICY',status:403})}
export function mapPolicy(origin,mapOrigin){
  check(isolated({isolatedMap:true,mapOrigin,policy:{origin}}))
  const parent=value=>new URL(value).hostname.split('.').slice(1).join('.')
  check(parent(origin).includes('.')&&parent(origin)===parent(mapOrigin))
  return Object.freeze({mapDelivery:'amap-js-v2',mapPreview:true,walkMap:true,directGuardVerified:false})
}

const targets=new Set([
  'https://restapi.amap.com/v3/log/init',
  'https://webapi.amap.com/v4/map/styles',
  'https://restapi.amap.com/v4/map/litetile'
])
// Called only by the map sender after reservation. The gate already validated
// the SDK query. Recheck the destination, origin, credentials and header set
// immediately before sending. No forwarding of browser-supplied auth headers.
export function sendMap(url,opts,credentials,report,mapOrigin){
  const {amapJsKey,amapSecurityCode}=credentials
  const query=url.searchParams
  check(url instanceof URL&&targets.has(url.origin+url.pathname)&&!url.hash&&!url.username&&!url.password&&
    typeof report==='function'&&opts.method==='GET'&&opts.redirect==='error'&&opts.credentials==='omit'&&
    opts.cache==='no-store'&&!opts.body&&opts.signal?.aborted===false&&
    /^https:\/\/[a-z0-9.-]+$/.test(mapOrigin)&&opts.headers.Referer===mapOrigin+'/'&&
    opts.headers.Accept==='application/json, application/javascript, application/octet-stream'&&
    Object.keys(opts.headers).length===2&&amapJsKey&&amapSecurityCode&&amapJsKey!==amapSecurityCode&&
    query.getAll('key').length===1&&query.get('key')===amapJsKey&&
    query.getAll('jscode').length===1&&query.get('jscode')===amapSecurityCode)
  return network(url,opts,'map_proxy',report)
}
