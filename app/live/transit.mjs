// AMap v5 integrated transit: the plan duration includes waits. Distances
// and durations always come from the service; geometry only rejects data.
import {B1_LIMITS,parsePair,parsePolyline,geometryOffset as offset,object} from '../planning/protocol.mjs'
import {inPilotArea} from '../geo/location.mjs'

export function validDeparture({date,time}){
  if(typeof date!=='string'||!/^20\d\d-\d\d-\d\d$/.test(date)||
    typeof time!=='string'||!/^(?:[0-9]|1[0-9]|2[0-3])-[0-5][0-9]$/.test(time))return false
  const day=new Date(date+'T00:00:00Z')
  return Number.isFinite(+day)&&day.toISOString().slice(0,10)===date
}
export const nightOptions=time=>/^(?:23|[0-4])-[0-5]\d$/.test(time)?{nightflag:'1'}:{}
export function validTransitQuery(params){
  const keys=['origin','destination','city1','city2','date','time','show_fields','output','key']
  const {nightflag}=nightOptions(params.get('time'))
  if(nightflag){
    if(params.get('nightflag')!==nightflag)return false
    keys.push('nightflag')
  }
  if(params.size!==keys.length||!keys.every(key=>params.getAll(key).length===1))return false
  const {origin,destination,city1,city2,date,time,show_fields,output}=Object.fromEntries(params)
  return city1==='010'&&city2==='010'&&validDeparture({date,time})&&show_fields==='cost,polyline,navi'&&
    output==='json'&&origin!==destination&&[origin,destination].every(value=>
      /^\d{3}\.\d{6},\d{2}\.\d{6}$/.test(value)&&inPilotArea(...value.split(',').map(Number)))
}
const point=p=>({longitude:p.lng,latitude:p.lat})
const pair=p=>[p.longitude,p.latitude]
const empty=v=>v==null||v===''||Array.isArray(v)&&!v.length||object(v)&&!Object.keys(v).length
const tolerance=n=>Math.max(B1_LIMITS.distance_tolerance_m,B1_LIMITS.distance_tolerance_ratio*n)
function requireField(ok,code,detail){
  if(!ok)throw Object.assign(Error(code),{reason:code,detail})
}
function integer(value,code,zero=false){
  const n=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value
  requireField(Number.isSafeInteger(n)&&n>=(zero?0:1),code)
  return n
}
function duration(item,code,optional=false){
  const value=item.cost?.duration??item.duration
  if(optional&&empty(value))return undefined
  const seconds=integer(value,code)
  if(item.cost?.duration!=null&&item.duration!=null)requireField(seconds===integer(item.duration,code),code)
  return seconds
}
const display=(v,n)=>typeof v==='string'&&v.length<=n&&!/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(v)?v.trim():''
function endpoints(a,b,start,end,kind){
  requireField(a&&b&&start&&end,'TRANSIT_ENDPOINT',kind+'_MISSING')
  requireField(offset(a,start)<=B1_LIMITS.endpoint_offset_m,'TRANSIT_ENDPOINT',kind+'_ORIGIN')
  requireField(offset(b,end)<=B1_LIMITS.endpoint_offset_m,'TRANSIT_ENDPOINT',kind+'_DESTINATION')
  requireField(offset(a,start)+offset(b,end)<offset(a,end)+offset(b,start)-0.001,'TRANSIT_ENDPOINT',kind+'_REVERSED')
}
export function transitShape(value,meters,code='POLYLINE'){
  requireField(Number.isSafeInteger(meters)&&meters>=0&&meters<=20000,'TRANSIT_DISTANCE')
  const points=parsePolyline(object(value)?value.polyline:value)
  requireField(points&&points.every(p=>inPilotArea(p.longitude,p.latitude)),code)
  let length=0
  for(let i=1;i<points.length;i++)length+=offset(points[i-1],points[i])
  requireField(length<=meters+tolerance(meters),'TRANSIT_DISTANCE',code+'_LENGTH')
  requireField(meters===0||length>0,'TRANSIT_DISTANCE',code+'_EMPTY')
  return {points,length}
}
const sum=(items,key)=>items.reduce((n,item)=>n+item[key],0)

function walking(walk){
  requireField(object(walk),'WALK_OBJECT')
  const meters=integer(walk.distance,'WALK_DISTANCE',true)
  if(!meters&&empty(walk.steps)&&integer(walk.cost?.duration??walk.duration??0,'WALK_DURATION',true)===0)return
  const seconds=duration(walk,'WALK_DURATION')
  requireField(Array.isArray(walk.steps)&&walk.steps.length&&walk.steps.length<=1000,'WALK_STEPS')
  const points=[],steps=[]
  let length=0
  for(const step of walk.steps){
    requireField(object(step),'WALK_STEP')
    const type=step.navi?.walk_type??step.walk_type
    if(type!=null)requireField([0,1,3,4,5,6,7,8,9,11,12,13,18,19,20,21,22,23].includes(integer(type,'WALK_TYPE',true)),
      'TRANSIT_UNSUPPORTED')
    const distance=integer(step.step_distance??step.distance,'WALK_STEP_DISTANCE',true)
    const instruction=display(step.instruction,320)
    requireField(instruction,'WALK_INSTRUCTION')
    requireField(!/打车|乘坐出租|轮渡|游船|索道|观光车/.test(instruction),'TRANSIT_UNSUPPORTED')
    const shape=transitShape(step.polyline,distance,'WALK_POLYLINE')
    const gap=points.length?offset(points.at(-1),shape.points[0]):0
    requireField(gap<=B1_LIMITS.step_gap_m,'TRANSIT_GAP','WALK_STEPS_GAP')
    length+=gap+shape.length
    points.push(...shape.points.slice(points.length&&!gap?1:0))
    requireField(points.length<=10000,'WALK_POLYLINE')
    steps.push({mode:'walk',instruction,road:display(step.road_name,80)||display(step.road,80),
      distance,polyline:shape.points.map(pair)})
  }
  requireField(meters&&sum(steps,'distance')>0&&Math.abs(sum(steps,'distance')-meters)<=tolerance(meters)&&
    length<=meters+tolerance(meters),'TRANSIT_DISTANCE','WALK_LENGTH')
  const start=points[0],end=points.at(-1)
  if(walk.origin!=null||walk.destination!=null)endpoints(parsePair(walk.origin),parsePair(walk.destination),start,end,'WALK')
  return {start,end,part:{mode:'walk',meters,seconds,path:points.map(pair),steps}}
}
function riding(bus){
  requireField(Array.isArray(bus.buslines)&&bus.buslines.length&&bus.buslines.length<=100,'BUS_LINES')
  // Parallel bus lines are alternatives. Keep the service's primary line
  // intact rather than mixing stops or summing parallel rides.
  const vehicle=bus.buslines[0]
  requireField(object(vehicle),'BUS_LINE')
  const line=display(vehicle.name,128),fromStop=display(vehicle.departure_stop?.name,100),
    toStop=display(vehicle.arrival_stop?.name,100),type=display(vehicle.type,40)
  requireField(line&&fromStop&&toStop&&type,'BUS_LABEL')
  requireField(/^(?:(?:普通|常规|快速|夜班|市区|郊区|市郊|社区)?公交|地铁|轨道交通|快速直达专线|无轨电车|有轨电车)(?:线路|专线)?$/.test(type)&&
    !/出租|网约|打车|轮渡|索道|火车|高铁|动车组|机场大巴/.test(line.split(/[（(]/)[0]),'TRANSIT_UNSUPPORTED','BUS_TYPE')
  const meters=integer(vehicle.distance,'BUS_DISTANCE'),seconds=duration(vehicle,'BUS_DURATION',true)
  const {points}=transitShape(vehicle.polyline,meters,'BUS_POLYLINE')
  const start=points[0],end=points.at(-1)
  endpoints(parsePair(vehicle.departure_stop.location),parsePair(vehicle.arrival_stop.location),start,end,'BUS')
  const path=points.map(pair),instruction='在'+fromStop+'乘坐'+line+'，到'+toStop+'下车'
  const steps=[{mode:'transit',instruction,road:line,distance:meters,polyline:path}]
  return {start,end,part:{mode:'transit',line,fromStop,toStop,meters,...(seconds?{seconds}:{}),path,steps}}
}
function planLeg(plan,from,to){
  requireField(object(plan),'PLAN_OBJECT')
  const meters=integer(plan.distance,'PLAN_DISTANCE'),seconds=duration(plan,'PLAN_DURATION')
  requireField(meters<=20000&&seconds<=B1_LIMITS.max_duration_s,'TRANSIT_SEGMENT_LIMIT')
  requireField(Array.isArray(plan.segments)&&plan.segments.length&&plan.segments.length<=100,'PLAN_SEGMENTS')
  const pieces=[]
  for(const segment of plan.segments){
    requireField(object(segment),'SEGMENT_OBJECT')
    for(const [key,value] of Object.entries(segment))
      requireField(empty(value)||['walking','bus','entrance','exit','cost'].includes(key),'TRANSIT_UNSUPPORTED','SEGMENT_MODE')
    if(!empty(segment.walking)){
      const piece=walking(segment.walking)
      if(piece)pieces.push(piece)
    }
    if(!empty(segment.bus)&&!empty(segment.bus.buslines))pieces.push(riding(segment.bus))
  }
  const parts=pieces.map(p=>p.part),access=parts.filter(p=>p.mode==='walk')
  requireField(parts.length<=64,'PARTS_COUNT')
  requireField(parts.length>access.length,'NO_TRANSIT_PATH')
  const walkMeters=sum(access,'meters'),walkSeconds=sum(access,'seconds')
  requireField(walkMeters<=B1_LIMITS.max_distance_m,'TRANSIT_SEGMENT_LIMIT')
  requireField(walkMeters<meters&&Math.abs(sum(parts,'meters')-meters)<=tolerance(meters),'TRANSIT_DISTANCE','PARTS_LENGTH')
  requireField(walkSeconds<seconds&&sum(parts.filter(p=>p.seconds!=null),'seconds')<=seconds,'TRANSIT_DISTANCE','PARTS_DURATION')
  if(plan.walking_distance!=null)
    requireField(Math.abs(integer(plan.walking_distance,'WALK_TOTAL',true)-walkMeters)<=tolerance(walkMeters),'TRANSIT_DISTANCE','WALK_TOTAL')
  endpoints(point(from),point(to),pieces[0].start,pieces.at(-1).end,'PLAN')
  for(let i=1;i<pieces.length;i++){
    const gap=offset(pieces[i-1].end,pieces[i].start)
    requireField(gap<=B1_LIMITS.step_gap_m,'TRANSIT_GAP',
      gap>B1_LIMITS.endpoint_offset_m?'PARTS_GAP_OVER_ENDPOINT_LIMIT':'PARTS_GAP')
  }
  // Never draw artificial connectors between modal paths. Full rendering
  // consumes parts; legacy first-point access gets only the first shape.
  return {from:from.id,to:to.id,transport:'transit',meters,seconds,walkMeters,walkSeconds,
    parts,steps:parts.flatMap(p=>p.steps),path:parts[0].path}
}

// Only whitelisted structural keys and counts go to the diagnostic channel.
const allowed=new Set(('origin destination count distance duration cost steps segments bus buslines departure_stop arrival_stop '+
  'walking walking_distance walking_duration instruction road road_name step_distance navi walk_type polyline id name type location '+
  'taxi railway exit entrance transits via_num via_stops start_time end_time nightflag transit_fee').split(' '))
const keys=obj=>object(obj)?Object.keys(obj).filter(k=>allowed.has(k)):[]
function shapeSchema(value){
  const raw=object(value)?value.polyline:value
  return {format:object(value)?'nested':typeof value,fields:keys(value),
    points:parsePolyline(raw)?.length??0}
}
function schema(route,plans){
  const plan=plans[0],segments=Array.isArray(plan?.segments)?plan.segments:[]
  const walk=segments.find(s=>s?.walking?.steps?.length)?.walking
  const bus=segments.find(s=>s?.bus?.buslines?.length)?.bus
  return {count:plans.length,route:keys(route),plan:keys(plan),cost:keys(plan?.cost),segments:segments.length,
    segment:keys(segments[0]),walking:keys(walk),step:keys(walk?.steps?.[0]),bus:keys(bus),line:keys(bus?.buslines?.[0]),
    walkShape:shapeSchema(walk?.steps?.[0]?.polyline),busShape:shapeSchema(bus?.buslines?.[0]?.polyline),
    walkCost:keys(walk?.cost),busCost:keys(bus?.buslines?.[0]?.cost)}
}
export function parseTransit(payload,from,to,review){
  const route=payload?.route,plans=Array.isArray(route?.transits)?route.transits:[],checked=[]
  const report=selected=>review?.({resource:'walk',transport:'transit',count:plans.length,checked,selected,
    schema:{...schema(route,plans),checks:checked.map(item=>item.detail??item.code)}})
  try{
    requireField(payload?.status==='1'&&payload.infocode==='10000','STATUS')
    if(!plans.length&&(String(payload.count)==='0'||Array.isArray(route?.transits)))
      requireField(false,'NO_TRANSIT_PATH')
    requireField(plans.length&&plans.length<=10,'TRANSITS')
    endpoints(point(from),point(to),parsePair(route.origin),parsePair(route.destination),'ECHO')
    for(const [index,plan] of plans.entries()){
      try{
        const leg=planLeg(plan,from,to)
        checked.push({code:'OK'})
        report(index)
        return leg
      }catch(e){
        if(!e.reason)throw e
        checked.push({code:e.reason,detail:e.detail})
      }
    }
  }catch(e){
    if(!e.reason)throw e
    checked.push({code:e.reason,detail:e.detail})
  }
  report(null)
  const rejected=checked.every(x=>x.code.startsWith('TRANSIT_')||x.code==='NO_TRANSIT_PATH')
  const code=rejected?checked[0].code:'TRANSIT_PROTOCOL'
  throw Object.assign(Error(rejected?'没有通过核验的公交方案，请换地点或入口。':'高德公交分段信息不完整，已停止核验并保留当前条件。'),
    {code,status:422,rejected,transport:'transit'})
}
