import {timingSafeEqual} from 'node:crypto'
import {isIP} from 'node:net'
import {checkKeys,freeze,requirePolicy as check} from '../release/contract.mjs'
import {routeModes} from '../app/planning/protocol.mjs'
import {mapPolicy} from '../integration/map-profile.mjs'

export const origin='https://walk.example.test'
export const mapOrigin='https://map.example.test'
export const sessionMs=48*3600000, walkMs=24*3600000, planMs=30*60000
const service=Symbol('continuous service')
const validated=new WeakSet()
const fields=['origin','mapOrigin','mode','licenseVerified','freeMapOnlyVerified','hardStopVerified','credentials']

export function readPublic(raw){
  let cfg
  try{cfg=JSON.parse(raw)}catch{check(false)}
  check(cfg&&Object.getPrototypeOf(cfg)===Object.prototype&&
    Object.keys(cfg).length===fields.length&&fields.every(k=>Object.hasOwn(cfg,k))&&
    cfg.origin===origin&&cfg.mapOrigin===mapOrigin&&['trial','public'].includes(cfg.mode)&&
    cfg.licenseVerified===true&&cfg.freeMapOnlyVerified===true&&cfg.hardStopVerified===true)
  checkKeys(cfg.credentials,true,true)
  validated.add(cfg)
  return freeze(cfg)
}

// The marker survives server-side object spreads for the map frame, never JSON.
// The Linux launcher must separately authorize the live profile and both listeners.
export const continuous=policy=>policy?.[service]===true&&policy.audience==='h5'&&
  (policy.origin===origin||policy.origin===mapOrigin)
export function publicPolicy(cfg){
  check(validated.has(cfg))
  return freeze({[service]:true,origin,audience:'h5',enabled:true,guide:false,
    expiresAt:Date.UTC(9999,11,31),licenseVerified:true,hardStopVerified:true,
    allowed:['text','around','walk','coord_convert','llm','map'],routeModes,...mapPolicy(origin,mapOrigin)})
}

export function publicEdge(req,edge,map=false){
  const {headers:h,headersDistinct:d}=req
  const supplied=h['x-cw-edge']
  return req.socket.remoteAddress==='127.0.0.1'&&
    ['host','x-forwarded-proto','x-cw-ip','x-cw-edge'].every(k=>d[k]?.length===1)&&
    ['x-cw-invite','x-forwarded-for','forwarded','x-forwarded-host','x-real-ip'].every(k=>h[k]===undefined)&&
    h.host===(map?mapOrigin:origin).slice(8)&&h['x-forwarded-proto']==='https'&&
    isIP(h['x-cw-ip'])!==0&&typeof supplied==='string'&&/^[a-f0-9]{64}$/.test(supplied)&&
    timingSafeEqual(Buffer.from(supplied),Buffer.from(edge))
}
