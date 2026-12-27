import {quickProfile,TRANSIT_HINT_METERS} from './client.mjs'
import {coverage,diyFeatures,interestTypes,requiredKeys,diversePool} from './preference.mjs'
import {guideHints,guideKeyword} from './knowledge.mjs'
import {pointDistanceMeters} from './protocol.mjs'

// Requests use public, literal catalogue terms only. A term is a way of
// looking for a POI, never evidence that the requested interest is present.
const terms={
  historic:['故居','古迹'],modern:['大剧院','电视塔'],street:['胡同','步行街'],
  garden:['公园','花园'],water:['滨河','湿地'],market:['菜市场','市集'],
  photo:['观景台','观景点'],art:['美术馆','画廊'],industrial:['工业遗址','工业博物馆'],
  bookstore:['独立书店','独立书屋'],commerce:['购物中心','商业街'],food:['咖啡','小吃']
}
const related=[['garden','water','photo'],['street','commerce','market'],['historic','art','modern']]
const pageSize=25,maxPages=3
export function newRequirements(before,after){
  if(!before?.id||before.id!==after?.id||before.version!==after.version)return false
  const prior=requiredKeys(before),next=requiredKeys(after)
  return prior.length!==next.length||next.some(key=>!prior.includes(key))
}

// Reserve one slot for the origin. Preserve a witness of rare interests
// before trimming the ranked tail. The original pages remain in memory.
export function boundedDiySites(sites,preference){
  if(sites.length<=99)return sites
  return [...new Set([...diversePool(sites,preference),...sites])].slice(0,99)
}
// Broad shopping and dining codes can fill a page with unrelated nearby
// businesses. Start these two interests with a term from the same allow-list.
const directed=key=>key==='food'||key==='bookstore'

// One projection for the planner and the live adapter. Never spread input
// fields onto a request. Keyword-only lookups do not support distance order.
export function diyParameters(query,minutes,transport='walk'){
  const profile=quickProfile(minutes,transport)
  if(!profile||!query||Object.getPrototypeOf(query)!==Object.prototype||
    !Object.keys(query).every(k=>['interests','keyword','page','category'].includes(k)))return null
  const {interests,category,page=1}=query
  const types=interestTypes(interests)
  if(!types||new Set(interests).size!==interests.length||
    !Number.isInteger(page)||page<1||page>maxPages)return null
  const targeted=interests.length===1&&directed(interests[0])
  if(category!==undefined&&(!targeted||category!==true||query.keyword!==undefined))return null
  const keyword=targeted&&!category&&page===1&&query.keyword===undefined?
    terms[interests[0]][0]:query.keyword
  if(keyword!==undefined&&(interests.length!==1||page!==1||
    !terms[interests[0]]?.includes(keyword)&&!guideKeyword(interests[0],keyword)))return null
  return {
    ...(keyword?{keywords:keyword,sortrule:'weight'}:{types:types.split('|').sort().join('|'),sortrule:'distance'}),
    radius:String(profile.searchRadius),page_num:String(page),page_size:String(pageSize),show_fields:'navi,business'
  }
}

export function diyRequestKey(center,{radius,types,keywords,page_num,sortrule}){
  return JSON.stringify([center.lng.toFixed(6),center.lat.toFixed(6),radius,types,keywords,page_num,sortrule])
}

// Only advance the same distance-sorted query after a productive full page.
// A repeated hit, a filtered-out candidate and an unrelated POI do not help.
const identity=p=>p.poi_id||p.id
function followup(pages,key,sites,origin,profile){
  const ids=new Set(sites.filter(p=>diyFeatures(p).includes(key)).map(identity).filter(Boolean))
  const seen=new Set()
  for(const {center,query,rows,rawCount,maxDistance,params} of pages){
    const fresh=rows.some(p=>ids.has(identity(p))&&!seen.has(identity(p)))
    for(const row of rows)seen.add(identity(row))
    if(!fresh||!query.interests.includes(key)||params.sortrule!=='distance'||
      +params.radius!==profile.searchRadius||(rawCount??rows.rawCount??rows.length)!==pageSize)continue
    const farthest=maxDistance??rows.maxDistance??Math.max(...rows.map(p=>pointDistanceMeters(center,p)))
    const reach=Math.min(profile.searchRadius,profile.candidateRadius+pointDistanceMeters(origin,center))
    if(farthest<reach)return {center,query:{...query,page:+params.page_num+1}}
  }
}

// Spend the first slot on a provider category or user-selected purpose.
// A local name is eligible only as a supplemental query for this interest.
export function guideQueries(points,key,history){
  const general={interests:[key]}
  const specific=guideHints(points,key).map(keyword=>({interests:[key],keyword}))
  return [general,...specific]
}

export function nextDiyQuery({preference,origin,minutes,transport='walk',pages=[],sites=[],remaining,viable,supplement=false,priority=[]}){
  const profile=quickProfile(minutes,transport)
  if(supplement&&viable)return null
  const budget=Math.min(maxPages+(supplement?2:0)-pages.length,remaining)
  if(!profile||!(budget>=1))return null
  const history=pages.map(({center=origin,minutes:duration=minutes,...page})=>({
    ...page,center,params:diyParameters(page.query,duration,page.transport??transport)
  })).filter(p=>p.params)
  const sent=new Set(history.map(p=>diyRequestKey(p.center,p.params)))
  const tried=key=>history.some(p=>p.query.interests.includes(key)&&+p.params.radius===profile.searchRadius)
  const novel=({center,query})=>{
    const params=diyParameters(query,minutes,transport)
    return params&&(!sent.size||!sent.has(diyRequestKey(center,params)))
  }
  const {required,missingRequired,matched,ok}=coverage(preference,sites)
  const keys=preference.criteria.toSorted((a,b)=>b.weight-a.weight).map(d=>d.key)
  const missing=keys.filter(key=>!matched.includes(key))
  if(viable&&!missing.length)return null
  const untriedFirst=(a,b)=>Number(tried(a))-Number(tried(b))||Number(priority.includes(b))-Number(priority.includes(a))
  const primary=keys.find(key=>required.includes(key)&&matched.includes(key))
  const core=sites.filter(p=>diyFeatures(p).includes(primary))
    .sort((a,b)=>pointDistanceMeters(origin,a)-pointDistanceMeters(origin,b))[0]
  const repair=!viable&&ok&&sites.length>=2&&core
  // Recentring a short-hop transit search on its nearest stop will usually
  // return the same cluster. Try a new page or term first if available.
  const localOnly=transport==='transit'&&sites.every(p=>pointDistanceMeters(origin,p)<TRANSIT_HINT_METERS)
  // Honour all unsearched mandatory interests before revisiting one. If
  // each theme exists but the stops do not fit together, seek a closer
  // partner for the core stop instead of shopping for an optional theme.
  const targets=missingRequired.length?keys.filter(k=>missingRequired.includes(k)).sort(untriedFirst):
    ok&&sites.length<2?[...keys.filter(k=>matched.includes(k)),...missing]:
    repair?[...keys.filter(k=>k!==primary&&matched.includes(k)),...missing,primary]:
    viable?missing:[...missing,...keys.filter(k=>matched.includes(k))]
  for(const key of targets){
    const interests=[key]
    const pending=keys.filter(k=>!tried(k)&&!matched.includes(k))
    if(!tried(key)&&pending.length>budget){
      const family=related.find(group=>group.includes(key))
      const partners=pending.filter(k=>k!==key&&family?.includes(k)&&
        (!missingRequired.length||missingRequired.includes(k)||missingRequired.length<=budget))
      interests.push(...partners.slice(0,pending.length-budget))
    }
    const suggestions=[]
    if(repair&&!localOnly)suggestions.push({center:core,query:{interests:[key]}})
    if(interests.length>1)suggestions.push({center:origin,query:{interests}})
    for(const query of guideQueries([origin,...sites],key,history))suggestions.push({center:origin,query})
    // Try the second narrow synonym before broad retail. For food, keep
    // dining as the immediate fallback. Neither query proves a feature.
    const alternatives=(terms[key]??[]).slice(directed(key)?1:0)
      .map(keyword=>({center:origin,query:{interests:[key],keyword}}))
    if(key==='bookstore')suggestions.push(...alternatives)
    if(directed(key))suggestions.push({center:origin,query:{interests:[key],category:true}})
    // A successor has a fresh provider. Only its own full pages can
    // authorise pagination, while deduplication spans both sets of pages.
    const next=followup(supplement?history.slice(maxPages):history,key,sites,origin,profile)
    if(next)suggestions.push(next)
    if(key!=='bookstore')suggestions.push(...alternatives)
    if(repair&&localOnly)suggestions.push({center:core,query:{interests:[key]}})
    const request=suggestions.find(novel)
    if(request)return request
  }
  return null
}
