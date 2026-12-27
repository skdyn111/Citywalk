import {QUICK_WALK_LIMIT} from '../planning/walk-budget.mjs'
import {continuous} from '../../public/policy.mjs'
// Server adapter based on V93 g35/provider.mjs and app/src/external.mjs.
// No URL, provider key, callback, arbitrary system prompt or model is accepted from the browser.
import {B1_LIMITS,inspectB1Protocol,inspectCycleProtocol,pointDistanceMeters,cycling,routeModes,rideIssue} from '../planning/protocol.mjs'
import {matchPlaces,placeKeyword} from '../planning/reference.mjs'
import {inBeijing,label,publicQuery} from '../planning/place-intent.mjs'
import {todayHours} from '../planning/hours.mjs'
import {categoryFor} from '../planning/categories.mjs'
import {diyParameters,diyRequestKey} from '../planning/diy-search.mjs'
import {stationRows,stationSearch} from '../planning/nearby.mjs'
import {checkedModelMessages} from '../planning/product-intent.mjs'
import {inPilotArea} from '../geo/location.mjs'
import {ensure,input,permitted,exchange} from './transport.mjs'
import {parseTransit,validDeparture,nightOptions} from './transit.mjs'

const types = new Map([
  ['history','110200|140100|140400'], ['market','060700|060500|061000|061001'],
  ['garden','110100'], ['water','110100|110200|150300|190303|190307'],
  ['craft',null],
])
import {validQuickMinutes,quickProfile} from '../planning/client.mjs'
const fields=(obj,list)=>obj && Object.getPrototypeOf(obj)===Object.prototype &&
  Object.keys(obj).every(k=>list.includes(k))
const brief=(v,n)=>typeof v==='string' && v.trim().length && v.length<=n && !/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(v)
const privateText=v=>/(?:@|https?:|www\.|1[3-9]\d{9}|我家|家庭住址|我住在|密钥|口令|密码|手机号|坐标|\d+\.\d{2,}|bearer|api.?key|token)/i.test(v.normalize('NFKC').replace(/\s+/g,''))
function coordinates(p) {
  input(p?.coordinate_system==='GCJ-02' && inPilotArea(p.lng,p.lat))
  return [p.lng,p.lat].map(x=>x.toFixed(6)).join(',')
}
function point(v) {
  if(typeof v!=='string'||!(/^\d{3}(?:\.\d{1,8})?,\d{2}(?:\.\d{1,8})?$/).test(v))return null
  const [lng,lat]=v.split(',').map(Number)
  return inPilotArea(lng,lat)?{lng,lat}:null
}
function places(data,limit,day,named=false) {
  ensure(Array.isArray(data.pois) && data.pois.length<=limit)
  const results=[]
  for(const poi of data.pois) {
    const entrance=point(poi?.navi?.entr_location)??point(poi?.entr_location)
    const pos=entrance??point(poi?.location)
    if(!pos || !brief(poi.id,128) || !brief(poi.name,160) ||
       named&&(!inBeijing(poi)||!/^[a-zA-Z0-9_-]{1,128}$/.test(poi.id.trim())||
        poi.typecode&&String(poi.typecode)&&!/^\d{6}$/.test(poi.typecode)))continue
    const details={}
    for(const field of ['address','type','typecode','parent','adname']) {
      if(brief(poi[field],240))details[field]=poi[field].trim()
    }
    results.push({poi_id:poi.id.trim(),name:poi.name.trim(),...pos,...details,coordinate_system:'GCJ-02',
      hasEntrance:!!entrance,kind:details.typecode?.startsWith('05')?'food':'culture',
      ...todayHours(poi.business?.opentime_today,day)})
  }
  if(!named)ensure(!data.pois.length||results.length)
  return results
}

// One text request can include public child POIs. Retain only the queried
// entrance of the named venue, with the entrance's own ID and location.
function venueEntrance(query) {
  return /^(.+?(?:公园|园林|博物馆|纪念馆|展览馆|美术馆|景区|广场|寺|科技馆|游乐园|动物园|植物园|文化馆|大学))(?:(?:东|西|南|北){1,2}|正|主)(?:第?[一二三四五六七八九十0-9]{1,3}号?)?(?:门|入口|出口)$/.exec(label(query))?.[1]
}
function gateChildren(query,venue,payload,hits,day) {
  const output=[], ids=new Set(hits.map(p=>p.poi_id))
  const local=s=>label(s).replace(/^北京市?/,'')
  for(const p of payload.pois) {
    if(!brief(p?.name,160)||local(p.name)!==local(venue)||!ids.has(p.id)||!Array.isArray(p.children)||
       /^(?:05|06|15)/.test(p.typecode)||/停车|地铁|公交|售票/.test(p.type))continue
    for(const child of p.children){
      if(!brief(child?.id,128)||ids.has(child.id)||!brief(child.name,160)||!point(child.location)||
          !inBeijing(child)||child.adname&&p.adname&&child.adname!==p.adname||
          !/^(?:99|11|14)\d{4}$/.test(child.typecode))continue
      const {id,name,location,typecode,address}=child
      const list=places({pois:[{id,name,location,typecode,address,parent:p.id,adname:p.adname,type:child.type}]},1,day,true)
      // Short child labels have a venue only through this exact vendor
      // parent. Keep the child's real name, location and identifier.
      if(list.length&&!local(name).startsWith(local(venue)))list[0].gateVenue=p.name
      const correct=matchPlaces(query,list)[0]
      if(correct){output.push(correct);ids.add(correct.poi_id)}
      if(output.length>=8)return output
    }
  }
  return output
}

const explanations={
  NO_CYCLING_PATH:'没有返回可用骑行路径，请换入口或调整地点。',
  NO_WALKING_PATH:'没有返回可用步行路径，请换入口或调整地点。',SEGMENT_LIMIT:'单段步行超出 6 公里或 120 分钟的核验范围，请选择较近地点。',
  ENDPOINT_OFFSET_EXCEEDED:'道路起止点离所选位置过远，请换用公开入口。',DIRECTION_MISMATCH:'道路方向与出发、到达顺序不一致，请换入口。',
  STEP_GEOMETRY_GAP:'步行折线衔接不连续，请更换入口或地点。',INVALID_DISTANCE:'未取得有效的步行距离，请更换候选或入口。',
  INVALID_DURATION:'未取得有效的步行时间，请更换候选或入口。',STEP_DISTANCE_MISMATCH:'道路分步距离与总距离不符，请换地点或入口。',
  STEP_GEOMETRY_DISTANCE_EXCEEDED:'道路长度与路线形状不一致，请换入口或地点。'
}
export function walking(payload,from,to,review) {
  return checkedLeg(payload,from,to,'walk',review)
}
export function cycleMessage(detail){
  const step=detail?.stepIndex==null?'':'第 '+(detail.stepIndex+1)+' 步的'
  const key=detail?.field?.split('.').at(-1)
  const label=({instruction:'转向指引',step_distance:'分步距离',polyline:'道路折线',
    duration:'骑行用时',distance:'骑行距离',steps:'骑行步骤'})[key]??'路径格式'
  const reason=({CONFLICT:'在两个字段中不一致',EMPTY:'为空',MISSING:'缺失',TOO_SHORT:'不足两个点',
    TOO_LONG:'超出长度限制',TOTAL_TOO_LONG:'累计点数超限',OUT_OF_RANGE:'超出有效范围',
    NON_INTEGER:'不是整数',INVALID_COORDINATE:'含无效坐标',UNPAIRED:'坐标不成对',DEGENERATE:'没有两个不同的点'})[detail?.reason]??'格式无法核实'
  return '高德骑行路径中，'+step+label+reason+'。'
}
export function bicycling(payload,from,to,transport,review) {
  input(cycling(transport))
  const paths=payload.route?.paths
  if(!Array.isArray(paths))return checkedLeg(payload,from,to,transport,review)
  const durationMeta=[]
  const normalized=paths.slice(0,3).map((path,index)=>{
    if(!path||typeof path!=='object')return path
    const clash=path.cost?.duration!=null&&path.duration!=null&&Number(path.cost.duration)!==Number(path.duration)
    const duration=clash?null:(path.cost?.duration??path.duration)
    durationMeta[index]={durationField:path.cost?.duration!=null?'cost.duration':'duration',durationConflict:clash}
    const steps=path.steps
    return {...path,cost:{duration},steps}
  })
  const p=paths[0]
  const schema={duration:p?.cost?.duration!=null?'cost':p?.duration!=null?'flat':'missing',
    fields:Object.keys(p??{}).filter(k=>/^[a-z_]+$/.test(k)),step:Object.keys(p?.steps?.[0]??{}).filter(k=>/^[a-z_]+$/.test(k))}
  try{return checkedLeg({...payload,route:{...payload.route,paths:normalized}},from,to,transport,r=>review?.({...r,schema}),durationMeta)}
  catch(e){
    if(['INVALID_DURATION','INVALID_STEP_DISTANCE','INVALID_STEPS','RIDE_FORMAT','INVALID_POLYLINE'].includes(e.code)){
      e.rejected=true;e.reasonCode=e.code;e.code='CYCLING_PROTOCOL';e.message=cycleMessage(e.detail)
    }
    throw e
  }
}
function checkedLeg(payload,from,to,transport,review,durationMeta=[]) {
  const ride=cycling(transport),inspect=ride?inspectCycleProtocol:inspectB1Protocol
  const noPath=ride?'NO_CYCLING_PATH':'NO_WALKING_PATH',badFormat=ride?'RIDE_FORMAT':'WALK_FORMAT'
  const asPoint=p=>({longitude:p.lng,latitude:p.lat})
  const paths=payload?.route?.paths,checked=[]
  const count=Array.isArray(paths)?paths.length:0
  const report=selected=>review?.({resource:'walk',count,checked,selected,...(ride?{transport}:{})})
  for(const [index,item] of (count&&count<=10000?paths.slice(0,3):[]).entries()){
    const single={...payload,route:{...payload.route,paths:[item]}}
    const result=inspect({origin:asPoint(from),destination:asPoint(to),http_status:200,payload:single,pathIndex:index,...durationMeta[index]})
    const number=v=>typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&/^\d+(?:\.\d+)?$/.test(v)&&Number.isFinite(+v)?Number(v):null
    const distance=number(item?.distance),seconds=number(item?.cost?.duration)
    if(!result.ok){
      const reason=result.error.code
      const over=reason==='INVALID_DISTANCE'&&distance>B1_LIMITS.max_distance_m||reason==='INVALID_DURATION'&&seconds>B1_LIMITS.max_duration_s
      const code=over?'SEGMENT_LIMIT':reason===noPath?badFormat:reason
      const detail=ride&&(result.error.detail??(code===badFormat?rideIssue(index,'','TYPE'):null))
      checked.push({code,offsetSide:result.error.offsetSide,distance,seconds,...(detail?{detail}:{})})
      continue
    }
    const {max_endpoint_offset_m,max_step_gap_m,step_distance_delta_m}=result.metrics
    if(!Number.isSafeInteger(distance)||!Number.isSafeInteger(seconds)){
      const field=Number.isSafeInteger(distance)?durationMeta[index]?.durationField??'cost.duration':'distance'
      checked.push({code:badFormat,...(ride?{detail:rideIssue(index,field,'NON_INTEGER')}:{})});continue
    }
    const path=[],steps=[]
    const display=(v,max)=>brief(v,max)?v.trim():''
    for(const step of item.steps) {
      const polyline=[]
      const numbers=step.polyline.split(/[,;]/).map(Number)
      for(let i=0;i<numbers.length;i+=2) {
        const point=[numbers[i],numbers[i+1]]
        if(polyline.at(-1)?.[0]!==point[0]||polyline.at(-1)?.[1]!==point[1])polyline.push(point)
        if(path.at(-1)?.[0]!==point[0]||path.at(-1)?.[1]!==point[1])path.push(point)
      }
      // Keep only the checked path's public instructions. Never retain a raw response.
      steps.push({instruction:display(step.instruction,320),road:display(step.road_name,80)||display(step.road,80),
        orientation:display(step.orientation,24),distance:Number(step.step_distance),polyline})
    }
    if(path.length<2){checked.push({code:'INVALID_POLYLINE',...(ride?{detail:rideIssue(index,'polyline','DEGENERATE',0)}:{})});continue}
    checked.push({code:'OK',offset:Math.ceil(max_endpoint_offset_m),gap:Math.ceil(max_step_gap_m),delta:step_distance_delta_m})
    report(index)
    return {from:from.id,to:to.id,meters:distance,seconds,path,steps,
      ...(ride?{transport,walkMeters:0,walkSeconds:0}:{})}
  }
  const issue=checked[0]??{code:Array.isArray(paths)&&!count||payload?.count==='0'?noPath:badFormat}
  report(null)
  const message=explanations[issue.code]??'步行数据缺少有效的道路或折线信息，请换候选或入口。'
  throw Object.assign(Error(ride?message.replaceAll('步行','骑行'):message),issue,
    {status:422,rejected:true,...(ride?{transport}:{})})
}

function modelRequest(messages) {
  let checked
  try { checked=checkedModelMessages(messages) }
  catch(e) {
    if(e.code==='MODEL_INPUT')input(false)
    throw e
  }
  return {model:'deepseek-flash',messages:checked.messages,
    stream:false,temperature:0,thinking:{type:'disabled'},max_tokens:checked.modern?1000:500,response_format:{type:'json_object'}}
}

class ModelFormatError extends Error {
  constructor(){
    super('模型结果不完整或格式不正确，本轮已计次。请核对表单或更正后再试。')
    this.code='INTENT_INVALID'
    this.status=422
  }
}
function modelOutput(payload,maxOutput,options) {
  const {usage,choices}=payload, choice=choices?.[0]
  const model=typeof payload.model==='string'?payload.model.toLowerCase():undefined
  const {prompt_tokens:incoming,completion_tokens:outgoing,prompt_cache_hit_tokens:hit,
    prompt_cache_miss_tokens:miss,total_tokens:total}=usage??{}
  const known=['deepseek-flash','deepseek-v4.1-flash','deepseek-v4.1-flash-1214'].includes(model)
  if((payload.model!==undefined&&!known)||incoming>2000||outgoing>maxOutput)options.halt?.('MODEL_USAGE')
  ensure(known &&
    Number.isSafeInteger(incoming) && incoming>=1 && incoming<=2000 &&
    Number.isSafeInteger(outgoing) && outgoing>=1 && outgoing<=maxOutput &&
    (total===undefined || total===incoming+outgoing) &&
    ((hit===undefined && miss===undefined) || (Number.isSafeInteger(hit) && hit>=0 &&
      Number.isSafeInteger(miss) && miss>=0 && hit+miss===incoming)))
  options.measured?.({model,input:incoming,output:outgoing,hit:hit??0,finish:choice?.finish_reason})
  // Only a verified model and complete, bounded usage make a bad model reply
  // recoverable. Never pass a truncated answer to the intent parser.
  const valid=Array.isArray(choices) && choices.length===1 && choice?.finish_reason==='stop' &&
    choice.message?.role==='assistant' && typeof choice.message.content==='string' &&
    choice.message.content.trim().length>0 && !choice.message.tool_calls
  if(!valid)throw new ModelFormatError()
  return choice.message.content // intent.mjs validates the complete JSON, quotes and base revision.
}

export function createLiveProvider(options={}) {
  const {authorize,now=Date.now}=options
  const day=()=>new Date(now()+28800000).toISOString().slice(0,10)
  const left=options.mode==='quick'?{text:1,around:3,walk:QUICK_WALK_LIMIT,llm:0,coord_convert:1}:
    {text:5,around:4,walk:10,llm:5,coord_convert:1}
  if(continuous(options.policy)){
    const authorized=options.limits?.business?.[options.mode]
    for(const key of Object.keys(left)){
      if(Number.isSafeInteger(authorized?.[key]))left[key]=authorized[key]
    }
  }
  const quickPages=new Set(),fullPages=new Set()
  const controller=new AbortController()
  const stop=()=>controller.abort()
  const request=async(kind,params,signal,transport=kind==='walk'?'walk':undefined)=>{
    ensure(permitted(options,kind) && !controller.signal.aborted && !signal?.aborted,'LIVE_DISABLED')
    if(kind==='walk'&&transport!=='walk')ensure(options.policy.routeModes?.includes(transport),'LIVE_DISABLED')
    ensure(left[kind]>0,'LIVE_LIMIT')
    let approved=false
    try { approved=authorize?.(kind,transport)===true } catch {}
    ensure(approved,'LIVE_DISABLED')
    left[kind]--
    try {
      const data=await exchange(options,kind,params,signal?AbortSignal.any([signal,controller.signal]):controller.signal,Infinity,transport)
      if(kind==='llm')return modelOutput(data,params.max_tokens,options)
      options.upstream?.(/^\d{5}$/.test(data.infocode)?data.infocode:'invalid')
      if(String(data.status)==='0' || data.infocode&&String(data.infocode)!=='10000')options.halt?.('AMAP_REFUSED')
      ensure(data.status==='1' && data.infocode==='10000')
      return data
    } catch(e) {
      // A blocked model or failed conversion must leave manual public-place input available.
      if(e instanceof ModelFormatError)throw e
      if(kind==='llm' || kind==='coord_convert')left[kind]=0
      else if(e.code!=='LIVE_UNKNOWN')stop()
      throw e
    }
  }
  return Object.freeze({
    stop,
    async text(query,mode={}) {
      input(fields(mode,['literal'])&&(mode.literal===undefined||mode.literal===true))
      input(brief(query,60)&&publicQuery(query))
      const term=query.trim(),venue=venueEntrance(term)
      const extra=term==='西单图书大厦'?'北京图书大厦':venue
      // POI 2.0 accepts one keyword. Aliases are checked locally, never
      // sent as a pipe-joined query or used as an unverified replacement.
      const keywords=mode.literal?term:placeKeyword(term)
      input(brief(keywords,64)&&!privateText(keywords)&&!/[|｜]/.test(keywords))
      const payload=await request('text',{keywords,region:'北京市',city_limit:'true',
        page_size:'25',show_fields:venue?'navi,business,children':'navi,business'})
      const date=day(),hits=places(payload,25,date,true)
      const children=venue?gateChildren(term,venue,payload,hits,date):[]
      if(options.review&&(venue||extra||['恭王府','正阳门','西什库教堂'].includes(term))) {
        const raw=hits.concat(children)
        options.review({resource:'text',kind:venue?'gate':extra?'store':'landmark',
          ...(term==='西什库教堂'?{
            mainName:hits.filter(p=>/西什库|北堂/.test(p.name)&&!/主教府|停车|门|公交|配楼/.test(p.name)).length,
            address33:hits.filter(p=>/西什库大街33号/.test(p.address??'')).length,
            church:hits.filter(p=>/教堂|天主堂|座堂/.test(p.name)).length,
            suffix:hits.filter(p=>/教堂|天主堂|座堂/.test(p.name)&&/北堂/.test(p.name)).length
          }:{}),
          ...(venue?{gates:hits.filter(p=>p.name.includes(venue)&&p.name.includes('门')).length,
            gateSuffix:hits.filter(p=>/南[一二三四五12345]?号?门[)）]?$/.test(p.name)).length}:{}),
          topLevel:hits.length,hasParent:!!venue&&hits.some(p=>p.name===venue),
          childSets:payload.pois.filter(p=>Array.isArray(p.children)&&p.children.length).length,
          matchedChildren:children.length,matchedOutside:matchPlaces(term,raw,'outside').length,
          exactName:raw.some(p=>p.name===term),alternateName:!!extra&&raw.some(p=>p.name===extra)})
      }
      return hits.concat(children)
    },
    async around(origin,theme,minutes=90,transport='walk') {
      input(routeModes.includes(transport))
      if(fields(theme,['category','radius'])&&theme.category===stationSearch.category){
        input(options.mode==='itinerary'&&theme.radius===stationSearch.radius)
        const payload=await request('around',{location:coordinates(origin),types:'150500',
          radius:String(theme.radius),sortrule:'distance',page_size:'25',show_fields:'navi,business'})
        const date=day(),nearby=stationRows(origin,places(payload,25,date,true),date)
        options.review?.({resource:'around',kind:'station',pageCount:nearby.length})
        return nearby
      }
      if(fields(theme,['category','radius','second'])){
        const rule=categoryFor(theme.category), distance=theme.radius
        input(options.mode==='itinerary'&&!!rule&&Number.isInteger(distance)&&distance>=100&&distance<=1600)
        input(theme.second===undefined||typeof theme.second==='boolean')
        const keywords=theme.second?rule.alternates?.[0]??rule.keywords:rule.keywords
        input(brief(keywords,40)&&!privateText(keywords)&&!/[|｜]/.test(keywords))
        const payload=await request('around',{location:coordinates(origin),keywords,
          radius:String(distance),sortrule:'distance',page_size:'25',show_fields:'navi,business'})
        const nearby=places(payload,25,day()).filter(p=>pointDistanceMeters(origin,p)<=distance)
        options.review?.({resource:'around',kind:'activity',pageCount:nearby.length,entrances:nearby.filter(p=>p.hasEntrance).length})
        return nearby
      }
      const diy=options.mode==='quick'&&diyParameters(theme,minutes,transport)
      input((diy||types.has(theme))&&validQuickMinutes(minutes))
      const location=coordinates(origin),distance=quickProfile(minutes,transport).searchRadius
      const params=diy||{...(theme==='craft'?{keywords:'手作'}:{types:types.get(theme)}),
        radius:String(distance),sortrule:'distance',page_size:theme==='water'||theme==='market'?'25':'20',show_fields:'navi,business'}
      const page=diy?diyRequestKey(origin,params):'fixed'
      ensure(!quickPages.has(page)&&(!quickPages.size||diy&&!quickPages.has('fixed')),'LIVE_LIMIT')
      if(diy&&+params.page_num>1){
        const previous={...params,page_num:String(+params.page_num-1)}
        input(fullPages.has(diyRequestKey(origin,previous)))
      }
      quickPages.add(page)
      const payload=await request('around',{location,...params})
      const rows=places(payload,+params.page_size,day())
      if(diy)for(const p of rows){
        // Co-listed cultural venues may have several full class codes.
        // A tenant, parking entrance or restaurant cannot inherit a gallery.
        if(/^\d{6}(?:\|\d{6}){1,7}$/.test(p.typecode)){
          const codes=p.typecode.split('|')
          if(codes.every(code=>/^(?:08|11|14|19)/.test(code))){
            p.typecode=codes.find(code=>/^(?:14|11)/.test(code))??codes[0]
          }
        }
      }
      const nearby=rows.filter(p=>pointDistanceMeters(origin,p)<=distance+100)
      if(diy){
        // Record the vendor page length before filtering out unusable
        // entries. Retain no raw response or provider identifiers here.
        const rawCount=payload.pois.length
        const maxDistance=Math.max(0,...rows.map(p=>pointDistanceMeters(origin,p)))
        if(rawCount===+params.page_size&&maxDistance<distance&&params.sortrule==='distance')fullPages.add(page)
        Object.defineProperties(nearby,{rawCount:{value:rawCount},maxDistance:{value:maxDistance}})
      }
      if(options.review)options.review({resource:'around',pageCount:nearby.length,entrances:nearby.filter(p=>p.hasEntrance).length})
      return nearby
    },
    async walk(from,to,signal) {
      const origin=coordinates(from),destination=coordinates(to)
      input(origin!==destination && brief(from.id,128) && brief(to.id,128))
      const payload=await request('walk',{origin,destination,show_fields:'cost,navi,polyline',
        alternative_route:'3',isindoor:'0'},signal)
      return walking(payload,from,to,options.review)
    },
    async ride(from,to,transport,signal) {
      input(cycling(transport))
      const origin=coordinates(from),destination=coordinates(to)
      input(origin!==destination && brief(from.id,128) && brief(to.id,128))
      const payload=await request('walk',{origin,destination,show_fields:'cost,navi,polyline'},signal,transport)
      return bicycling(payload,from,to,transport,options.review)
    },
    async transit(from,to,departure,signal) {
      const origin=coordinates(from),destination=coordinates(to)
      input(origin!==destination && brief(from.id,128) && brief(to.id,128))
      input(fields(departure,['date','time'])&&validDeparture(departure))
      const {date,time}=departure
      const payload=await request('walk',{origin,destination,city1:'010',city2:'010',date,time,...nightOptions(time),
        show_fields:'cost,polyline,navi'},signal,'transit')
      return parseTransit(payload,from,to,options.review)
    },
    async llm(messages) { return request('llm',modelRequest(messages)) },
    async send(data) {
      input(fields(data,['kind','params','signal']) && data.kind==='coord_convert' &&
        fields(data.params,['locations','coordsys']) && data.params.coordsys==='gps' &&
        point(data.params.locations) && /^\d{3}(?:\.\d{1,6})?,\d{2}(?:\.\d{1,6})?$/.test(data.params.locations))
      return request('coord_convert',{locations:data.params.locations,coordsys:'gps'},data.signal)
    },
  })
}
