// Only a conclusive, local path refusal can exclude a directed pair. A
// transport, authorization, configuration or quota failure cannot do so.
import {cycling} from './protocol.mjs'
const refusal = {
  NO_TRANSIT_PATH:'未返回含实际乘车段的公交方案',
  TRANSIT_UNSUPPORTED:'公交方案含不支持的交通方式',
  TRANSIT_GAP:'公交换乘或接驳步行路径不连续',
  TRANSIT_DISTANCE:'公交分段距离或时长与全程不符',
  TRANSIT_SEGMENT_LIMIT:'公交单段超过 20 公里、2 小时或步行接驳 6 公里的上限',
  TRANSIT_ENDPOINT:'公交端点、站点或路径方向与行程不符',
  NO_CYCLING_PATH:'没有可用的骑行路径',
  CYCLING_PROTOCOL:'骑行路径缺少可核验的分步资料',
  RIDE_FORMAT:'返回的骑行路径格式异常',
  NO_WALKING_PATH:'没有可用的步行路径',
  WALK_FORMAT:'返回的步行路径格式异常',
  SEGMENT_LIMIT:'超过单段步行上限（6 公里或 2 小时）',
  INVALID_DISTANCE:'返回的步行距离缺失或不合法',
  INVALID_DURATION:'返回的步行时长缺失或不合法',
  INVALID_STEPS:'缺少有效的分步导航数据',
  INVALID_STEP_DISTANCE:'分步距离格式异常',
  STEP_DISTANCE_MISMATCH:'分步距离与总距离不符',
  INVALID_POLYLINE:'路径坐标格式异常',
  STEP_GEOMETRY_GAP:'分步路径接缝超过 10 米',
  STEP_GEOMETRY_DISTANCE_EXCEEDED:'步行距离与路径形状不一致',
  ENDPOINT_OFFSET_EXCEEDED:'步行端点与所选位置不符',
  DIRECTION_MISMATCH:'步行方向与行程不符',
}
export const rejectedLeg = e => e.rejected === true && e.unknown !== true &&
  e.status === 422 && Object.hasOwn(refusal,e.code) &&
  (e.code!=='CYCLING_PROTOCOL'||cycling(e.transport))

export function legFailure(e,from,to) {
  let reason=refusal[e.code]
  if(e.code==='CYCLING_PROTOCOL'&&e.detail&&e.message)reason=e.message.replace(/。$/,'')
  if(e.code==='SEGMENT_LIMIT'){
    if(Number.isFinite(e.distance)&&e.distance>6000)reason='步行 '+Math.ceil(e.distance)+' 米，超过单段 6 公里上限'
    else if(Number.isFinite(e.seconds)&&e.seconds>7200)reason='步行约 '+Math.ceil(e.seconds/60)+' 分钟，超过单段 2 小时上限'
  }
  if(cycling(e.transport)){
    reason=reason.replaceAll('步行','骑行')
    if(!reason.includes('骑行'))reason='骑行'+reason
  }
  return Object.assign(new Error(from.name+' 到 '+to.name+'，'+reason+'。'),
    {code:e.code,status:422,rejected:true,offsetSide:e.offsetSide,...(cycling(e.transport)||e.transport==='transit'?{transport:e.transport}:{}),
     ...(e.code==='CYCLING_PROTOCOL'?{detail:e.detail,reasonCode:e.reasonCode}:{})})
}

const routeConflicts = new Set(['TIME_LIMIT','WINDOW','WALK_LIMIT','EARLY_RETURN','DISCONNECTED'])
export const replaceable = e => !e.unknown && (routeConflicts.has(e.code) || rejectedLeg(e))

const editable = new Set([
  'NO_MATCH','CATEGORY_MISSING','NO_SOLUTION','PAID','SPEND_LIMIT','CLOSED',
  'MATCH','DUPLICATE_PLACE','LIMIT','START','END','ORDER','ACTIVITY','CATEGORY',
  'TRANSPORT','TIME','DATE','DURATION','LENGTH','CAP',
])
export const adjustable = e => !e.unknown && (replaceable(e) || editable.has(e.code))

const issueKinds={
  ambiguity:['AMBIGUOUS','MATCH'],
  time:['DATE','DATE_PAST','TIME','TIME_FORMAT','DURATION','TIME_LIMIT','EARLY_RETURN','WINDOW','STAY'],
  place:['START','START_REF','END','NO_MATCH','NO_SOLUTION','PLACE','DUPLICATE_PLACE','CATEGORY',
    'CATEGORY_MISSING','CLOSED','DISCONNECTED','LEG',...Object.keys(refusal)],
  count:['CAP','ACTIVITY_LIMIT'],
  quota:['LIMIT','LIVE_LIMIT','MODEL_LIMIT','TURN','QUOTA_EXCEEDED'],
  network:['MOCK_TIMEOUT','LIVE_UNKNOWN','MODEL_PAUSED','LIVE_REJECTED','PAUSED','TRANSIT_PROTOCOL'],
  input:[]
}
const issueFields={
  START:'start', START_REF:'start', END:'endMode', DATE:'date', DATE_PAST:'depart',
  TIME:'depart', TIME_FORMAT:'depart', DURATION:'durationMinutes', EARLY_RETURN:'earliest',
  ORDER:'orderPolicy', TRANSPORT:'transport', WALK_LIMIT:'maxWalk', SPEND_LIMIT:'maxSpend', PAID:'avoidPaid'
}
const fixesByKind={
  ambiguity:['核对候选名称和地址，选择符合原意的一项。'],
  time:['调整出发时间、总时长或各站停留。'],
  place:['补充具体地点或入口名称。','从已匹配的地点中重新选择。'],
  count:['保留最多四项活动，起点和终点单独填写。'],
  quota:['已确认的条件会保留。请查看本次受限的操作。'],
  network:['核对本单状态和已用次数，结果未知时不要重复提交。'],
  input:['核对提示的表单项后继续。']
}
const fixesByField={
  start:'填写公开起点名称或使用单次定位。',end:'填写具体终点或选择返回起点。',
  endMode:'更改结束方式或指定终点。',place:'填写具体店名、场馆名或公开地址。',
  searchScope:'更改查找范围或指定具体地点。',visit:'确认入内、外观或路过。',
  date:'选择有效的出发日期。',depart:'选择有效的北京出发时间。',
  from:'调整这项活动的最早开始时间。',to:'推迟这项活动的截止时间或缩短停留。',
  stay:'调整这项活动的停留分钟数。',latest:'修改最晚结束时间或提前出发。',
  earliest:'调整最早结束时间。',durationMinutes:'修改总时长或缩短停留。',
  maxWalk:'换较近的地点或调整步行上限。',transport:'确认是否改用步行。'
}

// The original error stays internal. Return only form coordinates and public
// guidance, including when a turn supplies its own semantic classification.
export function issueFor(error,draft){
  const code=error.code||'INPUT'
  const kind=Object.hasOwn(issueKinds,error.kind)?error.kind:error.unknown?'network':
    Object.keys(issueKinds).find(k=>issueKinds[k].includes(code))??'input'
  const activityId=typeof error.activityId==='string'?error.activityId:null
  const field=error.field??issueFields[code]??(code==='TIME_LIMIT'?
    (draft?.durationMinutes==null&&draft?.latest?'latest':'durationMinutes'):
    activityId?kind==='time'?'stay':'place':'activities')
  const fix=fixesByField[field]
  const fixes=error.fixes?.length?error.fixes:
    fix&&kind!=='quota'&&kind!=='network'&&kind!=='count'?[fix]:fixesByKind[kind]
  const message=typeof error.message==='string'&&/\p{Script=Han}/u.test(error.message)?error.message:fixes[0]
  const issue={kind,code,field,activityId,message,fixes:[...fixes]}
  for(const name of ['originalPlace','placeName'])if(typeof error[name]==='string')issue[name]=error[name].slice(0,100)
  const q=error.quota
  if(kind==='quota'&&['text','around','walk'].includes(q?.resource)&&
      ['business','session','user','project'].includes(q.scope)&&[q.remaining,q.needed].every(n=>Number.isSafeInteger(n)&&n>=0)){
    issue.quota={resource:q.resource,scope:q.scope,needed:q.needed,remaining:q.remaining,
      canRestart:q.scope==='business'&&q.canRestart===true}
    const r=error.reuse
    if(typeof r?.place==='string'&&['outside','inside','pass','unknown'].includes(r.visit))
      issue.reuse={place:r.place.slice(0,100),visit:r.visit}
  }
  if(kind==='ambiguity'&&Array.isArray(error.suggestions))issue.suggestions=error.suggestions
    .filter(x=>typeof x?.place==='string').slice(0,5)
    .map(x=>({place:x.place.slice(0,80),...(typeof x.hint==='string'?{hint:x.hint.slice(0,100)}:{})}))
  return issue
}

// Prefer the closest measured overrun to an unrelated rejected alternative.
export function preferredConflict(old,next) {
  if(!old)return next
  if(next.overSeconds>0&&next.overSeconds<(old.overSeconds??Infinity))return next
  if(next.overMeters>0&&next.overMeters<(old.overMeters??Infinity)&&!old.overSeconds)return next
  return old
}

export function adjustmentMessage(error,input) {
  let text=error.message
  if(error.code==='TIME_LIMIT'){
    if(error.overSeconds>0){
      const minutes=Math.ceil(error.totalSeconds/60),over=Math.ceil(error.overSeconds/60)
      text='这组地点计入 90 秒机动时间后约需 '+minutes+' 分钟，超出可用时间约 '+over+' 分钟。'
    }
    if(input?.activities?.some(a=>a.staySource==='suggested'))
      text+='可调整建议停留、选择更近的地点或延长总时间。'
    else text+='可调整时间或选择更近的地点。'
  }else if(error.code==='WALK_LIMIT')text+='可换较近的地点或调整步行上限。'
  else if(error.code==='WINDOW'||error.code==='EARLY_RETURN')text+='可调整出发或活动时间。'
  else if(rejectedLeg(error)||error.code==='DISCONNECTED')text+='可重选活动地点，或核对出入口后再规划。'
  return text
}
