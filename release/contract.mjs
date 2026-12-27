// Pure approval checks and cost arithmetic. No access to runtime files or a sender.
import {createHash, createPublicKey, timingSafeEqual, verify} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {routeModes} from '../app/planning/protocol.mjs'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
export function requirePolicy(ok) {
  if (!ok) throw Object.assign(Error('H5 正式授权或计量条件未通过。'), {code:'H5_POLICY',status:403})
}
const fields = (o,names) => requirePolicy(o && Object.getPrototypeOf(o)===Object.prototype &&
  isDeepStrictEqual(Object.keys(o).sort(),[...names].sort()))
const digest = s => typeof s==='string' && /^[a-f0-9]{64}$/.test(s) && new Set(s).size>=12
export function canonical(bytes) {
  const parsed=JSON.parse(bytes)
  requirePolicy(Buffer.from(JSON.stringify(parsed)).equals(Buffer.from(bytes)))
  return parsed
}
export function freeze(o) {
  for (const v of Object.values(o)) if (v && typeof v==='object') freeze(v)
  return Object.freeze(o)
}

// Count an attempt even if no usable response arrives. Money is in micro-CNY.
export const unit = Object.freeze({text:3000,around:3000,walk:3000,location:0,coord_convert:3000,llm:12000})
export const cost = used => Object.entries(unit).reduce((n,[k,price])=>n+used[k]*price,0)
export function quote(seats, features) {
  requirePolicy(Number.isInteger(seats) && seats>=1 && seats<=3)
  fields(features,['location','guide','model','navigation'])
  requirePolicy(Object.values(features).every(v=>typeof v==='boolean') && (!features.guide || features.location))
  const count=features.guide?121:features.location?1:0
  const line=(text,around,walk,llm)=>({
    text,around,walk,llm:features.model?llm:0,location:count,coord_convert:count,
    map_init:0,map_direct:0,map_proxy:0
  })
  const business={quick:line(1,3,20,0),itinerary:line(5,4,10,5)}
  const user={},project={}
  for (const k of Object.keys(business.quick)) {
    user[k]=business.quick[k]+business.itinerary[k]
    project[k]=user[k]*seats
  }
  return freeze({
    limits:{project,user,session:{...user},business}, unit,routeModes,
    maxMicro:cost(project), inputTokens:2000*project.llm, outputTokens:1000*project.llm,
    searchCalls:project.text+project.around, lbsCalls:project.walk+project.coord_convert,
    minGapMs:1050, inFlight:1
  })
}

export function mapOriginFor(origin) {
  const host=typeof origin==='string' && origin.match(
    /^https:\/\/walk\.((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/)?.[1]
  requirePolicy(host && host.length<=248 && !/(?:^|\.)(?:test|local|internal|localhost|invalid|example|example\.(?:org|net|com|cn))$/.test(host))
  return 'https://map.'+host
}

export function verifyGrant({raw,signature,publicKey,now}) {
  requirePolicy(/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\r?\n?$/.test(publicKey.toString('ascii')))
  const key=createPublicKey(publicKey)
  requirePolicy(key.asymmetricKeyType==='ed25519' && signature.length===64 && verify(null,raw,key,signature))
  const g=canonical(raw)
  fields(g,['scope','origin','mapOrigin','notBefore','until','serials','features','terms','proofs','secretsSha256'])
  requirePolicy(g.scope==='CITYWALK_BATCH270_H5_GUIDE_1' && Number.isSafeInteger(now) &&
    Number.isSafeInteger(g.notBefore) && Number.isSafeInteger(g.until) &&
    g.notBefore<=now && now<g.until && g.until-g.notBefore<=3600000)
  requirePolicy(g.mapOrigin===mapOriginFor(g.origin))
  requirePolicy(Array.isArray(g.serials) && new Set(g.serials).size===g.serials.length &&
    g.serials.every(s=>typeof s==='string' && /^(?:[0-9A-F]{2}){8,20}$/.test(s)))
  const terms=quote(g.serials.length,g.features)
  requirePolicy(terms.maxMicro<=3000000 && isDeepStrictEqual(g.terms,terms))
  // Reviewers must bind the actual vendor/operational evidence to the signed release.
  // Hashes identify reviewed documents. They cannot establish vendor rights on their own.
  const required=['hostsAndInvites','routeDisplay','privacy','amapRateAndQps','amapHardStop',
    ...Object.keys(g.features).filter(k=>g.features[k])]
  fields(g.proofs,required)
  requirePolicy(Object.values(g.proofs).every(digest) && digest(g.secretsSha256))
  return freeze(g)
}

export function verifySecrets(raw,grant) {
  requirePolicy(sha256(raw)===grant.secretsSha256)
  return checkKeys(canonical(raw),grant.features.model,false)
}

export function checkKeys(s,model,map) {
  fields(s,['amapWebKey','edge','meterKey',...(model?['deepseekKey']:[]),...(map?['amapJsKey','amapSecurityCode']:[])])
  requirePolicy(digest(s.edge) && digest(s.meterKey) && typeof s.amapWebKey==='string' &&
    /^[A-Za-z0-9_-]{16,128}$/.test(s.amapWebKey) &&
    (!model || typeof s.deepseekKey==='string' && /^sk-[A-Za-z0-9_-]{16,125}$/.test(s.deepseekKey)) &&
    (!map || [s.amapJsKey,s.amapSecurityCode].every(k=>typeof k==='string' && /^[A-Za-z0-9_-]{16,128}$/.test(k))) &&
    new Set(Object.values(s)).size===Object.keys(s).length)
  return freeze(s)
}

export function validEdge(req,grant,edge,map=false) {
  const {headers:h,headersDistinct:d}=req
  const token=h['x-cw-edge']
  return req.socket.remoteAddress==='127.0.0.1' &&
    ['host','x-forwarded-proto','x-cw-edge','x-cw-invite'].every(k=>d[k]?.length===1) &&
    h.host===(map?grant.mapOrigin:grant.origin).slice(8) && h['x-forwarded-proto']==='https' &&
    grant.serials.includes(h['x-cw-invite']) && typeof token==='string' && /^[0-9a-f]{64}$/.test(token) &&
    timingSafeEqual(Buffer.from(token),Buffer.from(edge))
}
