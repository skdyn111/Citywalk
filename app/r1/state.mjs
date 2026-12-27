export const active=j=>['CONFIRMED','WALKING','ARRIVED'].includes(j?.state)
export const ending=d=>d.endMode==='return'?'回到起点':d.endMode==='fixed'?'到'+d.end:d.endMode==='nearby'?'就近地铁站':'就地结束'
export function stamp(seconds){
 if(!Number.isFinite(seconds))return '待核验'
 const n=Math.floor(seconds/60)
 return (n>=1440?'次日 ':'')+String(Math.floor(n/60)%24).padStart(2,'0')+':'+String(n%60).padStart(2,'0')
}
export function isChecked(r,demo=true){
 return r?.checked===true && r.feasible===true && r.simulated===demo && r.validation===(demo?'mock_checked':'amap_checked')&&
  r.legs?.length>0 && r.legs.length===r.timeline?.length-1 && r.stops?.length>0 &&
  r.legs.every((leg,i)=>leg.from===r.timeline[i].id && leg.to===r.timeline[i+1].id &&
    Array.isArray(leg.path)&&leg.path.length>1&&leg.path.every(pt=>pt.length===2&&pt.every(Number.isFinite)))
}
export function carry(groups,previous={}){
 const result={}
 for(const g of groups){
  const before=previous.groups?.find(b=>b.key===g.key&&b.query===g.query)
  const prev=before?.options.find(p=>p.id===previous.picks?.[g.key])
  const allowed=g.options.filter(p=>p.admitted)
  const match=prev&&allowed.filter(p=>p.id===prev.id||(p.name===prev.name&&Number.isFinite(p.lng)&&p.lng===prev.lng&&p.lat===prev.lat))
  if(match?.length===1)result[g.key]=match[0].id
  else if(!prev&&allowed.length===1&&!g.ambiguous&&g.defaultId===allowed[0].id&&!allowed[0].relation&&allowed[0].matchConfidence!=='possible')result[g.key]=allowed[0].id
 }
 return result
}
export const cleanDraft=d=>({...structuredClone(d),start:d.start.trim(),end:d.endMode==='fixed'?d.end.trim():d.endMode==='nearby'?'地铁站':''})
export const sameRef=(a,b)=>!!a&&a.bid===b?.bid&&a.revision===b.revision
// The form previews today's rule. Route scores and stop evidence come from the server.
export function walkRule(criteria,requiredKeys){
 const scored=criteria.filter(c=>c.weight!=null)
 const highest=Math.max(0,...scored.map(c=>c.weight))
 const selected=scored.filter(c=>requiredKeys?requiredKeys.includes(c.key):c.weight===highest)
 return {
  requiredKeys:selected.map(c=>c.key),required:selected.map(c=>c.label),
  minimum:Math.max(selected.length,criteria.length>=3?2:1),
  pending:criteria.length-scored.length
 }
}
export function canReuseWalk(flow,draft,ref){
 if(draft.mode!=='quick'||!sameRef(ref,flow.ref)||!(ref.expires>Date.now())||
    !flow.snapshot||flow.located||flow.originChanged||!(flow.routes?.length||flow.reopen))return false
 const before=JSON.parse(flow.snapshot)
 return !!before.preference&&before.mode==='quick'&&before.start===draft.start.trim()&&
  before.date===draft.date&&before.minutes===draft.minutes&&before.transport===draft.transport
}
export const preferenceGap=(code,issue)=>['INSUFFICIENT','NO_SOLUTION'].includes(code)&&
 (!issue?.field||issue.field==='preference')
export function removeWalkIssue({diy,stops},index){
 if(!diy?.coverageByStop)return ''
 if(stops.length<=2)return '至少保留 2 个独立看点，可调整本站停留时间。'
 const left=new Set(diy.coverageByStop.flatMap((s,i)=>i===index?[]:s.matched))
 const missing=diy.required.filter(label=>!left.has(label))
 if(missing.length)return '移除本站会缺少必选兴趣 · '+missing.join('、')
 return left.size<diy.minimum?'移除后不满足至少覆盖 '+diy.minimum+' 项兴趣的要求。':''
}
export const visit=v=>({pass:'途经',outside:'外观',inside:'入内',enter:'入内',entry:'入内'})[v]||'停留'
export function locks(draft,old){
 if(!old?.snapshot)return {}
 const before=JSON.parse(old.snapshot)
 return Object.fromEntries(Object.entries(old.activityChoices||{}).filter(([id])=>{
  const a=before.activities.find(x=>x.id===id)
  return a?.type==='category'&&draft.activities.some(b=>b.id===id&&b.type===a.type&&b.place===a.place&&b.searchScope===a.searchScope)
 }))
}
