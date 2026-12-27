// Only a complete business.opentime_today value is evidence for this date.
// Keep unrecognised, partial or contradictory responses unknown. The planner
// consumes HH:MM-HH:MM ranges, including a closing time across midnight.
const closed=/^(?:今日)?(?:暂停营业|暂停开放|歇业|已关闭|闭馆|全天休息|不营业|休息|关闭|停业|不开放|闭店休息)$/
const range=/^([01]?\d|2[0-3]):([0-5]\d)-(次日)?([01]?\d|2[0-4]):([0-5]\d)$/
function normalHours(value){
 if(/^(?:24小时(?:营业|开放)?|全天(?:营业|开放))$/.test(value))return '00:00-24:00'
 const parts=value.replace(/ *[-~–—至] */g,'-').split(/ *[,;、|] *| +/)
 if(parts.length>4)return null
 const periods=[]
 for(const part of parts){
  const match=range.exec(part)
  if(!match)return null
  const [,h,m,next,h2,m2]=match
  const start=Number(h)*60+Number(m),end=Number(h2)*60+Number(m2)
  if(start===end||end>1440||next&&end>=start)return null
  periods.push(h.padStart(2,'0')+':'+m+'-'+h2.padStart(2,'0')+':'+m2)
 }
 return periods.join(' ')
}

export function todayHours(value,day){
 const text=typeof value==='string'&&value.length<=128?value.normalize('NFKC').trim():''
 const permanent=/^永久(?:停业|关闭|歇业)$/.test(text)
 return {open:normalHours(text),openDate:day,closedToday:permanent||closed.test(text),
   ...(permanent?{closed:true}:{})}
}
