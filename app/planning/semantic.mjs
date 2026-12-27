import {categoryFor,categoryNames} from './categories.mjs'
import {actionDuration,activityMentions,matchingStops,separateGoals} from './activity-semantics.mjs'
import {asMin,timeLabel} from './validate.mjs'
import {spatialMention} from './spatial-intent.mjs'

const digits='零一二三四五六七八九'
const n='[0-9〇零一二两三四五六七八九十百]+'
function number(s){
 if(!s)return 0
 if(/^\d+(?:\.\d+)?$/.test(s))return Number(s)
 const value=s.replaceAll('两','二').replaceAll('〇','零')
 for(const [unit,scale] of [['百',100],['十',10]]){
  if(!value.includes(unit))continue
  const [left,right]=value.split(unit)
  return (left?number(left):1)*scale+number(right)
 }
 return Number([...value].map(c=>digits.indexOf(c)).join(''))
}
const noon=/中午|正午|午间|晌午/
const clockPattern=new RegExp('(次日|第二天|\\+1)?(早上|上午|'+noon.source+'|下午|晚上|傍晚|凌晨|(?<!最)[早晚])?('+n+')(?:[:：](\\d{2})|[点时](?:(半|一刻|三刻)|('+n+')分?(?![0-9个小分钟]))|[点时]钟?)','g')
const durationPattern=new RegExp('(?:('+n+'(?:\\.\\d+)?)个?(半)?(?:小时|钟头)(?:零?('+n+')分钟?)?|半个?(?:小时|钟头)|('+n+')(?:分钟|分(?!钟))|('+n+')刻钟)','g')
const pad=value=>String(value).padStart(2,'0')
const validDate=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s
const totalCue=/(?:共|有|只剩|还有|预算|总时长|能走|可以走|可用|给我|最多|时间|时长|延长|缩短|加长|改成|改为|改到|步行|控制在|全程|总计|计划|预计|用时|安排|玩|逛)(?:大约|大概|差不多|约|到|为|是|只有|只有约|约有)?$/
const stayCue=/(?:外观|停留|呆|待|停|逗留|逛|看|游览|参观|吃饭|转|留出|歇|坐|休息|拍照|打卡|入内|里面|外面|各|每站|每处|每家|每个)(?:时间)?(?:改成|改为|改到|调整为|大概|大约|约|为)?$/
const clauses=/[,，。;；！!？?\n]/
// A generic station is a goal relative to the last activity. Require
// a complete role-bearing phrase so named stations and exits stay literal.
const nearStation=/^(?:到?最后|最终|结束后|再|就|请|帮我|把|将|想|要|我)*(?:(?:终点|目的地|结束地点)(?:改为|改成|换成|选在|设为|是|为|:)?|改成|换成)?(?:去|到|在|前往|走到|步行到|找|找个|找一个|找座|找一家|选个)?(?:离我)?(?:最近|就近|周边|附近|近处|离得近)?的?(?:一个|一座|个)?(?:乘坐?|坐|搭乘?)?地铁(?:站|口)?(?:坐地铁|乘地铁)?(?:回家|返家|回去|结束|收尾|作为终点|为终点|返程)?(?:吧|即可|就行)?$/
const exitCue=/^(?:再|等)?(?:出来|出园|出馆|走出来|从里面出来|逛完出来)(?:以?后|之后)?/
const photoExit=/(?<=拍照)之?后(?=出来|出园|出馆)/
const dayMS=86400000
function dateValue(t,now,assign,ask,proposed){
 const todayMs=now()+28800000
 const today=new Date(todayMs).toISOString().slice(0,10)
 // Only a verbatim colloquial date in a departure context may expand
 // the calendar vocabulary. The model never computes a date or offset.
 if(/^(?:今|明|后)(?:个儿|儿个)$/.test(proposed)){
  t=t.replace(/(?:今|明|后)(?:个儿|儿个)(?=从|出发|动身|启程|早上|上午|中午|正午|午间|晌午|下午|晚上|$)/g,
   word=>word===proposed?word[0]+'天':word)
 }
 const datePattern=/(大后天|后天|后早|后晚|明天|明日|明早|明晚|明儿|今天|今日|今早|今晚)|(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})[日号]?/g
 return t.replace(datePattern,(whole,relative,year,month,day,at)=>{
  if(!relative&&!year&&!whole.includes('月')&&!/[日号]/.test(whole))return whole
  const delta=relative?.startsWith('大后')?3:relative?.startsWith('后')?2:relative?.startsWith('明')?1:0
  const date=relative?new Date(todayMs+delta*dayMS).toISOString().slice(0,10):[year??today.slice(0,4),pad(month),pad(day)].join('-')
  if(validDate(date))assign('date',date)
  else ask('date','请核对出发日期，'+whole+' 不是有效的日历日期。')
  return relative&&/[早晚]$/.test(relative)?relative.at(-1):''
 })
}
function timeOf(m){
 const [,next,period,h,colon,partial,minute]=m
 let hours=number(h)
 const minutes=partial?({'半':30,'一刻':15,'三刻':45})[partial]:number(colon??minute)
 if(hours>23||minutes>59||!Number.isInteger(hours+minutes))return null
 if(/晚/.test(period)&&hours===12)return timeLabel(1440+minutes)
 if(/下午|晚|傍晚/.test(period)&&hours<12||noon.test(period)&&hours<6)hours+=12
 if(/凌晨|上午/.test(period)&&hours===12)hours=0
 return timeLabel((next?1440:0)+hours*60+minutes)
}
// A meal or a venue can contain a time word. Bind it to departure only
// when the remaining words express that role, even for a model quote.
function departurePeriod(body,proposed){
 const period=body.match(/早上|上午|下午|傍晚|晚上|(?<!最)[早晚]/)?.[0]??body.match(noon)?.[0]??(/^(?:午饭点|午饭时间|午餐时间|饭点)$/.test(proposed)&&body.includes(proposed)?proposed:null)
 if(!period)return null
 const marked=body.replace(period,'@').replace(/@(?:左右|时分|前后)/,'@')
 if(!/@(?:出发|动身|启程|从)|@在.{2,60}(?:出发|动身|启程)|^(?:改为|改成|换成|改到)?@$|出发(?:时间|时刻)(?:改为|改成|改到|是|定在|安排在)@$/.test(marked))return null
 return {period,body:marked.replace('@','')}
}
function durationValue(m){
 return m[4]?number(m[4]):m[5]?number(m[5])*15:m[1]?number(m[1])*60+(m[2]?30:0)+number(m[3]):30
}
function stripClock(part,assign,ask,earlier){
 // A relative adverb has no numeric time. Consume it before the clock
 // pattern can take the leading 早/晚 as an explicit period.
 part=part.replace(/(?<!最)[早晚]一点儿?(?=从|走|出发|动身|启程|到达|开始|结束|回|返回|$)/g,(word,i)=>{
  const ending=/^(?:结束|回|返回|到达)/.test(part.slice(i+word.length))
  if(!ending)earlier.vagueDeparture=true
  ask(ending?'latest':'depart','“'+word+'”没有具体时刻，请确认'+(ending?'结束':'出发')+'时间。')
  return ''
 })
 // Quantifiers retain their exact spelling for grounded activity quotes.
 const matches=[...part.matchAll(clockPattern)].filter(m=>{
  if(!/^[一1]点$/.test(m[0]))return true
  const left=part.slice(0,m.index),right=part.slice(m.index+m[0].length)
  if(/要$/.test(left)&&/^(?:从|出发|动身|启程)/.test(right))return true
  return !(/(?:吃|喝|买|带|补|点|尝|来|要|挑|购|逛|看|有|多|少|早|晚|快|慢|提前|推迟)(?:上|些|儿)?$/.test(left)
    ||/^(?:儿|点)/.test(right))
 })
 const window=matches.length===2&&/^(?:到|至|[-~—～])$/.test(part.slice(matches[0].index+matches[0][0].length,matches[1].index))
 const times=matches.map(timeOf)
 const activityWindow=window&&/停留|参观|外观|用餐|逛|吃|入内|在|游览/.test(part)&&!/出发|结束/.test(part)
 for(const [i,m] of matches.entries()){
  const before=part.slice(0,m.index),after=part.slice(m.index+m[0].length)
  if(!times[i]){ask('depart','请检查 '+m[0]+' 的时刻。');continue}
  if(activityWindow)continue
  if(/入场|入园|入馆|闭园|闭馆|开门|关门|开馆/.test(part)){
   ask('window','请在活动中注明时段，入场限制与行程截止时间不同。');continue
  }
  const key=window?(i?'latest':'depart'):
   /最早|不早于/.test(before)||/^(?:以后|之后)回/.test(after)?'earliest':
   /最晚|不晚于|最迟|截止|结束时间|必须在/.test(before)||/^(?:以前|之前|前)?(?:要|得|需要|必须)?(?:结束|返回|返程|回|抵达|到达)/.test(after)?'latest':
   /希望|最好|目标/.test(before)&&!/出发/.test(after)?'target':'depart'
  // A later bare clock can inherit the same utterance's explicit afternoon.
  // Only do so when the afternoon clock is strictly after departure.
  if(key==='latest'&&!m[1]&&!m[2]&&m[4]===undefined&&/下午|傍晚|晚上/.test(earlier.period)&&
     asMin(times[i])<720&&asMin(earlier.depart)>=720&&asMin(times[i])+720>asMin(earlier.depart)){
    times[i]=timeLabel(asMin(times[i])+720)
  }
  if(key==='depart'&&times[i].startsWith('+1 '))ask(key,/晚/.test(m[2])&&number(m[3])===12?'请确认午夜所属的出发日期，并填写当天的零点时刻。':'请填写出发日期当天的出发时刻。')
  else {assign(key,times[i]);if(key==='depart')Object.assign(earlier,{period:m[2],depart:times[i]})}
 }
 let body=part
 for(const m of matches.reverse())body=body.slice(0,m.index)+body.slice(m.index+m[0].length)
 return {body,window:activityWindow&&times.every(Boolean)?{from:times[0],to:times[1]}:{}}
}

const aliases=new RegExp('('+categoryNames.join('|')+')','g')
const categoryTerm=new RegExp('^('+categoryNames.join('|')+')$')
const isOrdinal=/第([一二三四1-4])(?:站|项|个活动|个地点)/
const ordinals=new RegExp(isOrdinal.source,'g')
const swap=/对调|交换顺序|互换|顺序换一下|调换顺序/
// Expand only a shared operation over a contiguous list of ordinals.
// Each resulting clause then uses the same ID and duration checks as a
// single edit, including a distinct baseline for a relative stay change.
function splitEdits(part){
 if(!/停留|删掉|删除|取消|去掉|移除/.test(part)||swap.test(part))return [part]
 const refs=[...part.matchAll(ordinals)]
 if(refs.length<2)return [part]
 const left=part.slice(0,refs[0].index),end=refs.at(-1).index+refs.at(-1)[0].length
 const span=part.slice(left.length,end)
 if(!/^[和及与、跟]+$/.test(span.replace(ordinals,'')))return [part]
 return refs.map(m=>left+m[0]+part.slice(end))
}
const clean=s=>s.replace(/^(?:地方(?=喝|吃|买)|一家|一个|一处|一间|一杯|一逛|一下|个|家|间|处|杯|些|附近的?|合适的?|可以去|必去的?|顺路的?|想去|去|到|找|逛|看|喝|吃)+/,'')
 .replace(/(?:后|先)?(?:参观|逛一逛|逛逛|看一看|转转|打卡|外观|外面看|门外看|入内|停留|停一下|路过|只路过|去逛|门口打卡|逗留|散步|拍照|拍拍照|游览|看看|必去|必选|可选|必须去|要去|也行|就好|即可|吧|附近|后|各|待|呆|喝|歇|坐|逛|停|玩|留出|休息|先|必须|改为|一下|里面|外面|时长|不去|不用去|去掉|不入内|外部|转一圈|看日落|欣赏落日)+$/,'')
const validPlace=name=>name&&name.length<=60&&/\p{L}/u.test(name)&&
 !/^(?:步行|附近|活动|先|必选|可选|必去|入内|出发|前往|自由结束|返回|时间|停留|结束|起点|终点|交通|沿途|地铁|公交|坐车|打车|原地|那里|这里|一个|一家|可以|回去|回|逛逛|走走|转转|走|绕|看看|最早|最晚|返程|出发地|目的地|人群|人多|戴口罩)$/.test(name)&&
 !/时长|[，。；、<>:=]|分钟|小时|点钟|不超过|最迟|最晚|起点附近|终点附近|第.站|避开|拥挤|收费|高峰|返回|出发/.test(name)
const scopeOf=t=>/(?:终点|目的地|到达后|最后一站)(?:附近|旁|周围|周边|一带)/.test(t)?'near_end':
 /(?:起点|出发地|出发点|起始点|起始地)(?:附近|周边|旁|一带|周围)/.test(t)?'near_start':
 /沿途|途中|路上|顺路|中途|中间|沿路/.test(t)?'along_route':/附近|周边/.test(t)?'near_start':null
const remove=/取消|移除|删掉|删除|去掉|不(?:想|用|必|要)?(?:去|吃|喝|买|看)|跳过|别去|不要了|删了/
const ordered=/先.+(?:再|然后|之?后|接着)|按(?:这个|此|照)?顺序|顺序(?:固定|不变)|依次|最后一站|必须先|先后|然后去|先去/
const optional=/可选|有空|有时间|来得及|顺路才去|不必去|可以不去|可去可不去|不强求|非必选|时间够|时间允许|可以的话|方便的话|如果顺路|要是顺路|非必须/
function visitMode(text,stay){
 if(/外观|外面|门口|不入内|不进去|外部|院外/.test(text))return 'outside'
 if(/只?路过|经过|不停留/.test(text))return 'pass'
 if(/入内|进去|进馆|进园|里面|参观/.test(text))return 'inside'
 if(/途经|途径/.test(text)&&stay==null&&!/拍照|打卡|停留|逗留|游览|吃|喝|买|看/.test(text))return 'pass'
}
const placeSeparator=/、|以及|还有|(?<=市|场|店|馆|房|厅|书屋|园|广场|站|街|巷|胡同|楼|桥|寺|故居|宫|海|湖|院|咖啡|早餐|早饭|午饭|晚饭|公厕)(?:和|与|跟|及|加)/
function splitNames(body){
 // A complete walking instruction bounds the name. Keep its original
 // characters, including a leading 看 or a street name containing 步行.
 const exterior=body.match(/^(?:先|再)?(?:步行|走路)?(?:去|到|前往)(.{2,60}?)(?:看一看|看看|看)外观(?:并?停留)?$/u)
 if(exterior)return exterior[1].split(placeSeparator).map(s=>s.trim())
  .map(name=>name.startsWith('看')?name:clean(name)).filter(validPlace)
 body=body.replace(/散散步|走一?走$/,'')
 body=body.replace(/^(?:在|到)?(?:终点|起点|目的地|出发地|出发点|起始点|起始地)(?:附近|旁边?|周边|周围|一带)(?:的)?/,'')
  .replace(/^(?:如果|要是)?(?:有时间|有空|时间够|时间允许|来得及|可以的话|方便的话|可选)(?:再|就)?/,'')
 const match=body.match(/(?:^|在|想|要|也|再|还|得|并|先|一起|顺便|必须|务必|一定|希望|可以|必经|沿途|途中|中间|中途|路上|顺路|附近|周边|最后|加上|可选|打算|请|帮我|接着|另外|多)(?:去|到|找|逛|途经|途径|路过|经过|必经|参观|游览|打卡|看看|想看|看|喝|吃|新增|增加|加上|加|安排|前往|买|必去|在)(.+)/)
 let rest=match?.[1]??body
 rest=rest.replace(/^(?:顺路|沿途|途中|中途|附近|周边|可选|必去|经过|必经|先|要|去|找|在|逛|喝|吃|有空|一起|可以|再|想|个|一家|一个|一间|路过|可选的|顺便)+/,'')
 if(!match&&!/外观|外面|外部|院外|不入内|门口看看|入内|停留|游览|打卡|分钟|可选|必去|必选|路过|必须|拍照|想看/.test(body)&&!categoryTerm.test(clean(rest))){
  if(/^(?:[\p{L}\d]{2,32})(?:文化馆|博物院|博物馆|图书馆|公园|咖啡店|超市|面馆|书店|商场)$/u.test(rest)&&
   !/附近|周边|沿路|和|以及|还有|不去|不要|不想|别去|无需/.test(rest))return [rest]
  const words=[...rest.matchAll(aliases)]
  if(words.length&&!/不去|不要|不想|别去|无需/.test(rest))return words.map(v=>v[0])
  return []
 }
 return rest.split(placeSeparator).map(clean).filter(validPlace)
}

// Extract the complete public name in a role-bearing clause. A nested
// operation or a top-level model field can supply the span, never its role
// without grounding. In particular do not shorten a district or an exit.
function endpointEdit(clause,model){
 const statement=clause.replace(/(?:就好|就行|即可|好吗|吧|啦|了|啊)+$/,'')
 if(/(?:不要|不再|不想|别|不用|不在|不是|取消)/.test(statement))return null
 const parts=statement.match(/^(?:(?:我|想|要|请|就|还[是要]|打算|希望|最后|改为|换成|这次|改成|让我们|麻烦|准备|可以)*)(?:在|到|改到|改在|换到|换在)(.{2,60}?)(结束|收尾|散场|解散|启程|动身|出发)$/)
 if(!parts)return null
 const role=/出发|启程|动身/.test(parts[2])?'start':'end'
 const name=parts[1]
 if(!validPlace(name)||/之后|然后|再去|接着|先去|活动|展览结束|吃完|停留|见面后|入内/.test(name))return null
 const hint=(model.operations??[]).find(o=>o.op==='set_'+role&&o.place===name)
 return {role,place:hint?.place??(model[role]===name?model[role]:name)}
}
// NFKC makes clocks and station letters easier to parse. Return the
// original span to the form (including branch parentheses and exit case).
function originalSpan(text,name){
 if(!name||text.includes(name))return name
 let compact='',i=0
 const offsets=[]
 for(const ch of text){
  const part=ch.normalize('NFKC').replace(/\s+/g,'')
  compact+=part
  for(let k=0;k<part.length;k++)offsets.push(i)
  i+=ch.length
 }
 const at=compact.indexOf(name)
 if(at<0)return name
 const raw=text.slice(offsets[at],offsets[at+name.length]??text.length).trim()
 return raw.normalize('NFKC').replace(/\s+/g,'')===name?raw:name
}
// An edit to an existing trip must not turn explanatory fragments into
// additional stops. A separate request to add a stop remains effective.
function hasAddEvidence(clause,item){
 if(!clause||/^(?:别的|其他|其它|其余|剩下)/.test(clause))return false
 const introducing=/(?:再加|加上|增加|还想|新增|还要|顺便|另外|再去|再到|再找|想去|想吃|想喝|加一|多去|加个|必去|必选|安排|前往|途经|路过|必经)/.test(clause)
 if(/^(?:吃|去|买|看|逛|喝|走|参观|办|玩|转)(?:完|过|好|了)/.test(clause)&&!introducing)return false
 return introducing||!!categoryFor(item.place)&&!!item.action||
   /^(?:去|到|在|找|参观|看看|打卡|逛)/.test(clause)&&item.place.length>=2||
   /(?:公园|地铁站|馆|宫|街|店|书院|寺|广场|胡同|桥|大厦|市场)$/.test(item.place)&&clause.includes(item.place)
}

// Each clause changes only the named role or the identified stop. Calculations
// and edits always use the pre-turn draft as their baseline.
export function applyTurn(d,text,model,now,ask,suggestDeparture){
 const explicit=new Set(),seen=new Map(),before=structuredClone(d)
 const assign=(key,value)=>{
  if(seen.has(key)&&seen.get(key)!==value){d[key]=before[key];ask(key,'同一项条件有多个说法，请核对'+({depart:'出发时刻',date:'出发日期',start:'起点',end:'终点',durationMinutes:'总时长',latest:'截止时间'}[key]??'行程条件')+'。');return}
  seen.set(key,value);d[key]=value;explicit.add(key)
 }
 function ending(place){
  const back=/^(?:原地|起点|出发地|原点|出发点|原起点)$/.test(place)||place===d.start
  assign('endMode',back?'return':place?'fixed':'free')
  assign('end',back?'':place)
 }
 // Only repair a classifier between a numeric duration and its unit.
 const written=text.normalize('NFKC').replace(/\s+/g,'')
 const quotedHours=model.duration&&written.includes(model.duration)&&/^(?:俩|仨)(?:个)?(?:小时|钟头)$/.test(model.duration)
 // A grounded colloquial quote can supply the unit. Compute the numeric
 // value independently, even when the model's arithmetic was incorrect.
 const withUnits=quotedHours?written.replace(model.duration,unit=>unit.replace('俩','两').replace('仨','三')):written
 const normalizedTime=withUnits.replace(/([0-9一二两三四五六七八九十半])[给各哥格](?=半?(?:小时|钟头))/g,'$1个')
 const source=dateValue(normalizedTime,now,assign,ask,model.date)
 const normalized=source.replace(/(?:然后|接着|随后)|(?<!有空|有时间|来得及|时间够|允许|的话|顺路|可选)(?=再(?:去|到|逛|找|看|喝|吃|买))|(?=最后(?:去|到|在|抵达|找|就近))|(?=最早|最晚|最迟)|(?<=出发|启程|动身)(?=(?:先|再)?(?:去|找|途经|逛|在|想|喝|吃|买|看))/g,',')
 const parts=normalized.split(clauses).filter(Boolean).flatMap(part=>part.split(photoExit)).flatMap(separateGoals).flatMap(splitEdits)
 const editing=before.activities.length>0
 // User ordinals refer to the list at the start of this turn. A deletion
 // must never redirect a later clause to the next activity in the list.
 const indexOfStop=(part,checkName=false)=>{
  const ordinal=part.match(isOrdinal)
  if(ordinal){
   const list=(editing?before:d).activities
   const target=list[number(ordinal[1])-1]
   if(checkName){
    const refs=matchingStops(part,list)
    if(refs.length&&!refs.includes(target))return -1
   }
   return d.activities.findIndex(a=>a.id===target?.id)
  }
  const matched=matchingStops(part,d.activities)
  return matched.length===1?d.activities.indexOf(matched[0]):-1
 }
 const scopedEdit=editing&&((model.operations??[]).some(o=>o.op!=='add_activity')||
   /终点|目的地|起点|出发|结束|第.站|第.项|停留|分钟|时长|修改|换成|改成|改为|替换|延长|缩短|不变|照旧/.test(source))
 const mentioned=[]
 const assigned=new Set(before.activities.map(a=>a.id))
 let previous,defaultScope,endpointRole
 // Two requests for the same category can resolve to different shops.
 // Only fresh requests count here, never a follow-up about a prior stop.
 const another=(name,part,scope)=>/再(?:加|添|来)|另(?:外)?一/.test(part)||
  !!categoryFor(name)&&(/再(?:去|找)一[家间个处]/.test(part)||
    mentioned.some(a=>a.place===name&&(scope&&a.searchScope!==scope||/^(?:再|又)?(?:去|到|找|喝|吃|买|逛|看)/.test(part))))
 const add=(name,part,stay,window,scope,index,semantic={})=>{
  if(!validPlace(name))return
  if(name==='咖啡'&&!d.activities.some(a=>a.place===name))name='咖啡店'
  const duplicate=another(name,part,scope)
  let a=index!=null?d.activities[index]:duplicate?null:d.activities.find(a=>a.place===name)
  const prior=!!a
  const changed=prior&&a.place!==name
  if(!a){
   // Only strict route validation applies the four-stop limit. All proposals
   // remain editable in the review sheet, including overflow in later turns.
   let k=1
   while(assigned.has('a'+k))k++
   assigned.add('a'+k)
   a={id:'a'+k,place:name,required:true,stay:null,from:'',to:'',visit:'unknown'}
   d.activities.push(a)
  }
  if(changed){
   if(d.activities.some(b=>b!==a&&b.place===name)){ask('activities','替换目标已在清单中，请核对。');return}
   a.place=name
   delete a.type
   delete a.action
   delete a.activityType
   if(a.staySource==='suggested'||a.visit==='pass'&&a.stay===0)a.stay=null
   a.visit='unknown'
  }
  const rule=categoryFor(name)
  if(!prior||changed){
   a.type=rule?'category':'named_place'
   if(semantic.action)a.action=semantic.action
   if(semantic.activityType)a.activityType=semantic.activityType
   if(!rule&&/(?:桥|广场|胡同|街巷|步道)$/.test(name))a.visit='outside'
   else if(!rule&&semantic.visit==='outside'&&semantic.activityType==='observe')a.visit='outside'
   else if(!rule&&semantic.action&&semantic.visit==='inside')a.visit='inside'
  }
  if(scope||!prior)a.searchScope=scope??defaultScope??'along_route'
  if(optional.test(part))a.required=false
  else if(/必须|必选|必经|一定要|必去|务必/.test(part))a.required=true
  if(stay!=null){
   if(Number.isInteger(stay)&&stay>0&&stay<=1440){a.stay=stay;a.staySource='user'}
   else ask('stay','请核对 '+name+' 的停留分钟数。')
  }
  const visit=visitMode(part,stay)
  if(visit){
   if(visit==='pass'&&stay==null){a.stay=0;a.staySource='user'}
   else if(a.visit==='pass'&&a.stay===0)a.stay=null
   a.visit=visit
  }
  if(!prior&&model.activities.some(p=>p.place===name))explicit.add('activities')
  Object.assign(a,window)
  previous=a
  if(index==null&&!mentioned.includes(a))mentioned.push(a)
 }
 const earlier={}
 let period,immediate=false,relativeStart=null
 const setOffset=offset=>{
  const iso=new Date(now()+28800000+offset*60000).toISOString()
  assign('date',iso.slice(0,10))
  assign('depart',iso.slice(11,16))
 }
 for(const [partIndex,part] of parts.entries()){
  // Bind relative times before processing durations or clocks. Explicit
  // departures override an implied 'now' in the location description.
  let clause=part
  const delay=[...clause.matchAll(durationPattern)].find(m=>{
   const left=clause.slice(0,m.index),right=clause.slice(m.index+m[0].length)
   return /^(?:再过|过|等|再等|从现在起|大约|约|我|我们)*$/.test(left)&&
    /^(?:以?后|之后|再|以后再)?(?:就)?(?:出发|动身|启程|从|走)/.test(right)&&
    (/过|等/.test(left)||/后/.test(right.slice(0,2)))
  })
  if(delay){
   const minutes=durationValue(delay)
   if(!Number.isInteger(minutes)||minutes<1||minutes>1440||relativeStart!=null&&relativeStart!==minutes)
    ask('depart','请确认实际出发日期和时刻。')
   else relativeStart=minutes
   clause=clause.slice(delay.index+delay[0].length).replace(/^(?:以?后|之后)?(?:再|就)?(?:出发|动身|启程|走)?/,'')
  }
  const heading=/^(?:我(?:们)?|就|打算|想|人)*(?:现在|此刻|马上|这会儿|当前|眼下|即刻)(?:就)?(?=人?在|从|出发|动身|启程|开走|走|刚到|已到|$)/
  const groundedNow=model.depart&&clause===model.depart&&/^(?:立刻|立马|马上|现在|这就|赶紧)(?:就)?(?:出发|走|启程|动身)$/.test(model.depart)
  const headed=heading.test(clause)||groundedNow
  if(headed){
    immediate=true
    clause=groundedNow?'':clause.replace(heading,'').replace(/^(?:出发|动身|启程|开走|走)$/,'')
  }
  const parsed=stripClock(clause,assign,ask,earlier)
  let body=parsed.body
  // A present location may precede a separate action without a comma.
  if(model.start&&body.includes(model.start)&&validPlace(model.start)&&!categoryFor(model.start)&&
     /^(?:我(?:们)?|人|目前|现在)*(?:就在|刚刚到达?|所在位置是|刚下地铁在|已经抵达)@(?:了|这里|这儿)?$/.test(body.replace(model.start,'@'))){
   assign('start',model.start);continue
  }
  const present=body.match(/^(?:我(?:们)?)?(?:人?在|刚到达?|已经到达?|已到达?|刚出了?|刚下车在|目前在|身处|位于|人到)(.{2,60}?)(?:了|这边|这里|这儿)?(?:出发|动身|启程)?(?=先(?:去|吃|喝|买|逛)|想(?:去|吃|喝|买)|$)/)
  if(present&&(headed||!partIndex&&!editing||model.start===present[1])&&validPlace(present[1])&&
     !/附近|旁边|周围|顺便|吃|喝|买|拍照|烧香|参观|停留|看展|集合|打卡|结束|碰头|逛|分钟|小时|出发|然后|再去|还是/.test(present[1])&&
     !categoryFor(present[1])&&(headed||/^(?:我|人|刚|已经|已到|目前|身处|位于)/.test(body)||model.start===present[1]||/(?:站|口|门|广场|大厦)$/.test(present[1]))){
   assign('start',present[1])
   body=body.slice(present[0].length)
   if(!body)continue
  }
  const departure=departurePeriod(body,model.period)
  if(departure){
   period=departure.period
   body=departure.body
  }
  if(seen.has('depart')&&/^(?:具体|具体是|准确|准确是)出发$/.test(body))continue
  body=body.replace(/^最后还是(?=回|到|在|去|走到)/,'最后')
  const disputed=model.ambiguous&&body.includes(model.ambiguous)&&/没定|待定|不确定|都行/.test(model.ambiguous)
  const alternatives=/(?:地铁站|回到?起点|返回起点|自由结束|终点).*(?:还是|或).+/.test(body)
  if((disputed||alternatives)&&/地铁站|终点|结束/.test(body)&&/最后|回到?起点|返回|终点|结束/.test(body)){
   ask('end','结束方式有多种可能，请核对要到的车站或选择其他结束方式。')
   continue
  }
  // “就近找个站” and “找个就近的站” share a search intent. Resolve an
  // explicit relative landmark only against the actual final activity.
  const relative=body.match(/离(.{1,60}?)最近(?=的?地铁站)/)
  let stationClause=(relative?body.replace(relative[0],'最近'):body).replace(/就近(?=找)/,'')
  // An end-mode hypothesis can clarify a ride after the walk. Retain
  // the generic station grammar below, including all named-exit guards.
  if(model.endMode==='nearby')stationClause=stationClause.replace(/(地铁站)(?:搭车|乘车|上车|搭地铁)(?=回家$|返家$)/,'$1')
  if(nearStation.test(stationClause)&&/附近|就近|最近|周边|回家|返家|终点|最后|结束|收尾/.test(body)){
   if(relative&&relative[1]!=='我'){
    if(relative[1]!==d.activities.at(-1)?.place){
     ask('end','可在最后一项活动附近找地铁站。请核对活动顺序或指定车站。')
     continue
    }
    d.orderPolicy='fixed'
   }
   assign('endMode','nearby')
   assign('end','地铁站')
   endpointRole=null
   continue
  }
  body=body.replace(/(地铁站(?:[A-Za-z]\d{0,2}(?:出?口)?)?)(?:坐地铁|乘地铁)?(?:回家|返家|回去)$/, '$1')
   .replace(exitCue,'')
  const roleEdit=editing?endpointEdit(body,model):null
  if(roleEdit){
   if(roleEdit.role==='start')assign('start',roleEdit.place)
   else ending(roleEdit.place)
   continue
  }
  if(editing&&/(?:不要|不再|不想|别|不在).*(?:结束|收尾|出发)(?:吧|了)?$/.test(body)){
   ask('end','请明确要使用的起点或终点。');continue
  }
  // Keep generic time adverbs out of location and activity matching.
  body=body.replace(/(?:早|晚)一?点(?=儿?(?:走|出发|动身|到达|开始|结束|回去|回来))/g,'')
  if(/^(?:我想|我|想|请|最后|就|希望|打算|改成|改为)+(?:在|到).+(?:结束|收尾|解散)$/.test(body))
   body=body.replace(/^(?:我想|我|想|请|最后|就|希望|打算|改成|改为)+/,'')
  // Carry an explicitly announced endpoint over one clause only. A meeting
  // in a later turn cannot silently change the departure place.
  if(/^(?:我想|请|把|将)?(?:收尾|结束|终点|目的地)(?:的地方|地点)?(?:改|换|调整)(?:一下|一改|一换)?(?:吧)?$/.test(body)){
   endpointRole='end'
   continue
  }
  if(endpointRole){
   endpointRole=null
   const stated=body.match(/^(?:我|想|要|改|请|就|打算|准备)*(?:到|去|在)(.+?)(?:下边|下面|那里|那边)?(?:(?:和|跟|与)[^，,]{1,8})?(?:见面|会合|碰头|结束|集合|解散)$/)
   if(stated&&validPlace(stated[1])){ending(stated[1]);continue}
   if(!/终点|目的地|最后|结束/.test(body)){ask('end','请明确新的终点名称。');continue}
  }
  if(/^(?:顺序|先后|先去|先到)(?:哪[个家处里项]|谁|哪里)?(?:都可以|随便|都行|都成|无所谓|随你|你安排)/.test(body)){
   d.orderPolicy='flexible'
   continue
  }
  if(/(?:不必|不用|无需|不要|不想)(?:回来|返回|回去|回到起点)$/.test(body)){
   ending('')
   continue
  }
  if(before.start&&/碰头|会合|集合/.test(body)&&!/从|起点|出发|终点|结束|收尾|最后/.test(body)){
   ask('start','碰头地点是新的起点、终点还是途中活动？请说明。')
   continue
  }
  const op=(model.operations??[]).find(item=>body.includes(item.target))
  const walk=body.match(new RegExp('(?:走路?|步行|距离)(?:至多|最多|不超过|别超过|上限|控制在|别超|不超|不能超过|不大于|限)?('+n+'(?:\\.\\d+)?)(公里|千米|米|km|m)','i'))
  if(walk)assign('maxWalk',Math.round(number(walk[1])*(/^(米|m)$/i.test(walk[2])?1:1000)))
  const cost=body.match(new RegExp('(?:预算|消费|费用|花费|花销)(?:最多|不超过|不超|别超过|上限|控制在|只有|是|为)?('+n+'(?:\\.\\d+)?)(块|元)'))
  if(cost)assign('maxSpend',number(cost[1]))
  if(/(?:别去|不去|不要去|不想去).*(?:拥挤|人多|人群|人潮|收费)/.test(body))continue
  const scope=scopeOf(body)
  if(/^(?:在)?(?:终点|起点|目的地|出发地)?(?:附近|周边|中途|途中|沿途|中间|顺路)$/.test(body)){defaultScope=scope;continue}
  let stay
  for(const m of body.matchAll(durationPattern)){
   const prefix=body.slice(0,m.index),amount=durationValue(m)
   const shift=body.match(/(?:出发(?:时间|时刻)?(?:往[前后])?|动身)(推迟|延后|提前|延迟)|(?:推迟|延后|提前|延迟).+出发/)
   if(shift){
    const minutes=asMin(before.depart)+(/提前/.test(shift[0])?-amount:amount)
    if(before.depart&&Number.isInteger(minutes)&&minutes>=0&&minutes<1440)assign('depart',timeLabel(minutes))
    else ask('depart','请直接说明新的出发日期和时刻。')
    continue
   }
   const relative=prefix.match(/(延长|增加|多加|加长|再加|多给我?|多腾出|多留给我|多留出|缩短|减少|减去|少用)(?:了)?$/)
   const tripTime=/^(?:我|能|再|请|麻烦)*(?:多给我?|多腾出|多留给我|多留出)$/.test(prefix)||/(?:一共|总共|总时间|总时长|总计|全程|行程时间|整个行程|整趟|一共用|共用)[^\d]{0,8}$/.test(prefix)
   const stop=indexOfStop(prefix)
   const local=!tripTime&&(stayCue.test(prefix)&&(!/^逛$/.test(prefix)||!!previous)||stop>=0||
    /第.站|第.项|停留|外观|参观|入内|打卡/.test(prefix)||actionDuration(prefix,model.activities)||
    (prefix&&!totalCue.test(prefix)&&([...prefix.matchAll(aliases)].length>0||/^(?:去|逛|在|先去|想去).+/.test(prefix))))
   const baseline=local?(d.activities[stop]??previous)?.stay:before.durationMinutes
   if(relative&&baseline==null){
    ask(local?'stay':'durationMinutes',local?'请先指定要调整的活动和原停留时间。':'当前没有总时长，请告诉我调整后的总时长。')
    continue
   }
   const minutes=relative?baseline+(/缩短|减少|减去|少用/.test(relative[1])?-amount:amount):amount
   if(local)stay=minutes
   else if(Number.isInteger(minutes)&&minutes>0&&minutes<=1440){
    // The quoted duration is grounded above. Compute minutes locally so
    // a mistaken model conversion cannot alter the requested duration.
    assign('durationMinutes',minutes)
   }
   else ask('durationMinutes','可安排 1 到 1440 分钟，请核对总时长。')
  }
  body=body.replace(durationPattern,'')
  if(seen.has('durationMinutes')&&/^(?:我想|希望|请|帮我|把|将|整个|全程|总共|一共|总计|行程|这次|总时长|时间|总时间|时长|安排|修改|改成|调整为|改为|换成|改到|为|大概|左右|吧|就好|即可)+$/.test(body))continue
  // Once a clause has an endpoint role, no activity proposal can consume it.
  // Check this before generic replacement and noun extraction.
  const endpoint=body.match(/^(?:请|我想|想|帮我|把|将|原来的?)*(起点|出发地|终点|目的地|结束地点|下车点)(?!附近|周边|周围)(.{0,60}?)(?:修?改到|改在|修?改成|修?改为|改至|换到|换成|换为|换至|调整为|设置为|设为|设在|选在|变成|:)(.+?)$/)
  if(endpoint){
   const role=/起点|出发地/.test(endpoint[1])?'start':'end'
   const reference=endpoint[2].replace(/^(?:由|从|是|为)/,'')
   const value=endpoint[3].replace(/^(?:去|到|在)/,'').replace(/(?:出发|结束|即可|就好|吧)$/,'')
   if(reference&&reference!==before[role])ask(role,'提到的原地点与现有行程不同，请确认要修改的起点或终点。')
   else if(role==='end'&&/^(?:返回起点|回到起点|原地|起点)$/.test(value))ending('起点')
   else if(role==='end'&&/自由结束|就地结束/.test(endpoint[3]))ending('')
   else if(validPlace(value)&&!/^(?:时间|日期|地点)$/.test(value)){
    if(role==='start')assign('start',value)
    else ending(value)
   }else ask(role,'请说明要修改为哪个公共地点。')
   continue
  }
  if(/^(?:起点|终点|目的地)(?:不是|不要|不在|不用|不去)/.test(body)){
   ask('end','请直接说明新的起点或终点。')
   continue
  }
  if(/^(?:请|把|将)*(?:起点|出发地|终点|目的地|结束地点)(?:改到|改成|改为|换到|换成|换为|设为)$/.test(body)){
   ask('end','请提供新的起点或终点。')
   continue
  }
  if(/(?:沿)?原路(?:线)?(?:返回|折返|回去|走回去)|^(?:最后)?(?:折返|往返|返回|返程)$/.test(body)){
   ending(/(?:不|不用|不想|不必|不要)(?:沿)?原路/.test(body)?'':'起点')
   body=body.replace(/(?:沿)?原路(?:线)?(?:返回|折返|回去|走回去)(?:到?起点)?|^(?:最后)?(?:折返|往返|返回|返程)$/,'')
  }
  if(/(?:不用|无需|不想|不要|不必|不)(?:返回|回到?)(?:起点|原地|出发地|出发点|$)|自由结束|就地结束|随处结束|不设终点/.test(body)){
   ending('')
   body=body.replace(/(?:不用|无需|不想|不要|不必|不)(?:返回|回到?)(?:起点|原地|出发地|出发点|$)|自由结束|就地结束|随处结束|不设终点/g,'')
  }
  if(/^(?:参观|看|逛|购物|吃|喝|走|游览|活动)(?:完|好|结束)(?:后|之后|了)?(?:就|即可|吧)?$/.test(body))continue
  const inverted=body.match(/^(.+?)(?:是|为|作为)(起点|终点|目的地)$/)
  if(inverted&&validPlace(inverted[1])){
   if(inverted[2]==='起点')assign('start',inverted[1])
   else ending(inverted[1])
   continue
  }
  // Keep the complete clause. A quoted substring from the model can
  // otherwise consume a role marker and silently drop a gate or branch.
  const announced=body.match(/^(?:我想|请|我的)?(起始地|出发地|集合点|终止点|落脚点|最后一站)(?:是|为|设在|选在|在|到|:)(.{2,60}?)(?:出发|集合|结束|解散)?$/)
  if(announced&&validPlace(announced[2])&&!/不要|不是|改成|停留|附近|周边|然后|再去|最后到/.test(announced[2])){
   if(/起始地|出发地|集合点/.test(announced[1]))assign('start',announced[2])
   else ending(announced[2])
   continue
  }
  // Resolve unusual role phrases only with a verbatim mention in this clause.
  // Never copy an endpoint from an ungrounded response or a previous utterance.
  for(const role of ['start','end']){
   const name=model[role]
   if(!validPlace(name)||!body.includes(name)||/不在|不要|不去|不从|不是|不想|取消/.test(body))continue
   const context=body.replace(name,'@')
   if(/@(?:地铁站?|站|[A-Za-z]\d{0,2}(?:出?口|入口|出入口)|[东西南北]{1,2}(?:门|口)|入口|出口|出入口|\()/.test(context))continue
   const marker=role==='start'?/@(?:集合|碰头|会合|见面|为出发地|作为出发地)|(?:起始地|出发地|集合点)(?:是|为|设在|选在|在|:)?@/:
    /@(?:散场|解散|收尾|碰头结束|为落脚点)|(?:终止点|落脚点|最后一站)(?:是|为|设在|在|到|:)?@/
   const operation=role==='start'?'set_start':'set_end'
   const sign=role==='start'?/启程|动身|启步|启行|出发点|起始位置/:/收工|结束行程|收尾|终了|终点站|散伙|落脚|最后抵达/
   if(!marker.test(context)&&!((model.operations??[]).some(o=>o.op===operation&&o.place===name)&&sign.test(context)))continue
   if(role==='start')assign(role,name)
   else ending(name)
   body=body.replace(name,'').replace(/(?:在|去)?(?:集合|碰头|会合|见面|解散|收尾|散场)/,'')
  }
  const start=body.match(/(?:从|起点(?:是|为|设为|改为|改成|换成|改到|换到|:)?(?!附近|周围|周边|一带))(.{1,60}?)(?:出发|动身|启程|开始|走$|出来后?(?=$|先|去|到)|步行到|步行去|走到|前往|去|到|$)/)
  const bare=!start&&body.match(/^(.{2,60}?)(?:出发|启程|动身|集合|碰头|会合)/)
  if((start||bare)&&!/不(?:想|要)?从|回到?(?:起点|出发地|出发点)|返回(?:起点|出发地|出发点)/.test(body)){
   const value=(start||bare)[1].replace(/^(?:早上|上午|下午|晚上|我想|我在|打算|我|在|计划)/,'')
   if(validPlace(value)&&!/(?:时间|最早|最晚|改为|改到|改成|附近|周边|总共|步行|延长)$/.test(value)){
    assign('start',value)
    const connector=start?.[0].slice(start[0].lastIndexOf(start[1])+start[1].length)
    body=body.slice((start||bare).index+(start||bare)[0].length)
    if(connector&&/去|到|前往/.test(connector)&&body&&validPlace(body)&&!spatialMention(body)&&!categoryTerm.test(clean(body))&&!/外观|停留|入内|参观|路过|打卡|吃|喝|买|看展|休息/.test(body)){
     ending(body.replace(/(?:结束|即可)$/,''));continue
    }
   }
  }
  const stationEnd=!/(?:返回|回到?|原路|返程|终点(?:是|为)|自由结束|最后(?:到|去|抵达|在))/.test(source)&&
    body.match(/^(?:最后|再)?(?:到达|到|去|抵达|前往|步行至|走到)(.+?地铁站(?:[A-Za-z]\d{0,2}(?:出?口)?)?)$/)
  const end=body.match(/(?:返回到?|回到?|最后(?:去|到|抵达|在)|(?:终点|目的地)(?:是|为|设为|改为|改成|换成|改到|换到|:)?(?!附近|周围|周边|一带)|步行到|走到)(.+?)(?:结束|即可|$)/)??body.match(/^(?:改为|改成)?(?:改到|换到|改在|到|在)(.+?)(?:结束|收尾|解散)$/)??body.match(/^(.{2,60}?(?:地铁站|公园|广场|文化馆|车站|博物馆|门))(?:结束|收尾|解散)$/)??stationEnd
  if(end&&!spatialMention(body)&&!/^(?:外观|停留|点|去|时间|最晚|改为)/.test(end[1])&&!/外观|参观|入内|打卡|停留|拍照|烧香|礼佛|祈福|看展/.test(end[1])&&(!categoryTerm.test(clean(end[1]))||/终点|目的地|结束/.test(body))){
   const target=end[1].replace(/^(?:原来|刚才|出发时)的?(?:车站|地铁站|地铁口|站口|出发点|地方)$/,'起点')
   if(target.length<2)ask('end','请补充完整终点名称。')
   else ending(target)
   body=body.slice(0,end.index).replace(/后$/,'')
  }
  if(!body)continue
  if(swap.test(body)){
   const refs=body.match(ordinals)
   let matches=refs?refs.map(ref=>d.activities[indexOfStop(ref)]):matchingStops(body,d.activities)
   if(!refs&&!matches.length&&d.activities.length===2)matches=d.activities
   const [first,second]=matches.map(a=>d.activities.indexOf(a))
   if(matches.length===2&&first>=0&&second>=0&&first!==second){
    const temp=d.activities[first]
    d.activities[first]=d.activities[second]
    d.activities[second]=temp
    d.orderPolicy='fixed'
   }else ask('activities','请说明需要对调的两项活动。')
   continue
  }
  const explicitRemove=remove.test(body)||op?.op==='remove_activity'&&/不安排|省略|免了|作罢|算了|砍掉|拿掉|撤掉/.test(body)
  const i=indexOfStop(body,explicitRemove)
  if(explicitRemove&&!optional.test(body)){
   if(i>=0&&d.activities[i])d.activities.splice(i,1)
   else ask('activities','请说明要移除的活动名称或序号。')
   continue
  }
  const proposals=clause=>model.activities.filter(p=>(p.direct&&clause.includes(p.place)||p.action&&clause.includes(p.action))&&
   ![d.start,d.end].includes(p.place)&&!/不去|别去|不要|不是|不想|取消|无需/.test(clause))
  const change=body.match(/^(?:请把|把|将|请)?(.*?)(?:改去|改为去|换成|换去|改成去|替换为|换为|改为|改成)(.+)$/)
  if(change&&change[1]&&[before.start,before.end].includes(change[1])&&indexOfStop(change[1])<0&&validPlace(change[2])){
   if(change[1]===before.start)assign('start',change[2])
   else ending(change[2])
   continue
  }
  if(change&&!/起点|终点|时间|停留|步行|交通|出发|时长|日期|顺序/.test(change[1])&&
    !/^(?:先|返回|自由结束|回到|可选|必选|入内|路过|外观|停留|出发|结束|下午|上午)/.test(change[2])){
   const j=!change[1]&&d.activities.length===1?0:indexOfStop(change[1],true)
   const items=activityMentions(change[2],[clean(change[2])].filter(validPlace),proposals(change[2]))
   if(j<0||!d.activities[j])ask('activities','请说明要替换哪一项活动。')
   else if(items.length!==1||!validPlace(items[0].place))ask('activities','请给出要替换的新活动。')
   else add(items[0].place,change[2],stay,parsed.window,scope,j,items[0])
   continue
  }
  const existing=matchingStops(body,d.activities)
  if(stay!=null&&/^(?:请|帮我|把|将)*(?:停留|待|逗留|停靠)(?:时间|时长)?(?:改为|改成|改到|调整为|只需|延长|缩短)?$/.test(body)){
   const a=previous??(d.activities.length===1?d.activities[0]:null)
   if(a)add(a.place,body,stay,parsed.window,scope,d.activities.indexOf(a))
   else ask('stay','请说明要修改哪一项活动的停留时间。')
   continue
  }
  if(isOrdinal.test(body)&&!d.activities[i]){
   ask('activities','原行程里没有这一站，请核对活动序号。')
   continue
  }
  // User ordinals address the pre-turn order, not the digits in the ID.
  // An operation may corroborate this selection, never override an
  // explicit ordinal, name or duration. Change only the requested field.
  const ordinal=body.match(isOrdinal)
  const repeat=!ordinal&&existing.some(a=>another(a.place,body,scope))
  if(editing&&!repeat&&stay!=null&&(ordinal||existing.length)&&!visitMode(body,stay)&&
     !parsed.window?.from&&!parsed.window?.to&&!/各站|每站|都停留|再加|新增|去一|增加一/.test(body)){
   const byIndex=ordinal?before.activities[number(ordinal[1])-1]:null
   const refs=matchingStops(body,before.activities)
   if(ordinal&&!byIndex||refs.length&&byIndex&&!refs.some(a=>a.id===byIndex.id)||!byIndex&&refs.length!==1){
    ask('stay','站序与活动名称不一致或有多个匹配，请确认要修改的站。');continue
   }
   const target=byIndex??refs[0]
   const current=d.activities.find(a=>a.id===target.id)
   const proposal=model.operations?.find(o=>o.op==='update_activity_stay'&&o.target===target.id&&o.stay===stay)
   if(!current||current.visit==='pass'||!Number.isInteger(stay)||stay<1||stay>1440){
    ask('stay','请核对这项活动和停留时间。');continue
   }
   current.stay=proposal?.stay??stay
   current.staySource='user'
   previous=current
   continue
  }
  if((isOrdinal.test(body)||/最后一站/.test(body))&&i>=0){
   const j=existing.length===1?d.activities.indexOf(existing[0]):i
   if(d.activities[j]){
    const a=d.activities[j]
    add(a.place,body,stay,parsed.window,scope,j)
    if(existing.length&&!/停留|改为\d/.test(body)){
     const position=/最后一站/.test(body)?d.activities.length-1:i
     if(position<d.activities.length){d.activities.splice(j,1);d.activities.splice(position,0,a);d.orderPolicy='fixed'}
     else ask('activities','请核对活动的站序。')
    }
   }
   continue
  }
  if(stay&&/每站|每个|每处|各站|^各(?:停留|逗留|逛|待|呆)/.test(body)){
   for(const [index,a] of d.activities.entries())add(a.place,body,stay,{},scope,index)
   continue
  }
  if(!repeat&&existing.length>1&&existing.every(a=>a.place===existing[0].place)){
   ask('activities','有多项'+existing[0].place+'，请用站序说明要修改哪项活动。')
   continue
  }
  if(!repeat&&stay!=null&&existing.length&&!/再加|新增|加一|增加一|^(?:再)?去/.test(body)){
   if(existing.length===1)add(existing[0].place,body,stay,parsed.window,scope,i)
   else ask('stay','请用站序明确要修改哪项活动的停留时间。')
   continue
  }
  if(/^(?:请|把|将|我想|想|帮我)*(?:出发时间|时间|总时长|总时间|日期|出发日期|出发|总计|全程|行程时长)?(?:改为|改成|换成|改到|延长到?|缩短到?|再加|增加|减少|多加|再?多给我|再?多留给我|再?多留出)?(?:出发)?$/.test(body))continue
  const mentions=activityMentions(body,splitNames(body),proposals(body))
  if(!mentions.length&&existing.length)mentions.push(...existing.map(a=>({place:a.place})))
  if(!mentions.length&&stay!=null){
   if(previous)mentions.push({place:previous.place})
   else if(d.activities.length===1)mentions.push({place:d.activities[0].place})
   else ask('stay','请注明要修改哪一站的停留时间。')
  }
  for(const semantic of mentions){
   const name=semantic.place
   if(!validPlace(name))continue
   if(scopedEdit&&!before.activities.some(a=>a.place===name)&&!hasAddEvidence(body,semantic))continue
   if(!categoryFor(name)&&mentioned.some(a=>a.place===name)&&/^(?:再)?去/.test(body))throw Object.assign(Error('同一地点出现多次，请在清单里确认。'),{code:'INTENT_INVALID',status:422})
   let local=mentions.length>1&&!body.includes('各')?name:body
   const photo=local.match(/拍拍?照|摄影|拍照片/)?.[0]
   if(photo&&/(?:公园|园林|景区|馆|博物院)$/.test(name)){
    semantic.action=photo
    if(!visitMode(local)&&exitCue.test(parts[partIndex+1]??''))local+='入内'
   }
   if(semantic?.required===false&&/有余力|看情况|来不及就算|没空就算|时间充裕|不一定去|可略过/.test(body))local+='可选'
   const nearby=semantic?.searchScope==='near_end'&&/快到|临近终点|到站前|抵达前/.test(body)?'near_end':
     semantic?.searchScope==='near_start'&&/刚出发|一出站|出发时|刚下车/.test(body)?'near_start':null
   add(name,local,mentions.length===1||body.includes('各')?stay:undefined,parsed.window,scope??nearby,undefined,semantic)
  }
 }
 if(relativeStart!=null){
  setOffset(relativeStart)
  explicit.add('relative')
 }else if(immediate&&!period&&!earlier.vagueDeparture&&!seen.has('depart')&&
    (!seen.has('date')||/今天|今日/.test(normalizedTime)&&d.date===new Date(now()+28800000).toISOString().slice(0,10))){
  // Same five-minute review allowance as the existing 即将出发 button.
  // “今天” refers to the time of asking, even if review crosses midnight.
  seen.delete('date')
  setOffset(5)
  explicit.add('now')
 }
 if(period&&!seen.has('depart')){
  if(period==='饭点')ask('depart','“饭点”可能指不同时间，请确认几点出发。')
  else{
   assign('depart',/早|上午/.test(period)?'09:00':period==='下午'?'14:00':/晚/.test(period)?'18:00':'12:00')
   suggestDeparture?.(period)
  }
 }
 if(d.activities.length>4)ask('activities','已保留全部 '+d.activities.length+' 项活动，请选择最多四项再匹配地点。','count')
 if(editing&&!seen.has('endMode')&&/(?:终点|目的地).{0,6}(?:改|换)|(?:在|到).{2,60}(?:结束|收尾)(?:吧|了)?$/.test(source)&&!/(?:不用|无需|不要|不必|不想)回/.test(source))ask('end','未能确定新的终点，本次保留原条件，请核对地点。')
 if(endpointRole)ask('end','请提供新的终点。')
 if(/(?:先去|先到)(?:哪[个家处里项]|谁)(?:都行|都成|都可以|无所谓)|(?:顺序|先后)(?:随你|你来|你定|你安排|你决定)|顺序不限|顺序随意|顺序随便|不分先后|都可以先|先后无所谓|顺序无所谓|顺序可(?:以)?优化|自由排序|顺序你定|怎么顺路怎么走/.test(source)||
    model.orderPolicy==='flexible'&&/随你|都行|无所谓|顺路优先|你安排|你来排|你决定/.test(source))d.orderPolicy='flexible'
 else if(ordered.test(source)||photoExit.test(source)||mentioned.length>1&&/(?:再|然后|之后|接着|随后)/.test(source.replace(/(?:有空|来得及|有时间|顺路|时间够)(?:的话)?再/g,''))||
    model.orderPolicy==='fixed'&&mentioned.length>1&&/按次序|排在|跟着|之后|接下来/.test(source)){
  d.orderPolicy='fixed'
  if(mentioned.length>1&&mentioned.every(a=>d.activities.includes(a))){
   let cursor=0
   d.activities=d.activities.map(a=>mentioned.includes(a)?mentioned[cursor++]:a)
  }
 }
 d.orderPolicy??=before.activities.length?'fixed':'flexible'
 for(const role of ['start','end'])if(seen.has(role)&&d[role]!==before[role])d[role]=originalSpan(text,d[role])
 for(const a of d.activities){
  if(a.type!=='category'&&!before.activities.some(b=>b.id===a.id&&b.place===a.place))a.place=originalSpan(text,a.place)
 }
 if(seen.has('latest'))d.latestSource='user'
 if(d.durationMinutes&&d.depart&&(!d.latest||d.latestSource==='derived')){d.latest=timeLabel(asMin(d.depart)+d.durationMinutes);d.latestSource='derived'}
 return explicit
}
