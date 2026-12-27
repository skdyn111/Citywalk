import {detail,gradePublicGuide} from '../discovery/tier.mjs'
import {categoryFor} from './categories.mjs'
import {craftEvidence,guideThemeKey,INTERESTS} from './interests.mjs'

// Only the signed catalogue and the identity-checked, unexpired public store
// attach guides to provider rows. Grade once per immutable guide, not per
// permutation. Keep neither provider queries nor locations in this cache.
const topics=new WeakMap()
function supported(guide){
  if(topics.has(guide))return topics.get(guide)
  const matches=new Map()
  topics.set(guide,matches)
  if(!Array.isArray(guide.tags)||guide.substantive===false||guide.evidenceTier==='none'||
    !gradePublicGuide(guide).substantive)return matches
  const name=guide.publicTitle??guide.names?.[0]
  for(const key of guide.tags){
    const interest=INTERESTS.find(i=>i.key===key)
    if(!interest||key==='food')continue
    const angle=guide.angles?.[key]
    // A structured park entry proves the park classification only. Present
    // a concrete fact about the park rather than the registry boilerplate.
    const park=key==='garden'&&guide.registry===key
    const proven=guide.audited&&angle&&guide.proofKeys?.includes(key)
    if(guide.discovered&&!park&&!proven)continue
    const text=park?guide.intro:angle??guide.intro
    if(!text||park&&!detail(text,name))continue
    // Historical editorial cards cite a group of sources. Attribute a
    // specific sentence only when the store has bound it to that page.
    const exact=guide.discovered&&(text===guide.intro?guide.source:guide.angleSources?.[key])
    if(guide.discovered&&(!exact||![guide.source,...guide.references??[]].some(s=>s.url===exact.url)))continue
    const {title,url,checkedAt,rights}=exact||guide.source
    matches.set(key,{key,label:interest.label,basis:guide.discovered?'公开资料':'地点导览',
      detail:text,source:{title,url,checkedAt,rights},sourceScope:exact?'fact':'card'})
  }
  return matches
}

function topical(p,key){
  const g=p.guide
  if(!g?.verified||g.simulated||p.simulated||p.mock||p.cluster||p.closed||p.inaccessible||
    p.space?.meetingOnly||p.visit==='pass'||p.visit==='unknown'||p.kind==='food'||/^05/.test(p.typecode))return
  if(p.visit==='outside'&&(key==='bookstore'||key==='art'&&g.gallery||key==='commerce'&&g.mall))return
  return supported(g).get(key)
}

// One reward per requested topic, regardless of source count or card depth.
export const guideEvidence=(p,key)=>Number(!!topical(p,key))

// A scalar keeps the sort transitive. For fully matched topics, a distance
// d can only outrank an otherwise equal unassisted one >= 5d/6, with a
// maximum advantage of 150 m. Never feed this hint into routing or timing.
export const rankDistance=(meters,quality)=>meters-Math.min(meters/6,150)*quality

const categories={
  公园:['garden'],胡同:['street'],博物馆:['historic','art','industrial','modern'],
  美术馆:['art'],文化馆:['art'],展览馆:['art','industrial'],图书馆:['modern'],
  购物中心:['commerce'],菜市场:['market'],书店:['bookstore']
}
// A category has already passed its own map predicate. An interest can
// explain a tie between two museums, never turn another building into one.
export function knowledgeMatch(p,{preference,theme,category},eligible){
  if(!p.guide?.verified)return
  if(theme==='craft'&&!craftEvidence.test(p.name+' '+(p.type??'')))return
  const keys=theme?[guideThemeKey(theme,p.guide)]:[
    ...preference?.criteria.filter(c=>c.weight>0).toSorted((a,b)=>b.weight-a.weight).map(c=>c.key)??[],
    ...categories[categoryFor(category)?.keywords]??[]
  ]
  for(const key of keys){
    if(!key||eligible&&!eligible.includes(key))continue
    const match=topical(p,key)
    if(match)return match
  }
}
