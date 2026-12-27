import {pointDistanceMeters} from './protocol.mjs'
import {themeKey} from './interests.mjs'
import {featuresOf,isAncillary,listingName} from './preference.mjs'

// Use real POIs as arrival anchors. Never turn a radius into a polygon or
// connect two unrelated coordinates to simulate a walkable street.
const area=/(?:街区|片区|商圈|购物中心|商业中心|商场|百货大楼|购物广场|商业综合体|园区|艺术区|景区|公园|游园|花园|园林|绿地|植物园|湿地|市集|集市|早市|夜市|市场|菜场|菜市)$/
const line=/(?:胡同|里弄|弄堂|街|巷|街巷|步道|栈道|绿道|长廊|滨河路|河岸|湖岸|河堤|湖堤)$/
const indoor=/(?:购物中心|商业中心|商场|百货大楼|购物广场|商业综合体|博物馆|博物院|纪念馆|展览馆|美术馆|艺术馆|艺术中心|艺术空间|展馆|画廊|工坊|手作坊|艺术工场|书店|书局|书屋)$/
const gate=/(?:出入口|入口|出口|[东南西北正大]门)$/
function shape(p,name,has){
  if(p.cluster)return 'area'
  if(has('food')||gate.test(name))return 'point'
  if(p.guide?.verified&&['point','line','area'].includes(p.guide.kind))return p.guide.kind
  if(area.test(name))return 'area'
  if(line.test(name))return 'line'
  if(has('commerce')&&/购物中心|百货商场/.test(p.type))return 'area'
  if((has('street')||has('commerce'))&&/步行街|特色商业街/.test(p.type))return 'line'
  if(has('garden')&&!/亭|榭|塔|桥|台|楼|碑/.test(name))return 'area'
  return 'point'
}

export function exploration(p,preference,theme,explicitVisit){
  const keys=featuresOf(p),has=key=>keys.includes(key)
  const name=listingName(p)
  const kind=shape(p,name,has)
  const focus=preference?.criteria.filter(c=>has(c.key)).toSorted((a,b)=>b.weight-a.weight)[0]?.key??
    themeKey(theme)
  // A landscaped junction or a museum with a garden is not a park visit.
  const park=has('garden')&&(!p.guide?.verified||p.guide.park===true)
  const inside=kind!=='line'&&!p.cluster&&!gate.test(name)&&
    (has('food')||p.guide?.verified&&(p.guide.mall||p.guide.gallery)||indoor.test(name)||kind==='area'&&(park||has('market')))
  const visit=explicitVisit??(inside?'inside':'outside')
  let purpose
  if(visit==='pass')purpose='沿途经过'
  else if(visit==='unknown')purpose='到达后确认参观方式'
  else if(visit==='inside'){
    purpose=has('food')?(/咖啡|茶馆|甜品|烘焙|糕点/.test(name)?'进店小憩':'进店用餐'):
      has('bookstore')?'进店选书':has('commerce')?'入内逛店':has('market')?'入场逛市集':
      park?'入园慢逛':has('art')?'入内看展或参观工坊':'入内参观'
  }else{
    purpose=focus==='photo'?'取景拍摄':focus==='commerce'||p.cluster?'沿街逛店':
      focus==='water'?(kind==='line'?'沿岸漫步':'观察水岸景观'):
      focus==='industrial'?'观察工业遗存':kind==='line'?'沿街慢逛':kind==='area'?'在周边慢逛':
      focus==='modern'?'观察建筑立面':focus==='historic'?'观察建筑外观':'从街边看外观'
  }
  const basis=p.cluster?'周边检索样本中有多种零售业态，仅用此店作集合点，商圈边界未知。':
    p.guide?.verified?(p.guide.level==='basic'?'依据公开地点名录。':'依据已核对的地点导览。'):'依据地点名称或分类，实际开放和通行条件待核实。'
  const radiusM=p.cluster?150:100
  const evidence=basis+(kind==='line'?'按地点坐标到达，未核实整段通行。':
    kind==='area'?'建议探索半径约 '+radiusM+' 米，实际边界以现场为准。':'')
  return {visit,space:{kind,purpose,evidence,...(p.cluster?{meetingOnly:true}:{}),...(kind==='area'?{radiusM}:{})}}
}

// A single chain, a mall's tenants or duplicated listings are not independent
// evidence. Require four distinct anchorable retailers across three subtypes.
export function retailClusters(rows){
  const shops=[]
  for(const p of rows){
    if(!/^06(?!00|01|02|07)\d{4}$/.test(p.typecode)||isAncillary(p)||p.parent&&p.parent!=='0'||
        !/(?:店|书屋|书局|服饰|珠宝|鞋帽|玩具|百货|眼镜|花艺|文具)$/.test(listingName(p))||
        /批发|专营|五金|二手|汽修|维修|烟酒|器材|设备|零件|药店|超市|售后/.test(p.name))continue
    if(shops.some(q=>q.poi_id&&p.poi_id===q.poi_id||listingName(q)===listingName(p)||pointDistanceMeters(q,p)<10))continue
    shops.push(p)
  }
  const clusters=[]
  const sets=shops.map(p=>({anchor:p,neighbors:shops.filter(q=>pointDistanceMeters(q,p)<=150)}))
    .sort((a,b)=>b.neighbors.length-a.neighbors.length)
  const used=new Set()
  for(const {anchor,neighbors} of sets){
    if(neighbors.length<4||neighbors.some(n=>used.has(n))||
       new Set(neighbors.map(q=>q.typecode.slice(0,4))).size<3)continue
    for(const q of neighbors)used.add(q)
    clusters.push({...anchor,cluster:true,features:['commerce']})
  }
  return clusters
}

// A street label is not a licensed street shape. Highlight just the contiguous
// step the walking service identified by this street's own name near the stop.
export function streetSection(stop,...legs){
  if(stop.space?.kind!=='line')return stop.space
  const name=stop.name.normalize('NFKC').trim()
  for(const leg of legs)for(const step of leg?.steps??[]){
    if(!name||step.road!==name||step.polyline?.length<2)continue
    if(step.polyline?.some(([lng,lat])=>pointDistanceMeters({lng,lat},stop)<=80))
      return {...stop.space,path:step.polyline,evidence:'仅标出高德路线中通过的同名路段，未核实整条街道范围。'}
  }
  return stop.space
}
