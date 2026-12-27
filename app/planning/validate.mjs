// Form shape and early conflict checks from V9.3 business.mjs.
import {validQuickMinutes,quickDurationHint} from './client.mjs'
import {publicQuery} from './place-intent.mjs'
const tags=['history','water','quiet','craft','market','garden']
export function check(ok, code='INPUT',message='请检查输入条件。',status=400,details){
 if(!ok) throw Object.assign(new Error(message),{code,status},details)
}
const fields='mode date depart start endMode end minutes theme earliest target latest maxWalk maxSpend avoidPaid transport activities durationMinutes orderPolicy latestSource'.split(' ')
const quickFields=[...fields,'reserveMinutes']
export function quickReserve(d){
 check(['walk','bike','shared','transit'].includes(d.transport),'TRANSPORT','请选择步行、骑行或公交地铁。',422,{field:'transport'})
 const value=d.reserveMinutes
 if(d.transport==='transit'){
  check(value===undefined||value===0,'RESERVE','公交地铁不使用骑行预留。',422,{field:'reserveMinutes'})
  check(d.maxSpend==null&&!d.avoidPaid,'TRANSIT_FARE',
   '无法核实公交地铁票价，不能保证全程免费或符合消费上限。请保留原条件改选其他方式，或自行调整费用要求。',422,
   {field:d.maxSpend!=null?'maxSpend':'avoidPaid'})
  return 0
 }
 if(d.transport==='walk'){
  check(value===undefined||value===0,'RESERVE','步行不需要停车或取还车预留。',422,{field:'reserveMinutes'})
  return 0
 }
 check(Number.isInteger(value)&&value>=0&&value<=60&&value<d.minutes,'RESERVE',
  '请填写全程取还车与停车预留，范围为 0 至 60 整分钟，且须小于本次总时长。',422,{field:'reserveMinutes'})
 return value
}
const activityFields='id place stay from to visit required type searchScope staySource action activityType'.split(' ')
export const smartDraft=d=>d?.mode==='itinerary'&&(d.endMode==='nearby'||d.orderPolicy!=null||d.durationMinutes!=null||Array.isArray(d.activities)&&d.activities.some(a=>a?.type==='category'||a?.required===false))
export const asMin=t=>!t?null:(t.startsWith('+1 ')?1440:0)+Number(t.slice(-5,-3))*60+Number(t.slice(-2))
export function timeLabel(minutes){
 const pad=n=>String(n).padStart(2,'0')
 return (minutes>=1440?'+1 ':'')+pad(Math.floor(minutes/60)%24)+':'+pad(minutes%60)
}
export function deadline(d){
 const minutes=d.mode==='quick'?d.minutes:d.durationMinutes
 const duration=minutes==null?Infinity:asMin(d.depart)+minutes
 return Math.min(asMin(d.latest)??Infinity,duration)
}
const txt=(s,n=80)=>typeof s==='string'&&s.length<=n&&!/[\x00-\x1f]/.test(s)
const shape=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).every(k=>keys.includes(k))
// Accept old boolean keys at the boundary only. Never alter a stored draft.
export function normalizeDraft(d){
 if(!d||Object.getPrototypeOf(d)!==Object.prototype||
    (!Object.hasOwn(d,'avoidPeak')&&!Object.hasOwn(d,'avoidCrowd')))return d
 const {avoidPeak,avoidCrowd,...draft}=d
 for(const value of [avoidPeak,avoidCrowd])check(value===undefined||typeof value==='boolean')
 return draft
}
export function validate(d,mode,strict){
 d=normalizeDraft(d)
 check(shape(d,mode==='quick'?quickFields:fields)&&d.mode===mode&&Array.isArray(d.activities),'DRAFT','需求格式不正确')
 if(mode==='quick')check(validQuickMinutes(d.minutes),'LENGTH',quickDurationHint,422)
 const reserve=mode==='quick'?quickReserve(d):0
 check(d.durationMinutes==null||mode==='itinerary'&&Number.isInteger(d.durationMinutes)&&d.durationMinutes>0&&d.durationMinutes<=1440,'DURATION','请填写 1 到 1440 分钟的行程总时长。',422)
 check(d.orderPolicy===undefined||mode==='itinerary'&&['fixed','flexible'].includes(d.orderPolicy),'ORDER','请选择活动顺序。')
 check(d.latestSource===undefined||mode==='itinerary'&&['derived','user'].includes(d.latestSource),'TIME','请确认最晚结束时间。',400,{field:'latest'})
 check(d.activities.length<=(strict?4:12),'CAP','最多安排 4 个活动。请自行调整，原草案保留。')
 for(const k of ['start','end','date','depart','earliest','latest','target'])check(txt(d[k]??''),'FIELD','请输入有效的地点和时间',400,{field:k})
 for(const k of ['maxWalk','maxSpend'])check(d[k]==null||Number.isFinite(d[k])&&d[k]>=0&&d[k]<=1000000,'INPUT','请输入有效的非负上限。',400,{field:k})
 check(d.avoidPaid===undefined||typeof d.avoidPaid==='boolean')
 const names=new Set(['start','end'])
 for(const a of d.activities){
  check(shape(a,activityFields)&&typeof a.id==='string'&&/^[\w-]{1,48}$/.test(a.id)&&
   !['__proto__','prototype','constructor'].includes(a.id)&&!names.has(a.id)&&txt(a.place??''),'ACTIVITY','请检查活动名称和编号')
  names.add(a.id)
  check(a.activityType===undefined||['meal','shopping','rest','culture','observe','other'].includes(a.activityType),
    'ACTIVITY','请核对活动类型。')
  check(a.action===undefined||txt(a.action,60)&&a.action.trim()&&
    !/[<>@]|https?:|www\.|1[3-9]\d{9}|我家|我住在|家庭住址|密钥|口令|密码|手机号|坐标|\d+\.\d{2,}|bearer|api.?key|token/i.test(a.action.normalize('NFKC').replace(/\s+/g,'')),
    'ACTIVITY','请使用简短的公开活动名称，勿填写个人信息。')
  check((a.type===undefined||['category','named_place'].includes(a.type))&&
    (a.searchScope===undefined||['along_route','near_start','near_end'].includes(a.searchScope))&&
    (a.staySource===undefined||['user','suggested'].includes(a.staySource)),'ACTIVITY','请核对活动类别、查找范围和停留来源。')
  if(strict){
   check(a.place?.trim(),'ACTIVITY','请填写活动地点。',400,{kind:'place',field:'place',activityId:a.id})
   check(Number.isInteger(a.stay)&&a.stay>=0&&a.stay<=1440,'ACTIVITY','请填写有效的停留分钟数。',400,{kind:'time',field:'stay',activityId:a.id})
   check(typeof a.required==='boolean','ACTIVITY','请确认活动是否必选。',400,{field:'required',activityId:a.id})
   check(['inside','outside','pass'].includes(a.visit),'ACTIVITY','请确认到访方式。',400,{field:'visit',activityId:a.id})
  }
 }
 if(!strict)return
 check(d.start?.trim(),'START','请确认起点。')
 check(['free','return','fixed'].includes(d.endMode)||mode==='itinerary'&&d.endMode==='nearby'&&d.end==='地铁站','START','请确认结束方式。',400,{field:'endMode'})
 check(d.endMode!=='fixed'||d.end?.trim(),'START','请填写终点。',400,{field:'end'})
 for(const field of d.endMode==='fixed'?['start','end']:['start'])check(publicQuery(d[field]),
  'PRIVACY','请仅输入公开地名或公共地址，删除联系方式、隐私信息及无效字符。',422,{field})
 for(const a of d.activities)check(publicQuery(a.place),
  'PRIVACY','请仅输入公开地名或公共地址，删除联系方式、隐私信息及无效字符。',422,{field:'place',activityId:a.id})
 check(tags.includes(d.theme)&&/^\d{4}-\d\d-\d\d$/.test(d.date)&&Number.isFinite(Date.parse(d.date))&&new Date(d.date).toISOString().slice(0,10)===d.date,'DATE','请确认日期和主题')
 const clock=v=>txt(v)&&/^(?:\+1 )?(?:[01]\d|2[0-3]):[0-5]\d$/.test(v)
 check(clock(d.depart),'TIME','请填写有效的出发时间。')
 for(const field of ['earliest','target','latest'])check(!d[field]||clock(d[field]),'TIME','请检查结束时间。',400,{field})
 for(const a of d.activities)for(const field of ['from','to'])check(!a[field]||clock(a[field]),'TIME','请检查活动时间。',400,{field,activityId:a.id})
 const at=(s,def)=>!s?def:(s.startsWith('+1 ')?1440:0)+Number(s.slice(-5,-3))*60+Number(s.slice(-2))
 const latest=mode==='quick'?deadline(d):at(d.latest,Infinity)
 check(at(d.depart)<1440&&Math.max(at(d.depart)+reserve,at(d.earliest,0))+1.5<=latest,'TIME_LIMIT','出发或最早返程与截止时间及预留冲突',422,
   {field:at(d.depart)>=1440?'depart':at(d.earliest,0)>at(d.depart)?'earliest':'latest'})
 if(d.durationMinutes!=null){
  const finish=at(d.depart)+d.durationMinutes
  check(!d.latest||finish<=at(d.latest),'TIME_LIMIT','按总时长应在 '+timeLabel(finish)+' 结束，晚于 '+d.latest+'。请提前出发、缩短时长或调整截止时间。',422,{field:'latest'})
  check(Math.max(at(d.depart),at(d.earliest,0))+1.5<=finish,'TIME_LIMIT','最早结束时间和预留超过可用时长，请延长行程。',422)
 }
 for(const a of d.activities){
  check(a.visit==='pass'||a.stay>0,'WINDOW','请为到访活动安排停留时间。',422,{field:'stay',activityId:a.id})
  check(!a.required||Math.max(at(a.from,0),at(d.depart))+a.stay<=at(a.to,Infinity),'WINDOW','活动时段不足以完成停留。',422,{field:'to',activityId:a.id})
  check(a.type!=='category'||a.searchScope!=='near_end'||d.endMode!=='free','END','请给出终点，或将活动改为在起点附近查找。',422,{field:'searchScope',activityId:a.id})
 }
 if(mode==='itinerary')check(d.transport==='walk','TRANSPORT','已保留你的交通要求，本轮只支持步行',422)
 check(mode==='quick'||d.activities.length,'LENGTH','请添加活动。')
}
