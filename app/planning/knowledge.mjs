import {lookupCards,relatedCards} from './catalogue-db.mjs'
import {gateOf,inBeijing,label,publicQuery,station} from './place-intent.mjs'

// https://mzj.beijing.gov.cn/art/2026/7/16/art_9984_692516.html
const districtCode={
  东城区:'110101',西城区:'110102',朝阳区:'110105',丰台区:'110106',
  石景山区:'110107',海淀区:'110108',门头沟区:'110109',房山区:'110111',
  通州区:'110112',顺义区:'110113',昌平区:'110114',大兴区:'110115',
  怀柔区:'110116',平谷区:'110117',密云区:'110118',延庆区:'110119'
}
const canonical=name=>name.normalize('NFKC').replace(/\s/g,'').replace(/^北京市?/,'').toLowerCase()
const areas=card=>card.districts??[card.district]
const unique=rows=>rows.length===1?rows[0]:undefined
// Intern successful catalogue rows only. Never retain submitted searches,
// addresses, provider identifiers or real-time location in a shared cache.
const catalogueRows=new Map()
function stable(card){
  if(!card)return
  if(!catalogueRows.has(card.id)){
    if(catalogueRows.size>=128)catalogueRows.delete(catalogueRows.keys().next().value)
    catalogueRows.set(card.id,card)
  }
  return catalogueRows.get(card.id)
}
function district(p){
  const area=p.adname||Object.keys(districtCode).find(k=>districtCode[k]===String(p.adcode))
  if(!area||!Object.hasOwn(districtCode,area)||p.adcode&&String(p.adcode)!==districtCode[area])return
  if(inBeijing({...p,adname:area}))return area
}
export function inDistrict(records,p){
  const area=district(p)
  if(area)return unique(records.filter(c=>areas(c).includes(area)))
}
// This contextual note has no scoring fields, provider identifiers or address.
export function streetContext(address,area){
  if(typeof address!=='string'||!Object.hasOwn(districtCode,area))return
  const street=address.normalize('NFKC').trim().replace(/^北京市/,'').replace(new RegExp('^'+area),'')
    .match(/^([\u3400-\u9fff]{2,16}(?:大街|斜街|胡同|街|巷|路))(?=$|\d+号)/)?.[1]
  if(!street)return
  const card=unique(lookupCards(street).filter(c=>c.kind==='line'&&c.names[0]===street&&areas(c).includes(area)))
  if(card)return {name:street,intro:card.intro,history:card.history,source:card.source}
}

const tenant=/餐饮|小吃|咖啡|餐厅|饭馆|酒楼|店|商户|商铺|门市|超市|零售|经营部|宾馆|住宿|停车|售票|卫生间|医院|培训|学校|公司|药房|物业|住宅|办公|管理处|服务中心|便利设施/
export const tenantType=type=>tenant.test(String(type??'').replace(/^商务住宅[;|](?=[^;|]*(?:园区|产业园|工业园|艺术区))/,''))
function compatibleType(card,{type='',typecode:code,poi_id}){
  if(tenantType(type)||/公交|地铁|火车站/.test(type)||poi_id&&!code)return false
  if(card.mall)return (!code||/^0601\d{2}$/.test(code))&&(!type||/购物中心|购物广场|商场/.test(type))
  if(/^06100[01]$/.test(code))return card.kind==='line'&&card.tags.includes('commerce')&&/特色商业街|步行街/.test(type)
  if(/购物|商场/.test(type))return false
  if(card.gallery&&/^08\d{4}$/.test(code))return /画廊|展览|艺术|文化场馆|美术馆/.test(type)
  if(card.campus&&/^12\d{4}$/.test(code))return /园区|产业园|工业园|艺术区/.test(type)
  return !code||/^(?:11|14|19|99)\d{4}$/.test(code)
}
function plausible(p){
  return typeof p?.name==='string'&&p.name.trim()&&!p.simulated&&!p.mock&&!p.cluster&&!p.closed&&!p.inaccessible&&
    (!p.kind||['culture','leisure'].includes(p.kind))
}

// Resolve an exact name to a single compatible record. An explicit venue
// gate is allowed only when the catalogue links gates to that venue.
export function localStory(p){
  if(!plausible(p))return
  const name=canonical(p.name)
  if(/地铁|公交|站$/.test(name))return
  if(!p.adname&&!p.adcode)return
  if(/^\d+$/.test(name)&&!/(?:艺术区|园区|风景名胜|产业园|艺术园|文化创意)/.test(p.type))return
  const exact=lookupCards(name)
  const site=name.replace(/-?(?:[东南西北]{1,2}|正|大)门$|\([东南西北]{1,2}门\)$/,'')
  const cards=exact.length||site===name?exact:lookupCards(site).filter(c=>c.gates)
  return stable(inDistrict(cards.filter(card=>{
    if(!compatibleType(card,p))return false
    if(card.shortNameContext&&name===canonical(card.shortName))
      return typeof p.address==='string'&&card.shortNameContext.some(k=>canonical(p.address).includes(canonical(k)))
    return true
  }),p))
}

// Only reviewed, unambiguous canonical names may become provider keywords.
// A street's food angle never supplies the name of a restaurant.
export function guideKeyword(key,term){
  if(key==='food'||typeof term!=='string'||term.length>40||!publicQuery(term))return false
  const card=unique(lookupCards(term))
  return !!(card?.source?.url&&card.names[0]===term&&card.tags.includes(key))
}
function searchAnchor(p){
  const story=localStory(p)
  if(story)return story.names[0]
  if(!plausible(p)||tenantType(p.type))return
  const area=district(p)
  if(!area)return
  // A selected campus gate can guide a nearby lookup without becoming
  // evidence for a visit to the campus or for any of its tenants.
  if(!/^(?:05|06|15)/.test(p.typecode)&&!/公交|地铁|火车站/.test(p.type)){
    const suffix=gateOf(p.name)
    const key=suffix?label(p.name).slice(0,-suffix.length):p.name
    const campus=inDistrict(lookupCards(key).filter(c=>c.campus&&(!suffix||c.gates)&&c.names.some(n=>canonical(n)===canonical(key))),p)
    if(campus)return campus.names[0]
  }
  const stop=station(label(p.name))
  if(!stop?.[2].startsWith('地铁')&&!/^1505/.test(p.typecode))return
  if(p.typecode&&!/^(1505|99)\d{4}$/.test(p.typecode))return
  // The station on Di'anmen Outer Street can be on the Dongcheng side.
  // https://jtw.beijing.gov.cn/xxgk/dtxx/201312/t20131225_336550.html
  // This is a search hint only, never permission to attach a site card.
  const name=canonical(stop?.[1]??p.name)
  const candidates=lookupCards(name)
  if(candidates.length&&!inDistrict(candidates,p)&&
    !(name==='什刹海'&&area==='东城区'))return
  return name
}
export function guideHints(points,key){
  if(key==='food')return []
  const known=new Set(points.map(searchAnchor).filter(Boolean)),result=new Set()
  for(const anchor of known)for(const card of relatedCards(anchor,key)){
    const term=card.names[0]
    if(!known.has(term)&&guideKeyword(key,term))result.add(term)
  }
  return [...result]
}

// A site card may also describe a gate or a monument on the same grounds.
// Restrict alias searches to two names with the same explicit object type.
export function guideAlias(query){
  const card=unique(lookupCards(query))
  const name=card?.names[0]
  if(!name||!card.source?.url||card.level==='basic'||!publicQuery(name)||name.length>40||
    canonical(name)===canonical(query)||unique(lookupCards(name))?.id!==card.id)return
  const suffix=canonical(query).match(/(?:博物馆|美术馆|纪念馆|公园|胡同|大街|桥)$/)?.[0]
  if(suffix&&query.endsWith(suffix)&&name.endsWith(suffix)&&!/[()（）·-]/.test(query+name))return name
}

import {themeKey,guideThemeKey} from './interests.mjs'
import {knowledgeMatch} from './guide-evidence.mjs'
export {themeKey}
export function personalizeGuide(guide,preference,theme,keys,match){
  if(!guide?.verified||guide.simulated)return guide
  // Reading an editorial craft angle is allowed after the visit has been
  // chosen. Candidate screening still requires an independent craft label.
  if(match===undefined)match=knowledgeMatch({guide},{preference,theme:guideThemeKey(theme,guide)},keys)
  const {focus,baseReason,...plain}=guide
  const reason=baseReason??guide.reason
  if(!match)return {...plain,reason}
  return {...plain,baseReason:reason,focus:match.key,reason:match.detail}
}
