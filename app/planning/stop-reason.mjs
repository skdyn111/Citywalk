import {diyFeatures} from './preference.mjs'
import {INTERESTS} from './interests.mjs'
import {cycling} from './protocol.mjs'
import {knowledgeMatch} from './guide-evidence.mjs'

export function segmentLabel(transport,accessOnly=false){
  if(cycling(transport))return '骑行'
  if(transport==='transit')return accessOnly?'步行接驳':'公交地铁接驳'
  return '步行'
}
const topics={water:'滨水',garden:'园林',history:'历史',market:'市井',craft:'手作'}

// Build per candidate, with the selected user's intent. Never attach facts to
// the shared POI or use a nearby venue's story as evidence for a tenant.
export function stopReason({point,match,request,space,quick,preference,theme,leg}){
  const keys=diyFeatures(point)
  match??=knowledgeMatch(point,{preference,theme,category:request?.type==='category'?request.place:null},keys)
  const matches=(preference?.criteria??[]).filter(c=>keys.includes(c.key))
    .toSorted((a,b)=>b.weight-a.weight).map(c=>c.label)
  const labels=INTERESTS.filter(d=>keys.includes(d.key)).map(d=>d.label)
  const lines=[]
  if(!quick&&request){
    if(request.type==='category'){
      const scope={near_start:'起点附近',near_end:'终点附近',along_route:'沿途'}[request.searchScope]??''
      lines.push('按你的要求找'+scope+'的'+request.place)
    }else lines.push('你选定的地点')
  }
  if(space?.meetingOnly)lines.push('用这里作集合点，周边检索到多种零售业态')
  else if(matches.length)lines.push('符合你选的'+matches.slice(0,2).join('、'))
  else if(quick&&topics[theme])lines.push(topics[theme]+'主题')
  else if(quick&&labels.length)lines.push((preference?'换个角度看':'探索')+labels.slice(0,2).join('、'))
  const category=point.type?.split(/[;|]/).map(s=>s.trim()).filter(Boolean).at(-1)
  if(match)lines.push(match.detail)
  else if(!space?.meetingOnly&&category&&!lines.some(x=>x.includes(category)))lines.push('高德分类为'+category)
  if(space?.purpose)lines.push(space.purpose)
  if(leg&&Number.isFinite(leg.meters)&&Number.isFinite(leg.seconds))
    lines.push('本段'+segmentLabel(leg.transport,leg.accessOnly)+' '+Math.round(leg.meters)+' 米，约 '+Math.ceil(leg.seconds/60)+' 分钟')
  return lines.join(' · ')
}
