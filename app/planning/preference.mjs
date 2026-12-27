import {INTERESTS} from './interests.mjs'
import {guideEvidence,knowledgeMatch} from './guide-evidence.mjs'
export {guideEvidence}

// Search broadly, then require independent evidence on each POI. Only these
// server-owned type codes may leave the app. Raw interests and weights stay local.
const searches={
  historic:['110200','140100','140400'], modern:['120200','110200','080100'],
  street:['190300','061000','061001','110200'], garden:['110100'],
  water:['110100','110200','150300','190303','190307'],
  market:['060700','060500','061000'], food:['050000'],
  photo:['110100','110200'], art:['140000','110200','080000'],
  industrial:['110200','140000','120100'], bookstore:['060000'],
  commerce:['061000','061001','060100','190300']
}
export function interestTypes(keys){
  if(!Array.isArray(keys)||!keys.length||keys.length>8||
     keys.some(key=>typeof key!=='string'||!Object.hasOwn(searches,key)))return null
  return [...new Set(keys.flatMap(key=>searches[key]))].join('|')
}

// One page per priority when possible. Do not let restaurants exhaust a
// streetscape or photography page. The engine stops when evidence is sufficient.
export function interestPages(preference,limit){
  const keys=preference.criteria.toSorted((a,b)=>b.weight-a.weight).map(d=>d.key)
  if(limit>1&&keys.indexOf('food')>=limit){
    keys.splice(keys.indexOf('food'),1)
    keys.splice(limit-1,0,'food')
  }
  const pages=keys.slice(0,limit).map(key=>[key])
  if(!pages.length)return []
  for(const key of keys.slice(limit)){
    const related=pages.find(page=>page.some(k=>searches[k].some(code=>searches[key].includes(code))))
    const target=related??pages.findLast(page=>!page.includes('food'))
    if(target&&key!=='food')target.push(key)
  }
  const result=pages.map(interests=>({interests}))
  if(keys.includes('commerce')&&result.length<limit)result.push({interests:['commerce'],retail:true})
  if(result.length<limit&&!keys.includes('street'))result.push({interests:['street']})
  return result
}

const compatible={
  historic:/^(11|14)/, modern:/^(12|11|08|14)/, street:/^(19|0610|11)/,
  garden:/^1101/,water:/^(11|1503|1903)/,market:/^(06|11|19)/,food:/^05/,
  photo:/^(11|14|19)/,art:/^(14|08|11|07|06)/,industrial:/^(11|14|12)/,bookstore:/^06/,
  commerce:/^(06|19|11|12)/
}
const legacy={historic:'history',garden:'garden',water:'water',market:'market',art:'craft'}
const ancillary=/停车|卫生间|办事处|管理处|银行|培训|幼儿园|物业|住宅|仓库|公交站|地铁站|快递|售票|便利店|酒店|公寓|办公区|写字楼|企业管理|公司|加油站|幼儿园|药房|诊所|汽配|建材|货运|充电站|美甲|美发/
export const listingName=p=>p.name.normalize('NFKC').replace(/(?:\([^()]*\)\s*)+$/,'').trim()
export const isAncillary=p=>ancillary.test(listingName(p))||ancillary.test(p.type??'')
const merchant=/旗舰店|专卖店|分店|门店|便利店|营业厅|经营部|连锁店|商店|服饰|咖啡|餐厅|酒楼|药店|店$/
export function featuresOf(p){
  if(p.features)return p.features
  const name=listingName(p)
  if(isAncillary(p))return []
  const label=name+' '+(p.type??'')
  return INTERESTS.filter(({key,keywords})=>{
    // Food on a street guide is a reading angle, not a restaurant stop.
    if(key==='food'&&p.guide?.verified)return /^05\d{4}$/.test(p.typecode)
    if(guideEvidence(p,key))return true
    if(p.typecode&&(!/^\d{6}$/.test(p.typecode)||!compatible[key].test(p.typecode)))return false
    if(key==='food'&&/^05\d{4}$/.test(p.typecode))return true
    if(key!=='food'&&key!=='bookstore'&&merchant.test(name))return false
    if(key==='commerce')return /(?:商圈|购物中心|商业中心|商业街区|商业街|商业步行街|购物广场|商场|百货大楼|商业综合体|购物街)$/.test(name)||
      /^06(?:01|10)/.test(p.typecode)&&/购物中心|百货商场|特色商业街|商业步行街/.test(p.type)
    if(key==='street')return /(?:胡同|弄堂|里弄|斜街|街巷|巷|大街|商业街|步行街|老街|(?:历史|文化|步行|特色|商业)街区)$/.test(name)||
      /特色商业街|步行街|胡同/.test(p.type)
    if(key==='historic'&&/(?:祠堂|旧居|牌坊|古寺|寺|庙|教堂|宫殿|道观)$/.test(name))return true
    if(key==='water'&&/(?:沿湖|河滨|水景|河堤|湖堤|湖|河|江|海|潭)(?:公园|步道|风景区|景区)?$/.test(name))return true
    if(key==='photo'&&/(?:观景|瞭望台|观赏台|观景桥|观景亭|观景廊|摄影平台)/.test(name))return true
    if(key==='garden'&&/商场|餐厅|咖啡|店$|学校|公司/.test(name))return false
    if(key==='market'&&/建材|汽配|二手车|宠物店|超市|专卖店/.test(name))return false
    return keywords.some(word=>label.includes(word))
  }).map(d=>d.key)
}
export function legacyTags(features){
  return Object.fromEntries(features.filter(k=>legacy[k]).map(k=>[legacy[k],1]))
}
export function suggestedStay(stay,pace,space,visit){
  const offset=/用餐/.test(space.purpose)?8:/拍摄|取景/.test(space.purpose)?-2:
    visit==='inside'?4:space.kind==='area'?3:space.kind==='line'?2:0
  return Math.max(3,Math.min(20,stay+offset+({slow:3,normal:0,brisk:-2}[pace]??0)))
}
export function affinity(preference,point){
  const features=diyFeatures(point)
  return preference.criteria.reduce((sum,d)=>sum+(features.includes(d.key)?d.weight:0),0)
}

// One-trip overrides never change the saved criteria or their relative weights.
export function requiredKeys({criteria,requiredKeys}){
  if(Array.isArray(requiredKeys)&&requiredKeys.length)return [...new Set(requiredKeys)]
  const highest=Math.max(...criteria.map(c=>c.weight))
  return criteria.filter(c=>c.weight===highest).map(c=>c.key)
}

// A meeting point for a cluster or a pass-through supplies no visit evidence.
// The caller separately checks independent sites and excludes the endpoints.
export function diyFeatures(p){
  if(p.cluster||p.space?.meetingOnly||p.visit==='pass'||p.visit==='unknown')return []
  const keys=featuresOf(p)
  if(/^05/.test(p.typecode))return p.visit==='outside'?[]:keys.filter(key=>key==='food')
  if(p.visit!=='outside')return keys
  return keys.filter(key=>key!=='food'&&key!=='bookstore'&&
    !(key==='art'&&p.guide?.gallery)&&!(key==='commerce'&&p.guide?.mall))
}

// Re-derive the features on every search. Only the object's own listing,
// specific category and identity-matched guide can support a visit. A parent
// name or an address may explain an indirect clue but can never earn credit.
export function diyEvidence(p,preference){
  const name=listingName(p).split(/\s*[-—–]\s*/).at(-1)
    .replace(/^.*(?:文创园|产业园|艺术区|园区|商业街区|购物中心)(?=.{2,}$)/,'')
  const type=(p.type??'').split(/[;|]/).at(-1).trim()
  const object={...p,features:undefined,name,type:type==='公园广场'?'':type}
  const features=diyFeatures(object)
  const clues=[p.name,p.address,p.type].join(' ')
  const indirect=preference.criteria.filter(c=>!features.includes(c.key)&&
    (INTERESTS.find(i=>i.key===c.key)?.keywords.some(k=>clues.includes(k))||
     c.key==='commerce'&&p.cluster)).map(c=>c.key)
  return {features,indirect}
}

function percentage(criteria,keys){
  const total=criteria.reduce((sum,c)=>sum+c.weight,0)
  const earned=criteria.reduce((sum,c)=>sum+(keys.has(c.key)?c.weight:0),0)
  return total?Math.round(10000*earned/total)/100:0
}
export function coverage(preference,points){
  const {criteria}=preference
  const required=requiredKeys(preference)
  const minimum=Math.max(required.length,criteria.length>=3?2:1)
  const union=new Set(points.flatMap(diyFeatures))
  const matched=criteria.filter(c=>union.has(c.key)).map(c=>c.key)
  const missingRequired=required.filter(key=>!matched.includes(key))
  return {score:percentage(criteria,union),
    ok:!missingRequired.length&&matched.length>=minimum,matched,missingRequired,minimum,required}
}

// Keep the shortest witness for each possible union of the <=8 selected
// interests. This protects multi-interest stops even when looking at the best
// representative of each interest separately would require too many stops.
export function diversePool(points,preference,limit=8,stopLimit=3){
  const {criteria}=preference
  const required=requiredKeys(preference)
  const ranked=points.map(p=>{
    const features=diyFeatures(p)
    const weight=criteria.reduce((sum,c)=>sum+(features.includes(c.key)?c.weight:0),0)
    const quality=criteria.reduce((sum,c)=>sum+(features.includes(c.key)?guideEvidence(p,c.key)*c.weight:0),0)
    const mask=criteria.reduce((m,c,i)=>features.includes(c.key)?m|(1<<i):m,0)
    return {p,mask,weight,quality}
  }).filter(row=>row.mask).sort((a,b)=>b.weight-a.weight||b.quality-a.quality)
  const unions=new Map([[0,[]]])
  for(const {p,mask} of ranked){
    for(const [bits,stops] of unions){
      if(stops.length>=stopLimit)continue
      const next=bits|mask
      if(!unions.has(next)||unions.get(next).length>stops.length+1)unions.set(next,[...stops,p])
    }
  }
  const best=[...unions.values()].map(stops=>({stops,...coverage(preference,stops)}))
    .filter(c=>c.ok).sort((a,b)=>b.score-a.score||a.stops.length-b.stops.length)[0]
  const selected=new Set(best?.stops)
  const keys=criteria.toSorted((a,b)=>Number(required.includes(b.key))-Number(required.includes(a.key))||b.weight-a.weight)
  for(const {key} of keys){
    if([...selected].some(p=>diyFeatures(p).includes(key)))continue
    const row=ranked.find(({p})=>diyFeatures(p).includes(key))
    if(row)selected.add(row.p)
  }
  for(const {p} of ranked)selected.add(p)
  return [...selected].slice(0,Math.min(8,limit))
}

export function themeEvidence(p,theme){
  return p.guide?.verified?Number(!!knowledgeMatch(p,{theme},diyFeatures(p))):0
}
export function qualityBonus(p){
  return p.features?.includes('commerce')&&!p.cluster?45:0
}

// Once per distinct interest, not once per station. Exploration gives more
// value to new categories, including ones outside the profile. The old learner
// can only break close ties. It cannot cancel a single explicit weight step.
export function diversityBonus(preference,points){
  const union=new Set(points.flatMap(diyFeatures))
  const active=preference.criteria.filter(c=>union.has(c.key)).length
  const factor={interest:0,balanced:600,explore:2000}[preference.novelty]
  return active*900+union.size*factor
}
export function preferenceReason(preference,stops,pool,quick,locked){
  const matched=[],missing=[],unknown=[],clues=[]
  const features=diyFeatures
  for(const {key,label,weight} of preference.criteria){
    const eligible=stops.filter(p=>features(p).includes(key))
    const hit=eligible.find(p=>guideEvidence(p,key))??eligible[0]
    if(hit){
      matched.push(label)
      const basis=guideEvidence(hit,key)?hit.guide.discovered?'公开资料':'地点导览':'名称或分类'
      clues.push(hit.name+'（'+label+'，权重 '+weight+'，依据'+basis+'）')
    }else if(pool.some(p=>features(p).includes(key)))missing.push(label)
    else unknown.push(label)
  }
  const pace={slow:'慢游',normal:'常速',brisk:'快走'}[preference.pace]
  const style={interest:'偏重高权重兴趣',balanced:'兼顾兴趣和种类',explore:'优先体验不同类别'}[preference.novelty]
  const why=quick?(locked?'保留手动调整后的站点和停留。':pace+'节奏，'+style+'。'):
    '保留指定地点和停留要求，仅在允许的活动候选中按偏好比较。'
  const reason=why+(clues.length?clues.join('、')+'。':'没有核对到匹配线索。')+
    (missing.length?'其他候选有相关线索，本路线未选入。':'')+
    (unknown.length?'当前候选缺少明确依据，无法确认。':'')
  const base={name:preference.name,matched,missing,unknown,reason}
  if(!quick)return base
  const labels=keys=>preference.criteria.filter(c=>keys.includes(c.key)).map(c=>c.label)
  const {score,required,minimum}=coverage(preference,stops)
  const seen=new Set()
  const coverageByStop=stops.map(p=>{
    const single=coverage(preference,[p])
    const gain=percentage(preference.criteria,new Set(single.matched.filter(k=>!seen.has(k))))
    for(const key of single.matched)seen.add(key)
    return {matched:labels(single.matched),score:single.score,gain}
  })
  return {...base,score,required:labels(required),minimum,coverageByStop}
}
