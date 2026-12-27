// Only exact keywords from this bid are reusable. Revalidate each result
// against the current visit, date and identity before exposing an option.
export function namedRequests(input){
  const rows=[['start','起点',input.start,'start']]
  input.activities.forEach((a,i)=>{
    if(a.type!=='category')rows.push([a.id,'活动 '+(i+1),a.place,a.visit,a.required])
  })
  if(input.endMode==='fixed')rows.push(['end','终点',input.end,'end'])
  return rows
}

export function nearbyRequests(input){
  const rows=[]
  input.activities.forEach((a,i)=>{
    if(a.type==='category'&&a.required)rows.push([a.id,'活动 '+(i+1),a.place])
  })
  if(input.endMode==='nearby')rows.push(['end','结束方式','就近地铁站'])
  return rows
}

export function pendingNames(rows,pages){
  const seen=new Set()
  return rows.filter(([, ,word])=>{
    const key=word.trim() // live/provider.text sends the trimmed keyword
    if(pages.has(key)||seen.has(key))return false
    seen.add(key)
    return true
  })
}

export function restartPossible(needed,outside,maximum){
  return ['text','around','walk'].every(k=>!needed[k]||needed[k]<=maximum[k]&&needed[k]<=(outside?.[k]??0))
}

const scopes={business:'本次规划',session:'本场体验',user:'当前用户',project:'当前项目'}
export function lookupIssue({rows,resource,remaining,scope,canRestart=false,reuse}){
  if(rows.length<=remaining)return null
  const [key,title,placeName]=rows[remaining]
  const around=resource==='around'
  const field=key==='start'?'start':key==='end'?around?'endMode':'end':'place'
  const quota={resource,scope,remaining,needed:rows.length,canRestart:scope==='business'&&canRestart}
  const message=title+'“'+placeName+'”尚未检索。'+(around?'周边检索':'文字检索')+'还需 '+rows.length+
    ' 次，'+scopes[scope]+'仅剩 '+remaining+' 次。'
  const fixes=[]
  if(reuse)fixes.push('可恢复已确认的“'+reuse.place+'”。')
  if(field==='end'||field==='endMode')fixes.push('如果不需要这个终点，可改为回到起点或就地结束。')
  if(around&&field==='place')fixes.push('有明确目标时，可改成指定地点并核对文字检索次数。')
  if(quota.canRestart)fixes.push('要查新地点，请保留条件另开规划，重新匹配地点。')
  else if(scope!=='business')fixes.push(scopes[scope]+'的剩余次数不足。请保留条件，待额度可用再查。')
  else if(!fixes.length)fixes.push('请保留当前条件，待检索次数足够再查。')
  return {kind:'quota',code:'LIMIT',field,activityId:field==='place'?key:null,placeName,message,fixes,quota,
    ...(reuse?{reuse}:{})}
}
