// Shared by local parsing, form review and the preflight before metered search.
// Examples are editorial suggestions, never selected coordinates or POI hits.
const areas=[
 {local:/首钢园|首钢(?:三|3)号?高炉|金安桥(?:地铁站|站)?|群明湖|秀池/,
  furnace:[{place:'首钢三高炉',hint:'首钢园内的工业遗存，确认是这一座再选择'}],
  shore:[{place:'秀池',hint:'首钢园三高炉旁的水面'},{place:'群明湖',hint:'首钢滑雪大跳台旁的湖区'}]}
]

const waterside=/^(?:水|湖|河|江|海|溪|池)(?:边(?:上)?|旁边?|畔|岸边?)$/
const relation=/(?:旁边|边上|旁|边|附近|周围|周边|一带)$/
const ambiguousFurnace=/^(?:首钢园?(?:内|里)?的?[-·]?)?高(?:炉|路)$/
const within=/^(.{1,24}?(?:公园|园区|景区|街区|大学|园))(?:(?:内|里)的?|的)?(?=.{2,})/

// Only a complete locative phrase is eligible. Never cut an interior qualifier
// from a business name, or turn a request for a service nearby into the landmark.
const landmark=/(?:高炉|桥|宫|寺|楼|塔|湖|池|公园|博物馆|故居|广场|胡同|步道|码头|大厦|美术馆|城墙|天坛|景区|水库|剧院|地铁站|商场|教堂|纪念馆|书店)$/
const motion=/(?:转一圈|走一走|走走|散散步|散步|转转|逛逛|看看|拍拍照|拍照|休息|停留|打卡|坐坐|逛一逛|拍照片|看日落|吧|一下)+$/
function parseSpace(body){
 if(typeof body!=='string'||/不去|别去|不要|取消|不想|除了|以及|还有|返回|回到|回程|、|[，,；;]|先去.+再去/.test(body))return null
 const raw=body.replace(/^(?:我想|我|想|打算|计划|最后|随后|然后|再|先|就|顺便|顺路|前往|去|到|在|看|找|沿着|沿|打卡|有空|有时间|可选)+/,'').replace(motion,'')
 if(!raw||raw.length>60||/去|想|分钟|出发|终点|起点|中途|再|然后|(?:吃|买|喝|坐)个/.test(raw))return null
 const scope=raw.match(within)
 const subject=scope?raw.slice(scope[0].length):raw
 const shore=waterside.test(subject)
 const root=shore?subject:subject.replace(relation,'')
 const furnace=ambiguousFurnace.test(root)
 // Keep both parts when the phrase names a landmark within a named place.
 const place=(scope?.[1]??'')+root
 if(!shore&&!furnace&&(raw===place||place.length<2||!landmark.test(place)))return null
 return {place,raw,shore,furnace,root,scope:scope?.[1]}
}

export function spatialMention(body){
 const spatial=parseSpace(body)
 if(!spatial)return null
 const {place,raw,shore,furnace}=spatial
 const action=shore||furnace?raw:body.match(motion)?.[0]
 return {place,visit:'outside',activityType:'observe',...(action?{action}:{})}
}

export function spatialIssues(draft){
 const issues=[]
 const activities=draft?.activities??[]
 const context=[draft?.start,draft?.end,...activities.map(a=>a.place)].join(' ')
 const area=areas.find(zone=>zone.local.test(context))
 for(const [i,a] of activities.entries()){
  if(typeof a?.place!=='string'||a.type==='category')continue
  const value=a.place.trim()
  // Hand entry is authoritative. If the user typed a locative phrase into
  // the name field, offer the stripped name and let them confirm the edit.
  const parsed=parseSpace(value)
  if(!parsed)continue
  const {place,shore,furnace,root,scope}=parsed
  const originalPlace=parseSpace(a.action)?.place===place?a.action:value
  const relevant=scope?areas.find(zone=>zone.local.test(scope)):area
  const suggestions=furnace?relevant?.furnace??[]:shore?
   (/^[水湖池]/.test(root)?relevant?.shore??[]:[]):[{place}]
  const reason=shore?'描述的是临水环境，请选一处水岸或填写湖泊、河岸的名称':
    !furnace?'包含方位描述，请确认要搜索的地点名称':
    /高路$/.test(root)?'可能是“高炉”的同音字，请确认具体地点':'未指明是哪一座高炉，请确认具体地点'
  issues.push({kind:'ambiguity',code:'CLARIFY',field:'place',activityId:a.id,originalPlace,suggestions,
   message:'第 '+(i+1)+' 项“'+originalPlace+'”'+reason+'。',
   fixes:[suggestions.length?'选择符合原意的地点，或手动填写完整名称。':'填写具体地点名称。']})
 }
 return issues
}
