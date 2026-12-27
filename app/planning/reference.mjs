// Ordinary planning is not a promotion into activity_reviews. No supplied verification flag is trusted.
import {pointDistanceMeters} from './protocol.mjs'
import {check,deadline,quickReserve} from './validate.mjs'
import {categoryFor} from './categories.mjs'
import {quickProfile,quickDurationHint,TRANSIT_HINT_METERS} from './client.mjs'
import {diyEvidence,diyFeatures,legacyTags,diversePool,suggestedStay} from './preference.mjs'
import {localStory,personalizeGuide,guideAlias,streetContext} from './knowledge.mjs'
import {craftEvidence} from './interests.mjs'
import {addressDistricts,boundIntent,campusExpansion,districtAlias,districtName,expandedName,explicitType,
 facility,gateOf,hintIssue,inBeijing,isExit,label,publicQuery,roleOf,station} from './place-intent.mjs'
export const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date())
// These are questions and practical suggestions only. A category cannot
// establish historical facts or support a recommendation as a verified site.
const observations={
 food:['餐饮休息','菜单上有哪些当季菜？','按自己的口味、预算选择。','看看菜单与取餐方式。','先确认营业和等位情况。'],
 hutong:['胡同街巷','两边的院门相隔多远？','门的间距可以帮助估计街巷尺度。','比较两处门洞的大小。','给住户和骑车人留出空间。'],
 market:['市集观察','摊位与通道如何分布？','可沿公共通道辨认分区。','找找标示分区的招牌。','开市时间未知，注意避让装卸车辆。'],
 timed:['分时市集','有标明开市时间吗？','先看现场公告，再决定是否停留。','看看有没有可折叠的摊架。','请避开运货通道。'],
 produce:['果蔬市场','今天有哪些时令菜？','价签是了解本地食材的线索。','比较蔬菜的计量单位。','给挑选和结账的人留出位置。'],
 flower:['花鸟市场','摊架怎样安排采光？','可以从外侧比较陈列高度。','观察遮阴设施的摆放。','请勿随意触碰或投喂。'],
 history:['建筑观察','有注明建筑年代的标牌吗？','现场介绍可帮助确认建筑用途。','从街边观察门额与屋脊。','仅在开放区域停留。'],
 arch:['牌楼观察','额枋上写了什么？','可以对照路名辨认方位。','看牌楼的正面朝向哪条街。','避免站在车道上取景。'],
 museum:['展馆观察','入口有当期展讯吗？','展讯可帮助判断是否值得另约参观。','留意海报中的年份与人物。','临展、票务和开放时间请查馆方公告。'],
 garden:['园林观察','哪些路段有树荫？','可找适合短暂休息的位置。','比较步道宽窄和遮阴变化。','留意园门开放时间。'],
 water:['滨水观察','从步道能看到水面吗？','可以寻找岸线转折处。','在护栏内侧辨认对岸轮廓。','亲水条件未知，请勿靠近水缘。'],
 craft:['工艺观察','能辨认出哪些材质？','可以从接缝观察制作方法。','若有展示，比较两件作品的纹理。','拍照或触摸前请先询问。'],
 transit:['交通节点','出口编号和路牌一致吗？','用站名和出口标识确认方位。','核对街道方向与地面标志。','请勿停在出入口正中。'],
 shop:['街边店铺','两侧店铺分别卖什么？','可以从招牌辨认店铺类别。','比较橱窗与沿街招牌。','如需进店，先确认营业情况。'],
 other:['方位参照','这里的用途未核实。','可用作行程中的位置参照。','对照门牌和附近的路名。','选择不影响通行的位置停留。']
}
function observationType(p){
 const {name}=p,code=String(p.typecode??'')
 if(p.kind==='food'||code.startsWith('05'))return 'food'
 if(code.startsWith('1505')||/地铁|公交|站$/.test(name)||/地铁|公交车站/.test(p.type))return 'transit'
 if(/(?:胡同|老街|街巷|大街)$/.test(name))return 'hutong'
 if(/(?:牌楼|牌坊)$/.test(name))return 'arch'
 if(/(?:博物馆|博物院|美术馆|展览馆|陈列馆|纪念馆)$/.test(name))return 'museum'
 if(/(?:早市|夜市)$/.test(name))return 'timed'
 if(/(?:菜市场|菜场|农贸市场|果蔬市场)$/.test(name))return 'produce'
 if(/(?:花鸟|花卉)(?:市场|市集)$/.test(name))return 'flower'
 for(const type of ['craft','market','water','garden']){
  const rule=themes[type]
  if(rule.match.test(name)&&!rule.exclude.test(name))return type
 }
 if(code.startsWith('0610'))return 'market'
 if(code.startsWith('06'))return 'shop'
 if(themes.history.code.test(code)||/(?:会馆|故居|旧址|书院|古迹|寺|庙|宫)$/.test(name))return 'history'
 return 'other'
}
export function describe(p,visit,date,source,query){
 const mock=source!=='amap_live'
 const notes=[mock?'参考 · 合成样本，不可导航。':p.hasEntrance?'参考 · 高德提供导航入口，未核实现场通行。':'参考 · 高德仅提供地点位置，可能偏离实际入口。']
 const relation=query&&placeRelation(query,p,visit)
 if(relation==='outside_component')notes.unshift('请确认 · '+p.name+'是正阳门的组成部分。本次只安排这一处外观。')
 if(relation==='site_alias')notes.unshift('请核对 · “'+query+'”对应的场所名称为“'+p.name+'”。')
 if(relation==='facility_complex')notes.unshift(complexNotice)
 const conflict=p.inaccessible===true||p.closed===true||p.closedToday&&p.openDate===date&&visit==='inside'
 if(conflict)notes.push('冲突 · 已知关闭或不可达，不能选择。')
 if(visit==='outside'){
  if(!mock&&p.themeHint)notes.push('参考 · '+(p.themeSupported?'本站资料提供主题线索。':'高德地点名称或类型提供主题线索。')+p.themeHint)
  notes.push('未知 · '+(unitNotes[p.historyKind]??'公共站位、遮挡及通行限制。场馆营业时间不代表街道开放。'))
  if(p.closedToday&&p.openDate===date)notes.push('参考 · 场馆今日关闭，不安排入内。')
 }else if(visit==='inside'){
  if(p.open&&p.openDate===date)notes.push('参考 · '+(mock?'模拟时段 ':'高德今日营业时段 ')+p.open)
  else notes.push('未知 · 出行日营业时间未确认。')
  notes.push(p.kind==='food'?'未知 · 餐段供应、排队和最后点单。':'未知 · 入场、票务和预约条件需以现场通知为准。')
 }else notes.push('未知 · 具体出入口和当日通行条件。')
 return {id:p.id,name:p.name,address:p.address||'',source:mock?'合成示例':'高德 POI',admitted:!conflict,notes,...(relation?{relation}:{}),...(query==='大栅栏'&&relation?{adname:p.adname,typecode:p.typecode}:{})}
}
export function enrich(p,source,preference){
 const simulated=source!=='amap_live'||!!p.simulated||!!p.mock
 const story=!simulated&&localStory(p)
 if(story){
  const {names,district,districts,nearby,shortName,shortNameContext,requiresDistrict,gates,...facts}=structuredClone(story)
  const guide=personalizeGuide({...facts,publicTitle:names[0],simulated:false,verified:true},preference)
  const heading=guide.level==='basic'?'地点名录':'地点导览'
  return {...p,guide,content:heading+' · '+(guide.intro||guide.label||p.name)+'（据'+guide.source.title+'）'}
 }
 const [label,question,reason,observe,tip]=observations[observationType(p)]
 const intro=simulated?'模拟地点。'+question:label+' · 暂无本站的独立资料，沿革与特色未核实。'
 const guide={simulated,verified:false,tags:[],kind:'point',label,intro,observe,tip,...(simulated?{reason}:{})}
 if(!simulated&&!p.cluster&&(p.kind==='food'||/^05/.test(p.typecode))){
   const context=streetContext(p.address,p.adname)
   if(context)guide.context=context
 }
 return {...p,guide,content:simulated?'合成示例 · '+intro:intro}
}
export function publicPoint(p){
 return p.coordinate_system==='GCJ-02'&&Number.isFinite(p.lng)&&Number.isFinite(p.lat)&&
   p.lng>=115&&p.lng<=118&&p.lat>=39&&p.lat<=42&&!/(永久停业|永久关闭|已拆除|已注销)/.test(p.name)
}
// Keep the actual exit or gate. A station building, a nearby shop or another
// letter/number must never stand in for an exit explicitly requested.
const gateName=s=>s.replace(/^北京市?(?=.{3,}(?:门|入口)$)/,'')
 .replace(/门(?:入口|出入口)$/,'门').replace(/(\d+)号门$/,'$1门')
// Only alternative spellings of the SAME gate are searched. The original
// query is used again at matching time, including its number and direction.
function gateQueries(query){
 const words=[query]
 const parts=query.normalize('NFKC').trim().match(/^(.+?(?:[东西南北]{1,2}|正|主)第?)([一二三四五六七八九十\d]{1,3})号?门$/)
 if(!parts)return words
 const n=Number(numericLabel(parts[2]+'门').slice(0,-1))
 if(!Number.isInteger(n)||n<1||n>99)return words
 const d='零一二三四五六七八九'
 const cn=n<10?d[n]:(n>=20?d[Math.floor(n/10)]:'')+'十'+(n%10?d[n%10]:'')
 for(const ending of [cn+'门',String(n)+'门',cn+'号门',n+'号门']){
  const word=parts[1]+ending
  if(publicQuery(word)&&!words.some(w=>label(w)===label(word))&&gateName(numericLabel(word))===gateName(numericLabel(query)))words.push(word)
  if(words.length===3)break
 }
 return words
}
// Single-keyword compatibility for quick and legacy requests.
export function placeKeyword(query){
 const term=query.normalize('NFKC').trim().replace(/^[“「《]|[”」》]$/g,'').replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu,'')
 if(term==='西单图书大厦')return '北京图书大厦'
 if(term==='西什库教堂')return '西什库北堂'
 const city=term.match(/^北京市?/)?.[0]??''
 const {area,body}=districtName(term.slice(city.length).replace(/[·•—–-]/g,''))
 if(!facility.test(body))return term
 return area?city+area+body:term
}
// Only full alternate names of a known subject qualify. A generic furnace,
// another furnace number, entrance or neighbouring business is not an alias.
export function shougangSubject(name){
 const short=label(name).replace(/^首钢园?/,'')
 if(/^(?:三|3)号?高炉$/.test(short))return '三高炉'
 return /^(?:秀池|群明湖)$/.test(short)?short:null
}
function parkSubjectEvidence(subject,p){
 return p.adname==='石景山区'&&shougangSubject(p.name)===subject&&
   (/^(?:11|19|14)/.test(p.typecode)||/景点|风景|遗址|遗产|湖泊|水系|地名/.test(p.type))&&
   !/^(?:05|06|09|10|15)/.test(p.typecode)&&!/商店|餐饮|酒店|超市|学校/.test(p.type)&&
   !categoryConflict(subject,p)
}
// Each item is a separate metered keyword. This never makes a request or
// increases the available budget. Recheck hints even from bid-local memory.
export function searchTerms(query,visit,intent){
 if(!publicQuery(query))return []
 const words=[query],name=label(query)
 if(specific(query))return gateQueries(query)
 const subject=shougangSubject(name)
 if(subject)return name===subject?words:[query,subject]
 const normalized=placeKeyword(query)
 if(label(normalized)!==name&&publicQuery(normalized))words.push(normalized)
 const alias=guideAlias(query)
 if(alias&&!landmarks.has(name)&&!words.some(w=>label(w)===label(alias)))words.push(alias)
 const info=boundIntent(query,visit,intent)
 const types=Array.isArray(info?.possible_types)?info.possible_types:[]
 const hints=Array.isArray(info?.search_hints)?info.search_hints.slice(0,2):[]
 if(types.includes('地铁站')&&!explicitType(query))hints.push(query+'地铁站')
 for(const hint of hints){
  if(words.length===3)break
  if(!hintIssue(query,hint,roleOf(visit),types)&&!words.some(w=>label(w)===label(hint)))words.push(hint.trim())
 }
 const {area,body}=identity(query)
 if(words.length<3&&area&&body==='文化馆'&&roleOf(visit)!=='activity')words.push(area+'文化中心')
 return words
}
// An exterior of a named component is never an alias for the whole site.
const landmarks=new Set(['正阳门','正阳门箭楼','正阳门城楼','恭王府','恭王府博物馆','西单图书大厦','西什库教堂'])
const complexNotice='非馆名精确匹配，请确认是否接受整个中心作为步行到达点。'
// A district-level centre can be an alternative walking endpoint. Neither
// containment nor access to the requested hall follows from these fields.
function districtCentre(query,p){
 const {area,body}=identity(query)
 if(!area||body!=='文化馆'||p.adname!==area||p.closed||p.inaccessible)return false
 if(label(p.name).replace(/^北京市?/,'')!==area+'文化中心')return false
 if(p.typecode!=='140800'||p.type&&!/文化宫|文化中心|文化馆/.test(p.type))return false
 if(categoryConflict(body,p)||/分馆|分中心|入口|出口/.test(p.type))return false
 if(typeof p.address!=='string')return false
 const address=numericLabel(p.address)
 return /(?:路|街|巷|胡同|道|里|村|弄|大院)[甲乙丙丁]?\d+号/.test(address)&&
   !/停车|出入口|入口|出口|分馆|分中心/.test(address)&&
   !(address.match(addressDistricts)??[]).some(d=>d!==area)
}
export function placeRelation(query,p,visit){
 const name=label(query),value=label(p.name)
 const subject=shougangSubject(name)
 if(subject&&name!==value&&parkSubjectEvidence(subject,p))return 'site_alias'
 if((visit==='start'||visit==='end')&&value.endsWith('文化中心')&&districtCentre(query,p))return 'facility_complex'
 if(name==='正阳门'&&visit==='outside'&&/^正阳门(?:城楼|箭楼)$/.test(value))return 'outside_component'
 if(name==='大栅栏'&&value==='北京大栅栏'&&visit==='outside'&&p.adname==='西城区'&&p.typecode==='061000')return 'site_alias'
 if(name==='恭王府'&&value==='恭王府博物馆')return 'site_alias'
 if(name==='西什库教堂'&&visit==='outside'){
  // 北堂主教府、配楼、停车场与教堂不是同一个目标。
  const address=label(p.address??'')
  const church=/^(?:北京|天主教(?:北京(?:总)?教区)?)?西什库(?:天主教堂|天主堂|教堂|主教座堂|北堂)(?:北堂|西什库教堂)?$/
  if(/西什库大街33号(?![0-9])/.test(address)&&(church.test(value)||/^(?:天主教北京(?:总)?教区)?北堂(?:西什库教堂)?$/.test(value)))return 'site_alias'
 }
 if(name==='西单图书大厦'){
  const address=(p.address??'').normalize('NFKC').replace(/\s+/g,'')
  if(value==='北京图书大厦西单店'||value==='北京图书大厦'&&
    /^(?:北京市?)?(?:西城区)?(?:西长安街街道)?西长安街17号(?:\(西单地铁站[^()]*\))?$/.test(address))return 'site_alias'
 }
 return null
}
export function specific(s){
 return !!gateOf(s)
}
const numericLabel=s=>label(s).replace(/(?<=第)[零〇一二三四五六七八九十]+|[零〇一二三四五六七八九十]+(?=号|门$)/g,word=>{
 const digit=c=>'零一二三四五六七八九'.indexOf(c==='〇'?'零':c)
 const pair=/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(word)
 if(pair)return String((pair[1]?digit(pair[1]):1)*10+(pair[2]?digit(pair[2]):0))
 return word.includes('十')?word:[...word].map(digit).join('')
})
function identity(s){
 const full=numericLabel(s).replace(/^地铁(.+?)站/,'$1地铁站')
 const local=full.replace(/^北京市?(?=.{3,}$)/,'')
 // Keep the city as part of a station or institution name (e.g. 北京南站).
 const region=districtName(local)
 const prefixed=region.area||full.startsWith('北京市')&&!facility.test(local)
 return {full,area:region.area,body:prefixed?region.body:full}
}
const transit=p=>p.typecode?/^1505\d\d$/.test(p.typecode):/地铁/.test(p.type)
const notMetro=/公交|停车|餐饮|商店|商场|购物|酒店|火车站|汽车站|医院|学校|科教文化|药店|卫生间|售票/
function accessConflict(wanted,value,type){
 const direction=s=>{
  const text=s.replace(/出入口/g,'')
  return Number(/入口|进站口/.test(text))-Number(/出口|出站口/.test(text))
 }
 const need=direction(wanted)
 return need!==0&&(direction(value)===-need||direction(type??'')===-need)
}
function metroIdentity(want,value,p){
 if(notMetro.test(p.type)||p.typecode&&!transit(p)&&!(/^99/.test(p.typecode)&&/地铁/.test(p.type)))return null
 const exitType=/入口|出口|进站口|出站口/.test(p.type)
 // Some station POIs omit the station suffix. Never extend a bare name
 // to a particular exit, or treat a typed exit as the station building.
 if(value===want[1]&&transit(p)&&!isExit(want)&&!exitType)
  return {strong:true,reason:'站名主体与地铁站类别相符。'}
 const hit=station(value)
 if(!hit||hit[1]!==want[1]||exitType&&!isExit(hit))return null
 if(hit[2]==='站'&&!transit(p))return null
 if((want[3]&&want[3]!==hit[3])||(want[4]&&want[4]!==hit[4])||isExit(want)&&!isExit(hit))return null
 if(accessConflict(want[0],hit[0],p.type))return null
 if(!isExit(want)&&isExit(hit))return {exit:true,reason:'同站出入口，请确认是否在这里出发或到达。'}
 if(isExit(want)&&!want[3]&&!want[4])return {reason:'请确认具体出入口。'}
 return {strong:transit(p)||!p.typecode&&!p.type&&!!p.address,reason:isExit(hit)?'站名及指定出入口相符。':'站名与地铁站主体相符。'}
}
const cultural=/(?:文化馆|文化宫|文化中心|文化活动中心|博物馆|博物院|图书馆|美术馆|展览馆|科技馆|纪念馆|艺术馆|档案馆)$/
const ancillary=/停车|售票|检票|卫生间|游客服务|公交车站|公交站|地铁站|出入口|充电站/
function categoryConflict(name,p){
 if(!ancillary.test(name)&&(/^(?:1505|1507)/.test(p.typecode)||ancillary.test(p.type)||ancillary.test(p.name)))return true
 if(cultural.test(name)&&(/^(?:05|06|09|10|15)/.test(p.typecode)||/餐饮|商店|购物|酒店|住宿|培训机构|学校|传媒机构|出版社|科研机构|报社/.test(p.type)))return true
 if(/(?:文化馆|文化宫|文化中心|文化活动中心)$/.test(name)&&/图书馆|博物馆|美术馆|档案馆|纪念馆/.test(p.type))return true
 if(/(?:公园|园林|游乐园|游乐场|动物园|植物园|景区|寺庙|故居|教堂|胡同|寺|桥|宫)$/.test(name)&&
    (/^(?:05|06|10|15)/.test(p.typecode)||/餐饮|商店|酒店|住宿|医院|药店|培训机构/.test(p.type)))return true
 return false
}
// A formal match needs independent corroboration. A shared address, branch
// suffix or park prefix alone can only prompt for confirmation.
function nameIdentity(query,wanted,value,p,visit,address){
 const {body:name,full}=wanted
 const same=name===value.body
 const relation=placeRelation(query,p,visit)
 if(relation==='site_alias'&&shougangSubject(name))
   return {reason:'石景山区内主体名称相符，园区前缀或写法有差异，请核对地点与地址。'}
 if(relation==='facility_complex')return {relation,reason:complexNotice}
 const typed=/^\d{6}$/.test(p.typecode)||!!p.type
 const located=!!(address||p.adname)
 if(name==='大栅栏'){
  if(!(same&&p.adname==='西城区'&&p.typecode==='061000')&&!relation)return null
  return {strong:true,reason:'西城区商业街，名称与类别相符。'}
 }
 if(landmarks.has(name)){
  if(/^(?:05|07|08|09|10|15)\d{4}$/.test(p.typecode)||name!=='西单图书大厦'&&/^06\d{4}$/.test(p.typecode)||
     /公交|地铁|停车|售票|献血|餐饮|住宿|酒店/.test(p.type))return null
  if(relation==='outside_component')return {reason:'仅为该地标的一部分，请确认外观对象。'}
  if(relation)return {reason:'名称可能为同一地点的别称，请确认。'}
  if(!same)return null
 }
 if(specific(name)){
  if(gateName(name)!==gateName(value.body)||accessConflict(name,value.body,p.type)||
     /^(?:05|06|07|09|10|15)\d{4}$/.test(p.typecode)||/停车|售票|公交|商店|地铁|车行专用/.test(p.type))return null
  return {strong:typed||located,reason:'名称、方位和门号相符。'}
 }
 if(categoryConflict(name,p))return null
 if(wanted.area&&name==='文化馆'&&/分馆|分中心|支馆/.test(value.body))return null
 if(/(?:路|街|巷|胡同|道)\d+号(?:院)?$/.test(name)&&address&&identity(address).body===name){
  return {reason:'公开地址一致，请核对实际地点。'}
 }
 if(!same){
  if(typed&&p.adname&&guideAlias(query)===p.name&&localStory(p))
   return {reason:'地点资料收录了这个别称，请核对名称、地址和到达点。'}
  if((visit==='start'||visit==='end')&&p.adname&&typed&&!specific(value.body)){
   const story=localStory(p)
   const aliases=story?.campus?[...story.names,story.shortName].filter(Boolean).map(label):[]
   if(aliases.includes(name)&&aliases.includes(value.body))
    return {reason:'园区资料收录了这个别称，请先确认地址和到达点。'}
  }
  if(name.length>=2&&!venue.test(name)&&!street.test(name)&&!name.endsWith('桥')){
   const branch=p.name.normalize('NFKC').match(/^(.+?)\(([^()]{1,24}店)\)$/)
   if(branch&&identity(branch[1]).body===name&&/^(?:05|06|09)/.test(p.typecode))return {reason:'找到同名门店，请确认分店及地址。'}
  }
  if(!venue.test(name))return null
  const hall=p.name.normalize('NFKC').match(/^(.+?)\((新馆|旧馆|总馆|[东西南北]馆|[^()]{0,16}分馆|[^()]{1,16}馆区)\)$/)
  if(hall&&cultural.test(name)&&identity(hall[1]).body===name&&typed)return {reason:'场馆带有馆区标记，请核对具体馆址。'}
  const park=p.name.normalize('NFKC').match(/^(.+?(?:园区|公园|园林|景区))\s*[-·—]\s*(.+)$/)
  if(park&&identity(park[2]).body===name&&typed)return {reason:'园区内有同名场馆，请核对实际地点。'}
  if(value.body==='北京'+name||name==='北京'+value.body||
     name.endsWith('宫')&&value.body===name+'博物院'||value.body.endsWith('宫')&&name===value.body+'博物院'){
   return typed||located?{reason:'场馆全名有差异，请核对地址及类别。'}:null
  }
  return null
 }
 if(wanted.area&&facility.test(name)&&!value.area)return null
 if(cultural.test(name)&&!(/^14/.test(p.typecode)||/文化馆|博物|美术馆|图书馆|文化宫|文化活动|展览馆|科教文化/.test(p.type)))
  return {reason:'名称相符，场馆类别仍需核对。'}
 if(wanted.area&&facility.test(name)&&(!address||!p.adname))
  return {reason:'场馆名称相符，地址或行政区信息不完整。'}
 if(value.area&&!wanted.area&&facility.test(name))return {reason:'请核对所指的区属场馆。'}
 return {strong:typed||located,reason:full===value.full?'名称与地点资料相符。':'规范化名称与地点资料相符。'}
}
// A typed station is a possible interpretation of a bare endpoint, never
// evidence that it is the venue. An explicitly named station uses the
// stricter metroIdentity path, including exit letters and directions.
function possibleTarget(wanted,value,p,visit,hints,info,address,stationAreas){
 const name=wanted.body
 if(specific(name)||explicitType(name)||landmarks.has(name)||name==='大栅栏'||name.length<2)return null
 if(transit(p)){
  if(roleOf(visit)==='activity'&&!info?.possible_types?.includes('地铁站'))return null
  const hit=station(value.body)
  if(notMetro.test(p.type)||/入口|出口|进站口|出站口/.test(p.type)||
    value.body!==name&&(!hit||hit[1]!==name||isExit(hit)))return null
  return {alternative:true,reason:'同名地铁站，未必是你说的地点。请确认是否选车站。'}
 }
 if(categoryConflict(name,p)||specific(value.body)||!p.typecode||!p.adname||!address)return null
 const campus=value.body.replace(/(?<=大学)(?:本部|校本部|[\p{Script=Han}]{0,8}校区)$/u,'')
 if(campus.endsWith('大学')){
  if(!hints.has(campus)||!campusExpansion(name,campus)||
     !(/^1412/.test(p.typecode)||/^14/.test(p.typecode)&&/高等院校|大学|高校/.test(p.type))||
     /附属|医院|培训|中学|小学|幼儿园|研究所|学院楼/.test(p.type))return null
  return {alternative:true,reason:'可能是高校简称，请核对学校全名、校区和地址。'}
 }
 const suggested=hints.has(label(p.name))
 const area=districtAlias(wanted.full,value.full)
 const sameArea=stationAreas.has(area)&&info?.possible_types?.some(t=>['游乐园','景区','公园'].includes(t))
 if(area&&(suggested||sameArea)&&p.adname===area&&/^(?:08|11)/.test(p.typecode)&&/游乐园|游乐场|游乐设施|游乐场所|公园/.test(p.type||p.name))
  return {alternative:true,reason:'同类场所，别名关系尚未核实，请确认名称和地址。'}
 if(!expandedName(name,value.body)||/^(?:05|07|09|10|15)/.test(p.typecode))return null
 const local=value.body.replace(/^北京市?/,'')
 if(!suggested&&!(local.startsWith(name)&&/^(?:11|12|14|19|0610)/.test(p.typecode)))return null
 if(/^06/.test(p.typecode)&&!/^0610/.test(p.typecode)&&!/购物中心|商场/.test(p.type))return null
 return {alternative:true,reason:'名称可能是简称或相关地标，请核对类别、地址和到达点。'}
}
export function inspectPlaces(query,hits,visit,intent){
 const wanted=identity(query)
 const rejected=[]
 if(!wanted.body)return {matches:[],rejected,status:'none'}
 const want=station(wanted.body)
 const subject=shougangSubject(wanted.body)
 const info=boundIntent(query,visit,intent)
 const hints=new Set(searchTerms(query,visit,info).slice(1).map(label))
 // A district named in a recreational venue can be corroborated by an
 // independently matched station. Never manufacture a venue from it.
 const stationAreas=new Set()
 if(info?.ambiguous&&!want&&!specific(query)&&!explicitType(query)){
  for(const p of hits){
   if(!p?.adname||!p.poi_id||typeof p.name!=='string'||!transit(p)||p.closed||p.inaccessible||!publicPoint(p)||!inBeijing(p))continue
   if(metroIdentity(station(wanted.body+'地铁站'),identity(p.name).body,p)?.strong)stationAreas.add(p.adname)
  }
 }
 const matches=[],complexes=[],seen=new Set()
 for(const p of hits){
  const reject=reason=>rejected.push({name:typeof p?.name==='string'?p.name:'',typecode:p?.typecode??'',type:p?.type??'',reason})
  if(!p||typeof p.name!=='string'||!p.name.trim()||Object.hasOwn(p,'poi_id')&&(typeof p.poi_id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(p.poi_id))||
     p.typecode!=null&&!/^\d{6}$/.test(p.typecode)){reject('标识、名称或类别格式不正确');continue}
  if(p.inaccessible||p.closed||/永久停业|永久关闭|永久歇业|已拆除|已注销|禁止通行/.test(p.name)){reject('已知关闭或不可达');continue}
  if(!publicPoint(p)||!inBeijing(p)){reject('坐标、城市或行政区不符');continue}
  if(subject&&!parkSubjectEvidence(subject,p)){reject('缺少石景山区、主体名称或地标类别依据');continue}
  const value=identity(specific(query)&&p.parent&&p.gateVenue?p.gateVenue+p.name:p.name)
  const address=typeof p.address==='string'&&!/^(?:无|暂无|\[\]|-+)$/.test(p.address.trim())?p.address.trim():''
  const area=wanted.area||value.area
  const addressArea=address&&identity(address).area
  if(area&&[value.area,p.adname,addressArea].some(a=>a&&a!==area)){reject('地点限定的行政区不符');continue}
  const metro=want&&(want[2].startsWith('地铁')||isExit(want)||transit(p))
  const match=metro?metroIdentity(want,value.body,p):nameIdentity(query,wanted,value,p,visit,address)??
    possibleTarget(wanted,value,p,visit,hints,info,address,stationAreas)
  if(!match){
   reject(specific(query)?'指定出入口、方位、编号或类别不符':metro?'车站主体或地铁类别不符':
    categoryConflict(wanted.body,p)?'地点类别不符或属于附属设施':'缺少名称、主体或别名关联依据')
   continue
  }
  if(area&&area!==p.adname&&area!==addressArea&&!value.area){reject('缺少行政区依据');continue}
  if(area&&area!==p.adname&&area!==addressArea)match.strong=false
  if(p.poi_id&&!p.typecode&&!p.type)match.strong=false
  const key=p.poi_id||p.id||JSON.stringify([value.full,p.lng,p.lat,address,p.adname])
  if(seen.has(key)){reject('重复地点');continue}
  seen.add(key)
  if(match.relation==='facility_complex'){
   complexes.push({...p,relation:match.relation,matchConfidence:'possible',matchReason:match.reason})
   continue
  }
  matches.push({p,...match})
 }
 if(!matches.length)return {matches:complexes,rejected,status:complexes.length>1?'ambiguous':complexes.length?'related':'none'}
 for(const p of complexes)rejected.push({name:p.name,typecode:p.typecode,type:p.type,reason:'已有场馆候选，不用所属建筑替代'})
 const subjects=matches.filter(m=>!m.exit)
 const ambiguous=subjects.length>1||!!info?.ambiguous&&!explicitType(query)&&!specific(query)
 const ranked=matches.sort((a,b)=>Number(label(a.p.name)!==label(query))-Number(label(b.p.name)!==label(query)))
  .map(({p,strong,exit,reason,alternative})=>{
   const high=!ambiguous&&!!strong
   const matchReason=ambiguous&&!exit&&!alternative&&strong?'存在多个可能解释，请核对地址和类别。':
    !high&&strong===false?'信息不足以自动确认，请核对名称、地址及类别。':reason
   return {...p,matchConfidence:high?'high':'possible',matchReason}
  })
 const status=ranked.some(p=>p.matchConfidence==='high')?'unique':
   ambiguous||ranked.length>1||matches.some(m=>m.alternative)?'ambiguous':'related'
 return {matches:ranked,rejected,status}
}
export function matchPlaces(query,hits,visit,intent){
 return inspectPlaces(query,hits,visit,intent).matches
}

// The parent ID is optional. Without it only explicit venue wording can
// establish a provisional grouping, never proximity to another attraction.
const venue=/(?:博物馆|博物院|纪念馆|美术馆|展览馆|图书馆|艺术馆|文化馆|科技馆|天文馆|展馆|会馆|宫|寺|庙|园|园林|书院|王府|故居|祠|大院|景区|园区|遗址|国子监|市场|市集|集市|工坊|手作坊|古迹|纪念堂|故址|旧址|湿地|名胜区|坛|广场|文化中心|教堂|寺院|道观|旧居)$/
const gate=/^(?:(?:东北|西北|东南|西南|东|西|南|北)侧?|正|侧|大|主|游客|游人)?(?:第?[一二三四五六七八九十\d]+号?)?(?:大?门|出入口|入口|出口|门入口|门出口|门出入口)(?:\d+|[A-Z]\d*)?$/i
const view=/(?:观景台|观景点|观赏点|观察点)$/
const street=/(?:大街|胡同|街|巷|路)$/
const unitNotes={
 bridge:'同名桥体及桥上构件合并为一站，观赏位置和通行条件未知。',
 bridgeDetail:'桥上构件仅作同一座桥的外观线索，公众通行及可见性未知。',
 venue:'按场所名称合并看点，街面可见性及公众通行未知。',
 entrance:'出入口只作外观参考，公众通行及可见性未知。',
 view:'名称提示观景位置，公众通行及可见性未知。',
 street:'街巷仅按一个点安排，未核实整段可走。',
 unknown:'归属与公众通行未知，仅供参考。'
}
const venueKey=name=>'venue:'+name.replace(/^北京市?(?=.{3,}$)/,'')
// Bridge components need an explicit parent name. A nearby landmark, a pier
// or a similarly named street does not establish that relationship.
function bridgeUnit(name){
 const match=name.match(/(?:^|-)([^()-]+?桥)(.*)$/)
 if(!match)return null
 const group='bridge:'+match[1].replace(/^北京市?(?=.{2,}$)/,'')
 const detail=match[2].replace(/^[\s(-]+|[)\s]+$/g,'')
 if(!detail)return {group,kind:'bridge'}
 if(/^(?:(?:东北|西北|东南|西南|东|西|南|北)(?:侧|端|面)?)?(?:桥头|桥墩|桥栏|栏杆|望柱|镇水兽|镇水神兽|石狮子?|石雕|石碑|碑刻|题刻|碑记|浮雕|桥碑|桥牌|护栏|栏板|雕像)(?:[一二三四\d]+号?)?(?:\s*\(.*)?$/.test(detail)){
  return {group,kind:'bridgeDetail'}
 }
 if(/^\([^()]*\)$/.test(match[2]))return {group,kind:'bridge'}
 return null
}
export function historyUnit(p){
 const name=p.name.normalize('NFKC').trim().replace(/\s*[-—·–－]\s*/g,'-').replace(/\s*\(\s*/g,'(').replace(/\s*\)/g,')')
 const bridge=bridgeUnit(name)
 if(bridge)return bridge
 const individual='poi:'+(p.poi_id||p.id)
 // Do not strip arbitrary qualifiers such as separate museum branches.
 const bare=name.replace(/\([^()]*\)$/,'').trim()
 const part=name.match(/^(.+?)-(.+)$/)
 const split=part??name.match(/^(.+?)\(([^()]+)\)$/)
 // A trailing street note may qualify the gate, not the venue itself.
 for(let i=bare.length-1;!part&&i>0;i--){
  const parent=bare.slice(0,i).trimEnd(),child=bare.slice(i)
  if(!venue.test(parent))continue
  const group=venueKey(parent)
  if(gate.test(child))return {group,kind:'entrance'}
  if(/^观(?:景台|景点|赏点|察点)$/.test(child))return {group,kind:'view'}
  if(/^(?:钟楼|鼓楼)$/.test(child))return {group,kind:'internal'}
 }
 if(split&&venue.test(split[1])){
  const group=venueKey(split[1]),child=split[2].replace(/\(.*\)$/,'')
  if(gate.test(child))return {group,kind:'entrance'}
  if(view.test(child))return {group,kind:'view'}
  if(/(?:殿|钟楼|鼓楼|展厅|内院|院内|展室|陈列室)$/.test(child))return {group,kind:'internal'}
  if(part)return {group,kind:'unresolvedChild'}
 }
 if(venue.test(bare)&&/\((?:[^()]+(?:路|街|巷|胡同)|暂停开放|临时关闭)\)$/.test(name))return {group:venueKey(bare),kind:'venue'}
 if(street.test(name))return {group:'street:'+name,kind:'street'}
 if(view.test(name))return {group:individual,kind:'view'}
 if(venue.test(name))return {group:venueKey(name),kind:'venue'}
 // A bare name does not identify its parent. Never infer a site from a nearby station.
 if(gate.test(bare)||/^(?:钟楼|鼓楼)$|(?:殿|展厅|内院|院内|展室|陈列室)$/.test(bare))return {group:individual,kind:'unresolvedChild'}
 return {group:individual,kind:'unknown'}
}
// Match only a POI's own label or specific type, never its address or the query alone.
const themes={
 history:{code:/^(1102|1401|1404)\d\d$/},
 market:{code:/^06(?:05|07|10)\d\d$/,match:/市集|集市|早市|夜市|菜市|农贸|集贸|便民市场|综合市场|小商品市场|菜场|农副产品|(?:农产品|果蔬|水果|蔬菜|生鲜|古玩|花鸟(?:鱼虫)?|花卉|海鲜|旧货)市场|特色商业街|步行街|小吃街|美食街|民俗街|老街/,
  exclude:/建材|家具|汽车|汽配|二手车|钢材|经营部|专卖店|旗舰店|分店|便利店|购物中心|宠物店|超市|药房|银行|物业|写字楼|酒店|公寓|店[)）]/,hint:'市井活动和当天开市情况未知。'},
 garden:{code:/^1101\d\d$/,match:/公园(?!广场)|园林|植物园|花园|绿地|游园|芳园|园博园|湿地园/,
  exclude:/公文式|kumon|教育|培训|课程|辅导|学习中心|托管|幼儿园|学校|早教|健身房|俱乐部|产业园|工业园|科技园|物业|便利店|超市|银行|分店|旗舰店|专卖店|咖啡|酒店|公寓|写字楼|商场|购物中心|公园店|园区店|店[)）]|店$/i,
  hint:'园林景观及入园条件未核实。'},
 water:{code:/^(?:110[12]\d\d|1503\d\d|190303|190307)$/,match:/滨水|水岸|亲水|沿河|滨河|河畔|河岸|河滨|滨湖|湖畔|湖岸|湖滨|湿地|滨江|江畔|湖景|水景|水上公园|码头|游船|滨海|沿湖|河道|河堤|湖堤|水系|水榭|水利风景区|(?:湖|河|海|潭|池)(?:公园|风景区|景区|\s|$)|银锭桥|万宁桥|金锭桥|十七孔桥|玉带桥|金水桥|北海大桥|德胜桥|什刹海|后海|前海|西海湿地|昆明湖|玉渊潭|莲花池|通惠河|亮马河|大运河|护城河/,
  exclude:/货运|装卸|停车|立交桥|过街天桥|人行天桥|桥下空间|加油站|自行车租赁|游船租赁/,
  hint:'临水位置、岸线通行与安全条件未知。'},
 craft:{code:/^(06|07|08|11|14)\d{4}$/,match:craftEvidence,
  exclude:/美甲|美睫|理发|美发|美妆|美容|奶茶|饮品|甜品|面包|蛋糕|咖啡|餐饮|烘焙|酸奶|冰淇淋/,
  hint:'手作展示、体验项目和预约条件未核实。'}
}
function quickTheme(theme){
 check(theme!=='quiet','QUIET_UNKNOWN','附近安静程度未知，当前没有可靠的噪声证据。请选择其他主题。')
 check(typeof theme==='string'&&Object.hasOwn(themes,theme),'MODE','请选择有效的漫步主题。')
 return themes[theme]
}
export const historyCandidates=(start,found,minutes)=>themeCandidates(start,found,minutes,'history')
function themeUnit(p,theme){
 const unit=historyUnit(p)
 if(theme!=='water'||unit.kind==='bridge'||unit.kind==='bridgeDetail')return unit
 const name=p.name.normalize('NFKC').trim()
 const feature=name.split(/\s*[-—·]\s*/).at(-1).replace(/\([^()]*\)$/,'').trim()
 // A named public landmark is distinct from an attraction's internal halls.
 // Repeated listings of one pier or bridge still count only once.
 if(/^.+(?:码头|亲水平台|滨水步道)$/.test(feature)){
  return {group:'shore:'+feature.replace(/游船码头$/,'码头'),kind:'unknown'}
 }
 return unit
}
import {exploration} from './spaces.mjs'
import {isAncillary,listingName,themeEvidence} from './preference.mjs'

// The same facility's gates and aliases share an identity. A parent park's
// ID alone does not merge independently named galleries, furnaces or lakes.
function diyIdentity(p,unit){
 const keys=[p.poi_id||p.id,'name:'+label(p.name)]
 const story=localStory(p)
 if(story)keys.push('card:'+story.id)
 const suffix=gateOf(p.name)
 if(suffix||unit.kind==='entrance'){
  if(suffix)keys.push('name:'+label(p.name).slice(0,-suffix.length))
  if(p.parent&&p.parent!=='0')keys.push(p.parent)
 }
 if(unit.kind!=='unresolvedChild')keys.push(unit.group)
 return keys
}
// Before clipping a distance-sorted page, interleave nearby stops with
// longer hops. Distances never establish that a service is available.
export function transitCandidateOrder(items,distance){
 const near=[],far=[],ordered=[]
 for(const item of items)(distance(item)>=TRANSIT_HINT_METERS?far:near).push(item)
 for(let i=0;i<Math.max(near.length,far.length);i++){
  if(i<far.length)ordered.push(far[i])
  if(i<near.length)ordered.push(near[i])
 }
 return ordered
}
function diySites(start,valid,profile,preference,all,transport){
 const wanted=new Set(preference.criteria.map(c=>c.key))
 const identities=new Set(diyIdentity(start,themeUnit(start,'water')))
 const ranked=[]
 for(const p of valid){
  if(!/^\d{6}$/.test(p.typecode)||!(p.poi_id||p.id)||!inBeijing(p)||p.cluster)continue
  const unit=themeUnit(p,'water')
  if(unit.kind==='internal'||unit.kind==='unresolvedChild'&&!p.guide?.verified&&!/[-—–]/.test(p.name))continue
  const {features,indirect}=diyEvidence(p,preference)
  if(!features.some(key=>wanted.has(key)))continue
  const {space,visit}=exploration({...p,features},preference)
  const direct=diyFeatures({...p,features,space,visit})
  if(!direct.some(key=>wanted.has(key)))continue
  const candidate={...p,historyKind:unit.kind,referenceCandidate:true,space,visit,
   stay:suggestedStay(profile.stay,preference.pace,space,visit),
   features:direct,indirect,tags:legacyTags(direct)}
  ranked.push({candidate,keys:diyIdentity(p,unit),gate:!!gateOf(p.name)||unit.kind==='entrance'})
 }
 ranked.sort((a,b)=>Number(a.gate)-Number(b.gate)||
  Number(!!b.candidate.hasEntrance)-Number(!!a.candidate.hasEntrance)||
  pointDistanceMeters(start,a.candidate)-pointDistanceMeters(start,b.candidate))
 const sites=[]
 for(const {candidate,keys} of ranked){
  if(keys.some(key=>identities.has(key))||sites.some(p=>pointDistanceMeters(p,candidate)<=2))continue
  for(const key of keys)identities.add(key)
  sites.push(candidate)
 }
 const ordered=transport==='transit'?transitCandidateOrder(sites,p=>pointDistanceMeters(start,p)):sites
 return all?ordered:diversePool(ordered,preference,8,preference.pace==='slow'?2:profile.stopLimit)
}
export function themeCandidates(start,found,minutes,theme,preference=null,{all=false,transport='walk'}={}){
 const rule=preference?null:quickTheme(theme)
 const groups=new Map(),seen=new Set([start.poi_id||start.id]),origin=themeUnit(start,theme).group
 const priority={view:3,entrance:2,bridge:2,bridgeDetail:1,venue:1,street:1,unknown:1}
 const profile=quickProfile(minutes,transport)
 check(profile,'LENGTH',quickDurationHint,422)
 const {candidateRadius:radius,candidateLimit,stay}=profile
 const valid=found.filter(p=>p&&typeof p.name==='string'&&p.name.trim()&&publicPoint(p)&&
    !p.closed&&!p.inaccessible&&inBeijing(p)&&!isAncillary(p)&&pointDistanceMeters(p,start)<=radius&&pointDistanceMeters(p,start)>2&&
    !/停车|售票|卫生间|服务中心|游客中心|管理处|检票|办公区|内部专用|暂停开放|禁止通行|临时关闭|地铁站|公交站|公文式|kumon|教育培训|培训中心|辅导班|学习中心/i.test(p.name))
 if(preference)return diySites(start,valid,profile,preference,all,transport)
 for(const p of valid){
  if(!rule.code.test(p.typecode)||/商店|餐厅/.test(p.name)||
    /咖啡|门店|专卖店|美发|药店|服装店|营业厅|餐馆|饭店|超市/.test(listingName(p)))continue
  const label=p.name+' '+(p.type??'')
  // After the provider type and exclusions, a verified angle can fill
  // a missing name keyword. Craft still needs a workshop-specific label.
  if(rule.exclude?.test(label)||rule.match&&!rule.match.test(label)&&!themeEvidence(p,theme))continue
  if(theme==='water'&&/^(?:15|19)/.test(p.typecode)&&!/桥|码头/.test(p.name))continue
  if(p.name.normalize('NFKC').trim()===start.name.normalize('NFKC').trim())continue
  const id=p.poi_id||p.id
  if(!id||seen.has(id))continue
  seen.add(id)
  const {group,kind}=themeUnit(p,theme)
  const existing=groups.get(group)
  if(group===origin||!priority[kind]||(existing&&priority[existing.historyKind]>=priority[kind]))continue
  const {space,visit}=exploration(p,null,theme)
  const themeSupported=!!themeEvidence(p,theme)
  const themeHint=!themeSupported&&theme==='market'&&!rule.match.test(p.name)&&!/^0610/.test(p.typecode)
   ?'类别显示为综合市场等，现场可能仅是便民零售点。':rule?.hint
  groups.set(group,{...p,historyKind:kind,themeHint,themeSupported,referenceCandidate:true,space,visit,
   stay:suggestedStay(stay,undefined,space,visit),tags:{[theme]:theme==='history'?1:0.5}})
 }
 const owner=p=>p.parent&&p.parent!=='0'?p.parent:p.poi_id||p.id
 const sites=new Map()
 for(const p of groups.values()){
  const key=owner(p)
  if(key===owner(start))continue
  const existing=sites.get(key)
  if(!existing||priority[p.historyKind]>priority[existing.historyKind]||
   priority[p.historyKind]===priority[existing.historyKind]&&p.hasEntrance&&!existing.hasEntrance)sites.set(key,p)
 }
 const chosen=[]
 const knownCards=new Set([start.guide?.id])
 const ranked=[...sites.values()].sort((a,b)=>themeEvidence(b,theme)-themeEvidence(a,theme))
 const ordered=transport==='transit'?transitCandidateOrder(ranked,p=>pointDistanceMeters(start,p)):ranked
 for(const p of ordered){
  if(p.guide?.id&&knownCards.has(p.guide.id))continue
  if(chosen.some(other=>other.name.normalize('NFKC').trim()===p.name.normalize('NFKC').trim()||pointDistanceMeters(p,other)<=2))continue
  if(p.guide?.id)knownCards.add(p.guide.id)
  chosen.push(p)
  if(chosen.length===candidateLimit)break
 }
 return chosen
}
const asMin=t=>!t?null:(t.startsWith('+1 ')?1440:0)+Number(t.slice(-5,-3))*60+Number(t.slice(-2))
export function checkRequest(d,located=false){
 const reserve=d.mode==='quick'?quickReserve(d):0
 for(const a of d.activities)check(a.type!=='category'||!!categoryFor(a.place),'CATEGORY','暂不支持这类查找，请填写具体地点或更换类别。',422,
   {field:'place',activityId:a.id})
 if(d.mode==='quick'){
  check(!d.activities.length&&d.endMode!=='fixed','MODE','城市探索限自由结束或返回起点，不能添加必经活动。')
  quickTheme(d.theme)
 }
 const names=d.activities.filter(a=>a.type!=='category').length+Number(!located)+Number(d.endMode==='fixed')
 check(names<=5,'LIMIT','起终点和具名活动共需 '+names+' 次文字检索，超出每单 5 次的额度。',400,
   {field:'end',placeName:d.end,fixes:['如可接受，请修改结束方式，或把一处具名活动改为沿途类别。']})
 check([d.start,d.end,...d.activities.map(a=>a.place)].every(s=>typeof s==='string'&&s.length<=60&&!/[<>]|https?:|1[3-9]\d{9}|我家|我住在|家庭住址/i.test(s)),'PRIVACY','请仅输入公开地点名，不要提供私人地址或联系方式。')
 // Enumerate at most 4! flexible orders before spending on even one lookup.
 const required=d.activities.filter(a=>a.required)
 let conflict
 function possible(rows,t){
  if(!rows.length)return t+reserve+1.5<=deadline(d)
  return rows.some((a,index)=>{
   if(index&&d.orderPolicy!=='flexible')return false
   const stop=Math.max(t,asMin(a.from)??0)+a.stay
   if(d.orderPolicy!=='flexible'&&a.to&&stop>asMin(a.to))conflict={field:'to',activityId:a.id}
   if(a.stay+asMin(d.depart)+1.5>deadline(d))conflict={field:'stay',activityId:a.id}
   return (!a.to||stop<=asMin(a.to))&&possible(rows.filter(b=>b!==a),stop)
  })
 }
 check(possible(required,asMin(d.depart)),'TIME_LIMIT',reserve?'计入骑行预留和 90 秒机动时间后，已超出截止时间。':
  '必选停留、活动时段和 90 秒预留已冲突。请延长时长或调整停留与时段。',422,conflict)
}
