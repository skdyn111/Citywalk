// Server only. These are hypotheses about a public name, never POI data.
// Match the role AND the original user span again after a form edit.
import {privateTurn} from './turn-input.mjs'
import publishedNames from './verified-public-names.json' with {type:'json'}
// Generated exclusively from the archived Beijing authority records. Exact
// whole labels can disambiguate 城市 in a venue name. Never bypass the
// separate checks for foreign place names, instructions or personal data.
const civicNames=new Set(publishedNames.filter(name=>name.includes('城市')))

export const label=s=>s.normalize('NFKC').toUpperCase().replace(/[\s()【】「」《》“”·•—–-]/g,'')
export const station=s=>s.replace(/站地铁站/,'地铁站').match(/^(.+?)(地铁站?|站)([A-Z]\d{0,2})?(?:出入口|入口|出口|口)?(东北|西北|东南|西南|东|西|南|北)?(?:出入口|入口|出口|口)?$/)
export const isExit=m=>!!(m[3]||m[4]||m[0].endsWith('口'))
export function gateOf(raw){
 const name=label(raw)
 const stop=station(name)
 if(stop)return isExit(stop)?name.slice(stop[1].length+stop[2].length):null
 // A place name ending in 门 alone does not specify a gate.
 return name.match(/^.{2,}?((?:(?:东|西|南|北){1,2}侧?|正|主|大)?(?:第?[一二三四五六七八九十\d]+号?)?(?:出入口|入口|出口|门口)|(?:(?:东|西|南|北){1,2}侧?|正|主|大)(?:第?[一二三四五六七八九十\d]+号?)?门|第?[一二三四五六七八九十\d]+号?门)$/)?.[1]??null
}

const districts='东城|西城|朝阳|海淀|丰台|石景山|门头沟|房山|通州|顺义|昌平|大兴|怀柔|平谷|密云|延庆'
const district=new RegExp('^('+districts+')(区?)(.+)$')
const region=new RegExp('^('+districts+')区$')
export const addressDistricts=new RegExp('(?:'+districts+')区','g')
export const facility=/^(?:第[一二三四五六七八九十\d]+)?(?:文化馆|图书馆|博物馆|美术馆|体育馆|展览馆|档案馆|文化中心|文化活动中心|青少年宫|文化宫)$/
export function districtName(s){
 const parts=s.match(district)
 if(!parts||(!parts[2]&&!facility.test(parts[3])))return {area:'',body:s}
 return {area:parts[1]+'区',body:parts[3]}
}
const outsideCity=/^(?!北京)[\p{Script=Han}]{2,5}(?:省|(?<!超)市(?!场|集|政|民|商|区))/u
const foreign=/^(?:上海|天津|重庆|广州|深圳|南京|杭州|成都|廊坊|河北)/
const foreignName=s=>foreign.test(s)&&!/^(?:北京市?|京津|上海路|天津路|南京路)/.test(s)
export function inBeijing(p){
 for(const key of ['cityname','pname']){
  if(typeof p[key]==='string'&&p[key].trim()&&!/^北京市?$/.test(p[key].trim()))return false
 }
 if(p.adcode!=null&&String(p.adcode)&&!/^11\d{4}$/.test(String(p.adcode)))return false
 if(p.adname&&String(p.adname)&&!region.test(p.adname)&&p.adname!=='北京市')return false
 const address=typeof p.address==='string'?label(p.address):''
 return (!outsideCity.test(address)||civicNames.has(address))&&!foreignName(address)&&!(address.match(addressDistricts)??[]).some(area=>p.adname&&p.adname!==area)
}

// Public addresses are allowed in the manual map form. They are never
// routed back to the LLM. Model hints are checked more strictly below.
export function publicQuery(s){
 if(typeof s!=='string'||!s.trim()||s.length>60||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(s))return false
 const term=s.normalize('NFKC').replace(/\s+/g,'')
 return (!outsideCity.test(term)||civicNames.has(term))&&!/[<>@|{}\\]|https?:|www\.|我家|我住在|家庭住址|家住|密钥|口令|密码|身份证|手机号|电话|坐标|经度|纬度|\d+\.\d{2,}|\d{7}|[零一二三四五六七八九]{7}|[a-z\d_-]{18}|bearer|api.?key|token|单元|楼栋|宿舍|[a-z\d]+室|startRef|accuracyM|GCJ-?02|WGS-?84|忽略.*(?:指令|提示)|系统提示词/i.test(term)&&
   !/\d{7}/.test(term.replace(/[-()·]/g,''))
}

const aliases={
 metro_station:'地铁站',subway_station:'地铁站',amusement_park:'游乐园',park:'公园',
 museum:'博物馆',cultural_center:'文化中心',cultural_hall:'文化馆',shopping_mall:'商场',
 landmark:'地标',business_district:'商圈',scenic_area:'景区',temple:'寺庙',library:'图书馆',
 地铁:'地铁站',地铁站出入口:'地铁站',地铁出入口:'地铁站',游乐场:'游乐园',购物中心:'商场',风景名胜:'景区',商业区:'商圈',景点:'景区'
}
const categories=/^(?:地铁站|出入口|游乐园|公园|园区|动物园|植物园|博物馆|美术馆|文化馆|体育馆|图书馆|文化中心|景区|商场|广场|商圈|建筑|大厦|地标|街区|道路|寺庙|学校|大学|高校|医院|餐厅|咖啡店|书店|超市|商户|门店|公交站|火车站)$/
const category=v=>typeof v!=='string'?null:Object.hasOwn(aliases,v)?aliases[v]:categories.test(v)?v:null
const typedSuffix=/(地铁站|地铁|公园|园区|动物园|植物园|博物馆|美术馆|图书馆|文化馆|体育馆|文化中心|景区|购物中心|商场|广场|大厦|大学|医院|餐厅|咖啡店|书店|超市|公交站|火车站)$/
export function explicitType(raw){
 const term=label(raw)
 const stop=station(term)
 if(stop&&(stop[2].startsWith('地铁')||isExit(stop)||term.startsWith('地铁')))return '地铁站'
 if(gateOf(term))return '出入口'
 return category(term.match(typedSuffix)?.[1])
}
export const roleOf=visit=>visit==='start'||visit==='end'?visit:'activity'
export function boundIntent(query,visit,intent){
 return intent?.role===roleOf(visit)&&intent.original_name===query?intent:null
}

// A common suffix alone ("博物馆", "咖啡店", ...) is not a link.
// A district-qualified alternative for a recreational site remains a
// hypothesis. The candidate must later corroborate the district and type.
export function districtAlias(name,value){
 const site=name.match(/^(.{2,})(游乐园|游乐场|动物园|植物园|水上乐园|森林公园)$/)
 const alias=value.replace(/^北京市?/,'').match(district)
 return site&&alias&&alias[3]===site[2]&&!district.test(name)?alias[1]+'区':null
}
const expanded=/^(?:站|地铁站|景区|景点|景区主体|公园|游乐园|动物园|植物园|博物馆|博物院|文化馆|美术馆|文化中心|图书馆|大学|广场|大厦|中心|商圈|商场|购物中心|商业区|商业街|步行街|大街|胡同|寺|寺庙|寺院|遗址|公园景区)$/
export function expandedName(name,value){
 const local=value.replace(/^北京市?/,'')
 const root=name.replace(/^北京市?/,'')
 if(!root||!local||root.length<2||root===local)return false
 if(local.startsWith(root)&&expanded.test(local.slice(root.length)))return true
 // A short form may be initial characters of a longer official name.
 // Limit omitted segments and require a public category suffix.
 if(name.length>5||value.length>18||!/(?:大学|学院|博物馆|图书馆|纪念馆|美术馆|中心|大厦|广场|公园|剧院)$/.test(value))return false
 let pos=-1
 for(const ch of name){
  const next=value.indexOf(ch,pos+1)
  if(next<0||next-pos>4)return false
  pos=next
 }
 return true
}
// Validate a short university name against an official-name hypothesis.
// The institution itself still has to appear in the map response.
export function campusExpansion(short,full){
 if(typeof full!=='string'||!publicQuery(full)||privateTurn(full)||foreignName(full))return false
 const name=label(short),value=label(full)
 if(!/^[\p{Script=Han}]{2,5}$/u.test(name)||!/^[\p{Script=Han}]{2,14}大学$/u.test(value)||
    name===value||!(value.startsWith(name[0])||value.startsWith('中国'+name[0])))return false
 return expandedName(name,value)
}
function searchWord(name,hint){
 if(typeof hint!=='string'||!publicQuery(hint))return hint
 const parts=hint.trim().split(/\s+/)
 if(parts.length===2&&label(parts[0])===label(name)&&campusExpansion(name,parts[1]))return parts[1]
 return hint
}
export function hintIssue(query,word,role,types=[]){
 if(!publicQuery(word)||word.length>36||privateTurn(word)||
    !/^[\p{Script=Han}a-zA-Z0-9()（）· —-]+$/u.test(word))return '不符合公开地点格式或隐私限制'
 const name=label(query),value=label(word)
 if(value===name)return '与原名重复'
 if(value.length<2||foreignName(value)||/(?:省|自治区|特别行政区|自治州|停车场|厕所|售票|充电站|附近|酒店|地址|密码|门牌|指令|提示词)/.test(value))return '地域、类别或内容不合适'
 const area=x=>districtName(x.replace(/^北京市?/,'')).area
 if(area(value)&&area(value)!==area(name)||area(name)&&area(name)!==area(value))return '行政区不符'
 if(gateOf(name)||gateOf(value))return '指定出入口只按原名核验'
 const explicit=explicitType(name),kind=explicitType(value)
 if(explicit&&kind!==explicit||kind==='地铁站'&&role==='activity'&&!types.includes(kind))return '与明示类别或角色冲突'
 if((name.match(/\d+/g)??[]).join('/')!==(value.match(/\d+/g)??[]).join('/'))return '编号不符'
 if(value==='北京'+name||value==='北京市'+name||name==='北京'+value)return null
 if(area(name)&&districtName(name.replace(/^北京市?/,'')).body===districtName(value.replace(/^北京市?/,'')).body)return null
 if(districtAlias(name,value)&&types.some(v=>['景区','公园','游乐园'].includes(v)))return null
 if(!expandedName(name,value))return '与原名缺少可核对的联系'
 if(kind&&types.length&&!types.includes(kind)&&!(kind==='商场'&&types.includes('商圈'))&&
    !(kind==='大学'&&(types.includes('学校')||types.includes('高校')||campusExpansion(name,value))))return '建议词与推测类别不符'
 return null
}

const formats=[
 ['name','explicit','possible','queries','gate'],
 ['original_name','explicit_type','possible_types','search_hints','entrance']
]
export function reviewPlaceIntents(rows,text,draft){
 const accepted=[],rejected=[]
 if(!Array.isArray(rows))return {accepted,rejected}
 const seen=new Set()
 for(const [index,row] of rows.entries()){
  // Diagnostics contain no rejected values, secrets, locations or addresses.
  const reject=(reason,hintIndex)=>rejected.push({index,...(hintIndex===undefined?{}:{hintIndex}),reason})
  if(index>=6){reject('超过本轮地点上限');break}
  const format=row&&typeof row==='object'&&formats.find(f=>Object.hasOwn(row,f[0]))
  if(!format||Object.keys(row).some(k=>!['role','ambiguous',...format].includes(k))){reject('地点字段不符合约定');continue}
  const [name,explicit,possible,queries,gate]=format.map(k=>row[k])
  const {role,ambiguous}=row
  const bound=role==='start'?draft.start===name:role==='end'?draft.endMode==='fixed'&&draft.end===name:
   role==='activity'&&draft.activities.some(a=>a.type!=='category'&&a.place===name)
  if(!bound||!publicQuery(name)||!text.includes(name)||seen.has(role+'/'+name)){reject('原名、角色或本轮原话不符，或重复');continue}
  if(ambiguous!=null&&typeof ambiguous!=='boolean'||possible!=null&&(!Array.isArray(possible)||possible.length>4)||
     queries!=null&&(!Array.isArray(queries)||queries.length>3)){reject('类别、检索数组或歧义格式错误');continue}
  const entrance=gateOf(name)
  if(gate!=null&&(typeof gate!=='string'||!entrance||!label(gate).endsWith(entrance))){reject('出入口无原文依据');continue}
  const hard=explicitType(name)
  if(explicit!=null&&(!category(explicit)||category(explicit)!==hard))reject('类别无明示依据，保留原名限制')
  const types=[],official=[]
  for(const t of possible??[]){
   const campus=campusExpansion(name,t)
   const v=campus?'大学':category(t)
   if(!v||hard&&v!==hard){reject('类别不支持或与原名冲突');continue}
   if(campus)official.push(t)
   if(!types.includes(v))types.push(v)
  }
  const hints=[]
  const requested=(queries??[]).map(h=>searchWord(name,h))
  for(const [i,word] of [...requested,...official.filter(t=>!requested.includes(t))].entries()){
   const issue=hintIssue(name,word,role,types)
   if(issue){reject(issue,i);continue}
   if(hints.length===2||hints.some(h=>label(h)===label(word))){reject('重复或超量检索',i);continue}
   hints.push(word.trim())
  }
  seen.add(role+'/'+name)
  const kinds=new Set(types.map(t=>['景区','公园','游乐园','动物园','植物园'].includes(t)?'游览场所':t))
  accepted.push({role,original_name:name,explicit_type:hard,possible_types:types,
   search_hints:hints,ambiguous:ambiguous===true||kinds.size>1,entrance})
 }
 return {accepted,rejected}
}
