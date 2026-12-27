// Sample a checked walking polyline when available. Search bounds and ranking
// distances never become itinerary legs or feasibility evidence.
import {pointDistanceMeters as distance} from './protocol.mjs'
import {asMin,deadline,check} from './validate.mjs'
import {categoryFor,matchesCategory} from './categories.mjs'
import {publicPoint,describe} from './reference.mjs'
import {inBeijing} from './place-intent.mjs'
import {indoorWindows} from './planner.mjs'
import {affinity,diversityBonus,diyFeatures} from './preference.mjs'
import {knowledgeMatch,rankDistance} from './guide-evidence.mjs'

function sample(path,fraction){
 const points=path.map(([lng,lat])=>({lng,lat}))
 const lengths=points.slice(1).map((p,i)=>distance(p,points[i]))
 let target=lengths.reduce((sum,d)=>sum+d,0)*fraction
 for(const [i,length] of lengths.entries()){
  if(length>0&&target<=length){
   const a=points[i],b=points[i+1],t=target/length
   return {lng:a.lng+(b.lng-a.lng)*t,lat:a.lat+(b.lat-a.lat)*t,coordinate_system:'GCJ-02'}
  }
  target-=length
 }
 return {...points.at(-1),coordinate_system:'GCJ-02'}
}

const along=a=>a.type==='category'&&(!a.searchScope||a.searchScope==='along_route')
export const needsCorridor=d=>d.endMode==='fixed'&&d.activities.some(along)&&
 !(d.orderPolicy==='fixed'&&d.activities.some(a=>a.type!=='category'&&a.place))

// Use only named stops confirmed in this draft. The interpolation is a search
// centre, never a route, an admission boundary or a substitute for walking.
function neighbours(d,a,origin,end,points){
 if(d.orderPolicy!=='fixed'||!along(a)||!points)return
 const index=d.activities.indexOf(a)
 const named=s=>s.type!=='category'&&points.has(s.place)
 const left=d.activities.findLastIndex((s,i)=>i<index&&named(s))
 const right=d.activities.findIndex((s,i)=>i>index&&named(s))
 if(left<0&&right<0)return
 const from=left<0?origin:points.get(d.activities[left].place)
 const to=right<0?end:points.get(d.activities[right].place)
 if(!to)return {from,centre:from}
 const stops=d.activities.slice(left+1,right<0?d.activities.length:right).filter(along)
 const f=(stops.indexOf(a)+1)/(stops.length+1)
 return {from,to,centre:{lng:from.lng+(to.lng-from.lng)*f,lat:from.lat+(to.lat-from.lat)*f,coordinate_system:'GCJ-02'}}
}

export function searchPlan(d,origin,end,base,points){
 const activities=d.activities.filter(a=>a.type==='category')
 const stops=d.activities.reduce((sum,a)=>sum+(a.required?a.stay:0),0)
 const freeMinutes=Math.max(0,deadline(d)-asMin(d.depart)-stops-1.5)
 // Scale search only. No assumed pace participates in a feasibility decision.
 const range=Math.min(d.maxWalk??Infinity,freeMinutes*70)
 const stretch=base?Math.max(0,range-base.meters):range
 const width=base?Math.min(1500,Math.max(400,stretch*0.5+base.meters*0.22)):Math.min(1200,range/(end?2:1))
 const radius=Math.max(100,Math.floor(width))
 const requests=[]
 for(const a of activities){
  const segment=neighbours(d,a,origin,end,points)
  const onBase=!segment&&d.endMode==='fixed'&&along(a)
  const fraction=(d.activities.indexOf(a)+1)/(d.activities.length+1)
  const position=f=>base?sample(base.path,f):f<=0.5?origin:end
  // Without a fixed endpoint a search after a named visit belongs near
  // that visit. Explicit start-area requests retain their original anchor.
  const previous=d.endMode==='nearby'&&a.searchScope!=='near_start'?
    d.activities.slice(0,d.activities.indexOf(a)).findLast(s=>s.type!=='category'&&s.place):null
  const centre=segment?.centre??(onBase?position(fraction):points?.get(previous?.place)??(a.searchScope==='near_end'?end:origin)??origin)
  const query={a,centre,radius:onBase||segment?.to?radius:Math.min(900,radius),path:onBase?base?.path:null,draft:d,
    from:segment?.from??(onBase?origin:centre),to:segment?.to??(onBase?end:null)}
  requests.push(query)
  // Stable centres across edits, even when few calls remain. An unusable
  // direct path only permits searches around the two confirmed endpoints.
  const alternate=categoryFor(a.place)?.alternates?.[0]
  if(onBase&&(!base||base.meters>radius*1.3)){
   requests.push({...query,centre:position(fraction<=0.5?0.75:0.25),second:true,alternate:!!alternate})
  }else if(alternate){
   // Expand an empty along-route search only within its original walk
   // allowance. Explicit near-start / near-end requests retain locality.
   requests.push({...query,radius:along(a)?radius:query.radius,second:true,alternate:true,onlyIfEmpty:true})
  }
 }
 // Complete one page per activity before considering spare lookups.
 return requests.sort((a,b)=>Number(!!a.second)-Number(!!b.second)||Number(b.a.required)-Number(a.a.required))
}

const duplicate=(a,b)=>a.poi_id&&b.poi_id&&a.poi_id===b.poi_id||distance(a,b)<=2||
 a.name===b.name&&distance(a,b)<50
function inCorridor(p,path,meters){
 const xScale=Math.cos(p.lat*Math.PI/180)
 for(let i=1;i<path.length;i++){
  const [x,y]=path[i-1],dx=path[i][0]-x,dy=path[i][1]-y
  const dot=(p.lng-x)*dx*xScale*xScale+(p.lat-y)*dy
  const fraction=Math.max(0,Math.min(1,dot/((dx*xScale)**2+dy**2||1)))
  if(distance(p,{lng:x+dx*fraction,lat:y+dy*fraction})<=meters)return true
 }
 return false
}
// Seconds in Beijing local time. For hard rejection assume zero walking and
// only compulsory stays whose order is fixed. Estimating travel may influence
// priority, never whether an otherwise valid stop is allowed.
function windowBounds(d,a){
 const depart=asMin(d.depart)*60
 let earliest=depart,latest=Math.min(deadline(d)*60,depart+86400)-90
 if(d.orderPolicy==='fixed'){
  const i=d.activities.findIndex(x=>x.id===a.id)
  for(const prior of d.activities.slice(0,i)){
   if(prior.required)earliest=Math.max(earliest,asMin(prior.from)*60)+prior.stay*60
  }
  for(const later of d.activities.slice(i+1).reverse()){
   if(later.required)latest=Math.min(latest,(asMin(later.to)??Infinity)*60)-later.stay*60
  }
 }
 return {start:Math.max(earliest,asMin(a.from)*60),end:Math.min(latest,(asMin(a.to)??Infinity)*60)}
}
function fits(w,start,end,stay){
 const begin=Math.max(start,w.start)
 return begin<w.close&&begin<=w.last&&begin+stay*60<=Math.min(w.close,end)
}
function possible(p,d,a){
 if(!d||a.visit!=='inside')return true
 if(p.closedToday&&p.openDate===d.date)return false
 const spans=indoorWindows(p,d)
 if(!spans)return true
 const {start,end}=windowBounds(d,a)
 return spans.some(w=>fits(w,start,end,a.stay))
}
export function collect({a,centre,radius,path,draft},rows,list,anchors,date,source){
 for(const p of rows){
  if(!publicPoint(p)||!inBeijing(p)||!matchesCategory(a.place,p)||distance(centre,p)>radius||
    path&&!inCorridor(p,path,Math.min(radius,700))||
    !describe(p,a.visit,date,source).admitted||!possible(p,draft,a)||
    anchors.some(q=>duplicate(p,q))||list.some(q=>duplicate(p,q)))continue
  list.push(p)
 }
}

// As for the bounded search radius, 70 m/min is a ranking hint only. The
// checked timetable is always recomputed from real directed walking legs.
const hintSeconds=meters=>meters*60/70
function visitHint(p,d,a,arrival){
 const {start,end}=windowBounds(d,a)
 const begin=Math.max(start,arrival)
 const spans=a.visit==='inside'?indoorWindows(p,d):null
 const slot=spans?.find(w=>fits(w,begin,end,a.stay))
 const priority=!spans?0:slot&&slot.start<=begin?1:-1
 return {priority,finish:Math.max(begin,slot?.start??0)+a.stay*60}
}
// These candidates have already passed the category and corridor filters.
// The strongest applicable source may break a tie, irrespective of card count.
function evidence(p,category,preference){
 return Number(!!knowledgeMatch(p,{category,preference},diyFeatures(p)))
}
export function shortlist(list,origin,end,centre,d,a,limit=3,preference=null){
 const proximity=p=>distance(origin,p)+(end?distance(p,end):0)+(centre?0.25*distance(p,centre):0)
 const ranked=list.filter(p=>possible(p,d,a)).map(p=>({
  p,proximity:proximity(p),match:preference?affinity(preference,{...p,visit:a?.visit}):0,
  evidence:evidence({...p,visit:a?.visit},a?.place,preference),
  priority:d?visitHint(p,d,a,asMin(d.depart)*60+hintSeconds(distance(origin,p))).priority:0
 }))
 return ranked.sort((x,y)=>y.priority-x.priority||y.match-x.match||
   rankDistance(x.proximity,x.evidence)-rankDistance(y.proximity,y.evidence)||y.evidence-x.evidence||
   Number(y.p.hasEntrance)-Number(x.p.hasEntrance)).slice(0,limit).map(r=>r.p)
}

function* permutations(list){
 if(list.length<=1){yield list;return}
 for(const a of list)for(const rest of permutations(list.filter(b=>b!==a)))yield [a,...rest]
}

// One to three places per category and at most four activities. Keep each
// immutable activity id, even when a flexible order is optimized or an option
// omitted. A mandatory activity is never silently removed.
export function combinations(d,points,choiceSets,preference=null){
 let rows=[[]]
 for(const a of d.activities){
  const available=choiceSets.get(a.id)??[]
  check(!a.required||available.length,'CATEGORY_MISSING','在本次搜索范围内未找到合适的'+a.place+'。可调整范围、增加时长，或指定具体地点。',422,
    {field:'place',activityId:a.id,fixes:['调整这项活动的查找范围。','改填具体地点名称。']})
  const next=[]
  for(const row of rows){
   if(!a.required)next.push(row)
   for(const p of available){
    if(row.some(b=>duplicate(points.get(b.place),p)))continue
    next.push([...row,{...a,place:p.id}])
   }
  }
  rows=next
 }
 const origin=points.get(d.start),end=d.endMode==='fixed'?points.get(d.end):d.endMode==='return'?origin:null
 const orders=[]
 const categories=new Map(d.activities.filter(a=>a.type==='category').map(a=>[a.id,a.place]))
 for(const row of rows){
  if(!row.length)continue
  const omitted=d.activities.filter(a=>!row.some(b=>a.id===b.id)).map(a=>a.place)
  for(const order of d.orderPolicy==='flexible'?permutations(row):[row]){
   const chain=[origin,...order.map(a=>points.get(a.place)),...(end?[end]:[])]
   const chord=chain.slice(1).reduce((sum,p,i)=>sum+distance(chain[i],p),0)
   let time=asMin(d.depart)*60,priority=0
   for(const [i,a] of order.entries()){
    const visit=visitHint(chain[i+1],d,a,time+hintSeconds(distance(chain[i],chain[i+1])))
    if(a.type==='category')priority+=visit.priority
    time=visit.finish
   }
   const reason=(d.orderPolicy==='flexible'?'按地点分布安排先后。':'保留指定顺序。')+
     (omitted.length?'未安排可选项 '+omitted.join('、')+'。':'保留全部活动。')
   const candidate={order,omitted,chord,priority,reason,title:'步行行程'}
   const choices=order.filter(a=>a.type==='category').map(a=>({...points.get(a.place),visit:a.visit,category:categories.get(a.id)}))
   candidate.evidence=Math.max(0,...choices.map(p=>evidence(p,p.category,preference)))
   if(preference){
    const interests=new Set(choices.flatMap(diyFeatures))
    const match=preference.criteria.reduce((sum,c)=>sum+(interests.has(c.key)?c.weight:0),0)
    candidate.match=360*match+diversityBonus(preference,choices)
   }
   orders.push(candidate)
  }
 }
 check(orders.length,'NO_SOLUTION','未找到相互独立的活动地点。可更换活动或指定具体地点。',422)
 orders.sort((a,b)=>a.omitted.length-b.omitted.length||b.priority-a.priority||(b.match??0)-(a.match??0)||
  rankDistance(a.chord,a.evidence)-rankDistance(b.chord,b.evidence)||b.evidence-a.evidence)
 // Keep representatives with fewer optional stops even where many flexible
 // orders have a higher priority. No untested route is presented as feasible.
 const selected=[]
 for(const n of new Set(orders.map(a=>a.omitted.length))){
  const pool=orders.filter(a=>a.omitted.length===n)
  // Include distinct places even if the closest dozen combinations all
  // use the same first stop. Retain the compactness order within this pool.
  const seen=new Set(),diverse=new Set()
  for(const row of pool){
   if(row.order.some(a=>!seen.has(a.place))){
    diverse.add(row)
    for(const a of row.order)seen.add(a.place)
   }
  }
  for(const row of pool){
   if(diverse.size>=12)break
   diverse.add(row)
  }
  selected.push(...pool.filter(row=>diverse.has(row)).slice(0,12))
 }
 return selected
}
