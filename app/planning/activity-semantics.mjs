// Only local category keys reach categoryFor(). A generated business name
// needs a literal mention, even when an activity quote is otherwise valid.
import {categoryFor,categoryNames} from './categories.mjs'
import {spatialMention} from './spatial-intent.mjs'
import {publicQuery} from './place-intent.mjs'

// Match a product only with a compatible verb. A bare substring like 花 in
// 花生 or 电影 in 电影学院 is not a request to look up a shop.
const amount='(?:一?点儿?|一?些|几|俩|[一二两三四五六七八九十0-9]*[个只份盘顿笼碗杯束朵盒块本袋瓶支根套件张壶场])?'
const product=(verb,noun)=>new RegExp('(?:'+verb+')'+amount+'(?:'+noun+')(?!店|馆|铺|坊|学院|市场|批发|模具|馅|皮|底料|原料|机|券)')
const buy='购买|买|带回|带|挑选|选购'
const eat='吃|来|尝一尝|尝尝|尝|品尝|品'
const goals=[
 [product(eat+'|'+buy,'小笼包子?|灌汤包|生煎包|(?:肉|素|菜|鲜肉|大肉|猪肉)?包子'),'包子铺'],
 [product(eat+'|'+buy,'甜点|甜品|甜食|糖水|双皮奶'),'甜品店'],
 [product(buy,'(?:旅游|当地|北京|小)?纪念品|文创(?:产品|商品|纪念品)?|伴手礼'),'纪念品店'],
 [product(eat,'饺子|水饺|蒸饺|煎饺'),'饺子馆'],
 [product(eat+'|涮','(?:重庆|四川|老北京)?火锅|涮羊肉'),'火锅店'],
 [product(eat+'|'+buy,'(?:北京)?烤鸭'),'烤鸭店'],
 [product(eat+'|'+buy,'(?:生日|奶油|芝士)?蛋糕'),'蛋糕店'],
 [product(eat+'|'+buy,'冰淇淋|冰激凌|冰激淋|雪糕'),'冰淇淋店'],
 [product(eat+'|'+buy,'面包'),'面包店'],
 [product('喝|品|来|沏','(?:红|绿|花|茉莉花|普洱)?茶(?!叶|杯|饮|水|具)'),'茶馆'],
 [product(buy,'茶叶|(?:红|绿|花|茉莉花|普洱)?茶(?!杯|具|饮|水)'),'茶叶店'],
 [product(buy,'(?:鲜|玫瑰|百合)?花(?!生|茶|盆|瓶|粉|卷|园|圈|布)'),'花店'],
 [product(buy,'(?:北京|本地|当地)?土?特产'),'特产店'],
 [product('看|观看|欣赏','电影(?!院|票|节|博物馆)'),'电影院'],
 [/(?:烧香|上香|敬香|拜佛|祈福|礼佛|求签|参拜|拜一拜)(?:祈福|拜佛|许愿)?/,null,'culture'],
 [/(?:吃|来|尝)(?:点|一?碗|一?份|一?顿|个)?(?:牛肉|炸酱|刀削|拉|热干|拌|重庆小|打卤|阳春)?面(?:条|食)?(?!包|馆|店|粉|前)/,'面馆'],
 [/吃(?:顿|点|一?个|一?份)?(?:早餐|早饭|早点)/,'早餐'],
 [/(?:吃(?:上|个|点|顿|一顿)?(?:午餐|午饭|晚餐|晚饭|中饭|饭|东西)|用餐|下馆子)/,'餐厅'],
 [/买(?:一?点|一些|些)?(?:菜|蔬菜|青菜)|采购(?:蔬菜|食材)/,'菜市场'],
 [/买(?:一?点|一?些)?(?:东西|日用品|生活用品|零食)|购物(?!中心|广场|街|商城|公园)|采购日用品/,'超市'],
 [/(?:喝|买|来)(?:点|一?杯|个)?(?:咖啡|拿铁|美式|卡布奇诺)/,'咖啡店'],
 [/(?:喝|买|来)(?:点|一?杯|个)?奶茶(?!店)|找(?:一?[个家间])?奶茶店/,'奶茶店'],
 [/(?:买|补)(?:一?瓶|些|点|两瓶)?(?:矿泉水|饮用水|水)(?!果)/,'便利店'],
 [product(buy,'水果'),'水果店'],
 [product(buy,'药品|药(?!房)'),'药店'],
 [product(buy,'书(?!包|架|城|屋)'),'书店'],
 [/(?:看|逛|参观)(?:一?个|一?场|一?下)?(?:艺术|美术|画|摄影)?展(?:览)?(?!览|厅|馆|中心)/,'展览馆'],
 [/(?:看一?看|逛一?逛|逛|走走|走一走)(?:老)?胡同/,'胡同'],
 [/休息(?:一下|一会儿?)?|歇(?:会儿?|一会儿?|歇脚?|脚)/,'公园','rest']
]
const venueSuffix=/(?:商场|广场|超市|公园|市场|菜场|馆|店|厅|院|中心|咖啡|书屋|茶楼|药房|胡同|寺|宫|楼|街|桥|大学|大厦|铺|坊|庄|饭庄|茶行|影城|观|庙|庵|祠|殿|书城|府|[)）])$/
const contextPrefix=/^(?:步行|走路|也要|还要|得进|也想|也去|(?:终点|起点|目的地|出发地)(?:附近|旁边?|周边|周围|一带)的?|如果|要是|有时间|有空|时间够|时间允许|来得及|可以的话|方便的话|可选|顺路|沿途|沿路|路上|中途|途中|中间|顺便|顺道|我|希望|计划|打算|一定|必须|务必|请|帮我|然后|最后|先|后(?=找|去|到)|再|想|要|到|去|在|找|加上|新增|增加|加|安排|附近的?)+/
function venueName(phrase){
 const original=phrase.replace(contextPrefix,'').replace(/^前往/,'')
 const withoutUnit=original.replace(/^(?:一|1)?(?:家|个|间|处|座|所|幢)/,'')
 // “家美术馆” contains a measure, but a leading 家 can be part of a brand.
 return categoryFor(withoutUnit)?withoutUnit:original
}
const modelAliases=new Map([
 ['面食','面馆'],['面条','面馆'],['拉面','面馆'],['餐饮','餐厅'],['中餐馆','餐厅'],
 ['咖啡','咖啡店'],['公共厕所','公厕'],['展览','展览馆'],
 ['包子','包子铺'],['甜点','甜品店'],['甜品','甜品店'],['纪念品','纪念品店'],['文创','纪念品店'],
 ['饺子','饺子馆'],['火锅','火锅店'],['烤鸭','烤鸭店'],['蛋糕','蛋糕店'],['冰淇淋','冰淇淋店'],
 ['电影','电影院'],['茶叶','茶叶店'],['特产','特产店'],['鲜花','花店'],['面包','面包店']
])
const namedIntent=place=>/饭馆|面馆|餐馆|餐厅|烤鸭|火锅|羊蝎子|小吃|饭店|餐饮|拉面|包子铺|包子店|饺子馆|甜品店|甜点店|冰淇淋店|蛋糕店/.test(place)?'meal':
 /咖啡|茶馆|茶楼|奶茶/.test(place)?'rest':/商场|超市|菜场|菜市场|书店|便利店|文创店|纪念品店|特产店|花店|茶叶店/.test(place)?'shopping':
 /博物馆|博物院|文化馆|展览馆|艺术馆|美术馆|图书馆|影城|影院/.test(place)?'culture':
 /胡同|街巷|公园/.test(place)?'observe':'other'

export const activityKind=place=>categoryFor(place)?.activityType??namedIntent(place)

// Split independent action phrases, retaining the original words so that the
// program can still verify a model quote. A replacement has two actions but
// only one target, so leave modification clauses intact.
export function separateGoals(clause){
 if(/换|替|改|删除|去掉|取消|跳过|顺序|调整|调换|对调|不去|不吃/.test(clause))return [clause]
 const matches=[]
 const all=goals.flatMap(([pattern])=>[...clause.matchAll(new RegExp(pattern.source,'g'))])
  .sort((a,b)=>a.index-b.index||b[0].length-a[0].length)
 for(const match of all){
  const prior=matches.at(-1)
  if(!prior||match.index>=prior.index+prior[0].length)matches.push(match)
 }
 if(matches.length<2)return [clause]
 const parts=[]
 let at=0
 for(const [index,match] of matches.entries()){
  if(!index)continue
  const prior=matches[index-1]
  const start=prior.index+prior[0].length
  const connector=clause.slice(start,match.index).match(/^(?:、|以及|还有|和|与|之后|后|再|(?=去|到|在|前往))|(?:之后|后|再)$/)
  const boundary=connector?start+connector.index:match.index
  parts.push(clause.slice(at,boundary))
  at=boundary+(connector?.[0].length??0)
 }
 parts.push(clause.slice(at))
 return parts
}

// For new expressions (e.g. 挑一束康乃馨) the model may supply the merchant
// category. Require an action with compatible intent in the same clause.
const intentCue={
 meal:/吃|尝|来份|来碗|品|用餐|填肚子|垫肚子|垫垫|解馋|买/,
 shopping:/买|购|挑|选|带|补|采购|逛|捎|淘|置办/,
 rest:/喝|歇|坐|休息|放松|小憩|来杯|买/,
 culture:/观|赏|听|看|体验|读|学|逛|展|演出|打卡/,
 observe:/逛|看|拍|散步|走|转|歇|休息|打卡/,
 other:/卫生间|厕所|洗手间|方便一下/
}
const nonActivity=/起点|终点|时间|时长|出发|到达|结束|小时|分钟|预算|不想|不要|不去|取消|回家|现在在|地铁站/
const compact=s=>s.normalize('NFKC').replace(/\s+/g,'')
function supportsProposal(clause,place,rule,action){
 if(action&&!clause.includes(action)||!rule&&!clause.includes(place))return false
 // The public name can be followed by a spatial relation and an action.
 // Only the anchor can corroborate a name, never an adjacent description.
 const spatial=spatialMention(clause)
 if(spatial&&!rule)return spatial.place===place&&!nonActivity.test(place)
 const goal=localGoal(clause)
 if(goal&&(!action||action.includes(goal.action)||goal.action.includes(action))){
  return rule?categoryFor(goal.place)===rule:goal.place===place
 }
 // Explicit public names have to identify the whole venue, including a
 // branch, district or gate. Do not infer a name from inside an action.
 const withoutAction=action&&!action.includes(place)?clause.replace(action,''):clause
 const venue=venueName(withoutAction.replace(/(?:外观|打卡|拍照|停留|参观|入内|可选|吧|即可|值得(?:一看|一逛|一去|看看|逛逛|参观))+$/,''))
 if(!rule)return venue===place&&!nonActivity.test(place)&&(!action||action!==place||venueSuffix.test(place))
 if(categoryFor(venue)===rule)return true
 if(!action||venue&&venueSuffix.test(venue)&&!action.includes(venue))return false
 return intentCue[rule.activityType].test(action)
}

export function checkedActivities(items,text){
 if(!Array.isArray(items)||typeof text!=='string')return []
 const quote=s=>publicQuery(s)&&s.trim().length>=2&&text.includes(s)&&
   !/[,，。;；!?？！]|[0-9]{6}/.test(s)
 const clauses=compact(text).split(/[,。;!?]/).flatMap(separateGoals)
 const accepted=new Map()
 for(const a of items){
  if(!a||typeof a.place!=='string'||!['category','named_place'].includes(a.type))continue
  if(a.action!=null&&!quote(a.action))continue
  const action=a.action?compact(a.action):null
  if(action&&nonActivity.test(action))continue
  const key=modelAliases.get(a.place)??a.place
  const rule=categoryFor(key)
  if(!!rule!==(a.type==='category'))continue
  const direct=quote(a.place)
  if(!direct&&(!action||!rule))continue
  const target=rule?key:compact(a.place)
  const clause=clauses.find(s=>supportsProposal(s,target,rule,action))
  if(!clause)continue
  // Preserve contextual category precision. E.g. 找家美术馆看展 is more
  // specific than 看展, and a named storefront must keep its full name.
  const goal=localGoal(clause)
  const place=rule&&categoryFor(goal?.place)===rule?goal.place:target
  const inferred=goal?.place===place?goal.activityType:activityKind(place)
  const validKind=typeof a.activityType==='string'&&Object.hasOwn(intentCue,a.activityType)
  const supplied=action&&validKind&&(inferred==='other'||a.activityType==='shopping'&&/买|购买|选购/.test(action))
  const item={place,action,direct,
    activityType:supplied?a.activityType:inferred,
    required:typeof a.required==='boolean'?a.required:null,
    searchScope:['near_start','near_end','along_route'].includes(a.searchScope)?a.searchScope:null,
    visit:goal?.visit??(['inside','outside'].includes(a.visit)?a.visit:null)}
  accepted.set(JSON.stringify([place,action]),item)
 }
 return [...accepted.values()]
}

// An explicit venue next to an action always wins over its generic fallback.
// E.g. "在某某面馆吃面" keeps that venue, "找一家面馆吃面" asks for a category.
function localGoal(body){
 const branded=body.match(/(吃|喝|买|尝尝?|品尝)([\p{L}0-9()·]{2,30})的([\p{L}]{1,8})/u)
 if(branded){
  const [,verb,raw,what]=branded
  const name=raw.replace(/^(?:一?点儿?|一?些|[一二两三四五六七八九十0-9]*[个只份盘顿笼碗杯束朵盒块本袋瓶支根套件张壶])(?=.{2})/u,'')
  const rule=goals.find(([pattern,place])=>place&&pattern.test(verb+what))
  if(rule&&!categoryFor(name)&&!/附近|正宗|美味|好吃|当地|本地|便宜的|便宜$|地道/.test(name))
   return {place:name,action:branded[0],activityType:activityKind(rule[1])}
 }
 for(const [pattern,defaultPlace,kind] of goals){
  const match=pattern.exec(body)
  if(!match)continue
  const before=body.slice(0,match.index).replace(/(?:入内|进去|里面|门口|外面|里面去|(?<=宫|寺|馆|店|观|庙)[里内])$/,'')
  const prefix=venueName(before)
  const brand=/(?:在|去|到|前往)[^、]{2,}$/.test(before)&&!/(?:附近|一带|周边|旁边|地方|路上|随便|顺路|顺便|这里|那里|出来|之后|中途|途中|找|一个|一家)/.test(prefix)
  const venue=(venueSuffix.test(prefix)||brand)&&prefix.length>=2&&!/[、]/.test(prefix)?prefix:null
  const place=venue??defaultPlace
  if(!place)continue
  return {place,action:match[0],activityType:kind??activityKind(defaultPlace),...(!defaultPlace?{visit:'inside'}:{})}
 }
}

// "吃饭花一小时" and "买瓶水只用五分钟" attach the amount to
// the action even if the category name itself never appears in the text.
export function actionDuration(prefix,proposals){
 const goal=localGoal(prefix)
 const quote=goal?.action??proposals.find(p=>p.action&&prefix.includes(p.action))?.action
 if(!quote)return false
 const tail=prefix.slice(prefix.lastIndexOf(quote)+quote.length)
 return /^(?:这项|这里|大概|大约|预计|需要|只需要|只用|要|只要|用时|用|花|得|花上|花费|约|留出|安排|时间|时长|控制在|最多|不超过|为|是)*$/.test(tail)
}

export function matchingStops(text,list){
 const direct=list.filter(a=>text.includes(a.place)||a.action&&text.includes(a.action))
 if(direct.length)return direct
 const goal=localGoal(text)
 return list.filter(a=>categoryFor(a.place)&&(
  goal&&categoryFor(a.place)===categoryFor(goal.place)||
  categoryNames.some(name=>text.includes(name)&&categoryFor(name)===categoryFor(a.place))))
}

export function activityMentions(body,words,candidates){
 const spatial=spatialMention(body)
 if(spatial){
  const grounded=candidates.find(p=>p.place===spatial.place&&p.direct)
  return [{...grounded,...spatial}]
 }
 const goal=localGoal(body)
 if(goal&&!/、|以及|还有|和(?=去|找|买|喝|看|吃)|与(?=去|找|买|喝|看|吃)/.test(body)){
  const named=candidates.find(p=>p.direct&&!categoryFor(venueName(p.place))&&body.includes(p.place)&&
   !goal.action.includes(p.place)&&!p.place.includes(goal.action)&&venueSuffix.test(p.place))
  // If the user provided a particular venue it cannot be replaced by a category.
  if(named&&categoryFor(goal.place))goal.place=named.place
  const proposed=candidates.find(p=>p.place===goal.place&&(!p.action||body.includes(p.action)))
  if(!proposed)return [goal]
  // Prefer a grounded, more detailed user action. Keep the venue separate
  // even when the model returned the whole clause as the action.
  const action=proposed.action?.startsWith(goal.action)&&!proposed.action.includes(goal.place)?
    proposed.action:goal.action
  return [{...goal,...proposed,action,visit:goal.visit??proposed.visit,
   activityType:proposed.activityType??goal.activityType}]
 }
 // A verbatim phrase allows the model to translate an unfamiliar expression
 // into a known search intent. Never send the action itself as a keyword.
 const translated=candidates.filter(p=>p.action&&body.includes(p.action)&&categoryFor(p.place)&&
   !/起点|终点|时间|时长|出发|到达|结束|小时|分钟/.test(p.action))
 if(translated.length&&!words.some(w=>!categoryFor(w)&&venueSuffix.test(w)&&
    !translated.some(p=>p.action.includes(w)))){
  const remaining=words.filter(w=>!translated.some(p=>categoryFor(w)===categoryFor(p.place)||p.action.includes(w)||w.includes(p.action)))
  if(!remaining.length||words.length===1&&!categoryFor(words[0]))return translated
 }
 for(const p of candidates){
  if(!p.direct||!body.includes(p.place))continue
  const related=words.findIndex(w=>w.includes(p.place)||p.place.includes(w))
  if(related===-1)words.push(p.place)
  else if(words[related]!==p.place&&(
    p.action&&venueName(words[related].replace(p.action,''))===p.place||
    /想|买|尝|喝|带|喜欢|逛|休息|打算|附近|顺便|有兴趣|转转|考虑/.test(words[related])))words[related]=p.place
 }
 return words.map(place=>({place,...candidates.find(p=>p.place===place)}))
}
