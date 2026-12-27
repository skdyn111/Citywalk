import {INTERESTS} from './interests.mjs'
import {diyFeatures,guideEvidence} from './preference.mjs'
import {rankDistance} from './guide-evidence.mjs'

const vocabulary=new Set(INTERESTS.map(i=>i.key))

// C is the public reward. Q counts only the selected topics that a guide
// specifically supports. D counts the other, independently supported themes.
export function diyRank(preference,points,history){
  const selected=new Set(preference.criteria.map(c=>c.key))
  const verified=new Map(),themes=new Set()
  for(const p of points){
    for(const key of diyFeatures(p)){
      if(!vocabulary.has(key))continue
      themes.add(key)
      verified.set(key,Math.max(verified.get(key)??0,guideEvidence(p,key)))
    }
  }
  const total=preference.criteria.reduce((sum,c)=>sum+c.weight,0)
  const q=preference.criteria.reduce((sum,c)=>sum+(verified.get(c.key)??0)*c.weight,0)/total
  const d=[...themes].filter(key=>!selected.has(key)).length
  const h=points.reduce((sum,p)=>sum+(history.get(p.id)??0),0)/points.length
  return {novelty:preference.novelty,q,d,h,themes:[...themes]}
}

export function compareDiy(a,b,verified){
  const x=a.rank,y=b.rank
  const quality=y.q-x.q,diversity=y.d-x.d
  const left=verified?.get(a),right=verified?.get(b)
  const time=v=>(v.travel??v.walk)+v.wait
  // Compare known schedules as measured. The bounded distance preference
  // is used only to prioritise unverified alternatives for real routing.
  const travel=left&&right?time(left)-time(right):
    rankDistance(a.proximity,x.q)-rankDistance(b.proximity,y.q)
  const transit=left&&right?0:Number(!!b.transitHint)-Number(!!a.transitHint)
  return transit||b.reward-a.reward||(x.novelty==='explore'?diversity:0)||travel||quality||
    (x.novelty==='balanced'?diversity:0)||y.h-x.h||a.order.length-b.order.length
}

const cards=[
  ['interest','兴趣优先','已覆盖本次必选兴趣，优先满足你设置的兴趣权重。'],
  ['explore','探索优先','保留必选兴趣，在同等覆盖下优先更换看点。'],
  ['explore2','换个视角','保留必选兴趣，在同等覆盖下优先选择不同的体验。']
]
const places=c=>c.order.map(a=>a.place)
const identity=c=>JSON.stringify(places(c).sort())

// The engine passes its currently eligible list in verification order.
// Compare actual T only among known results, leaving unverified slots in
// place so mixed comparisons cannot introduce a non-transitive ordering.
export function chooseDiyOptions(options,verified){
  const ranked=options.slice()
  if(verified?.size>1){
    const checked=ranked.filter(c=>verified.has(c)).sort((a,b)=>compareDiy(a,b,verified))
    let i=0
    for(const [index,c] of ranked.entries())if(verified.has(c))ranked[index]=checked[i++]
  }
  const seen=new Set(),chosen=[]
  while(chosen.length<3){
    const keys=chosen.length===2?c=>c.rank.themes:places
    const previous=new Set(chosen.flatMap(keys))
    const gain=c=>keys(c).filter(k=>!previous.has(k)).length
    const next=!chosen.length?ranked[0]:ranked.filter(c=>!seen.has(identity(c)))
      .sort((a,b)=>Number(!!b.transitHint)-Number(!!a.transitHint)||b.reward-a.reward||gain(b)-gain(a))[0]
    if(!next)break
    seen.add(identity(next))
    const [id,title,reason]=cards[chosen.length]
    chosen.push({...next,id,title,reason})
  }
  return chosen
}
