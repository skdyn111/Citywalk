// Only the station itself qualifies. The around query may also return
// children, entrances or shops. Keep the supplier identity until selection.
import {label,inBeijing,publicQuery,station,isExit} from './place-intent.mjs'
import {pointDistanceMeters as distance} from './protocol.mjs'
import {publicPoint} from './reference.mjs'

export const stationSearch=Object.freeze({category:'地铁站',radius:1600})
const ancillary=/公交|停车|出入口|入口|出口|进站口|出站口|售票|餐饮|酒店|商店|商场|便利店|超市|银行|卫生间|管理处|施工|暂未开放|临时关闭|停运|禁止通行|暂停|规划中|暂缓/

export function stationRows(origin,rows,date){
 const accepted=[],ids=new Set(),names=new Set()
 for(const row of rows){
  if(!row||row.typecode!=='150500'||typeof row.poi_id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(row.poi_id)||
    !publicQuery(row.name)||!publicPoint(row)||!inBeijing(row)||row.closed||row.inaccessible||
    row.closedToday&&row.openDate===date||ancillary.test(row.name+' '+(row.type??'')))continue
  const name=label(row.name),match=station(name)
  if(match&&isExit(match)||/店$|地铁站.+|^(?:地铁站?|站)$/.test(name))continue
  const key=match?.[1]??name
  const meters=distance(origin,row)
  if(meters<=2||meters>stationSearch.radius||ids.has(row.poi_id)||names.has(key)||
    accepted.some(p=>distance(p,row)<=2))continue
  ids.add(row.poi_id)
  names.add(key)
  accepted.push(row)
 }
 return accepted.sort((a,b)=>distance(origin,a)-distance(origin,b))
}

// A turn back towards the preceding stop is a soft tiebreaker. Use only
// verified road endpoints. The projected loss of progress is bounded by
// the actual last leg and never added to displayed distance or time.
export function stationScore(result){
 const [before,leg]=result.legs.slice(-2)
 const point=([lng,lat])=>({lng,lat})
 const from=point(before.path[0]),last=point(leg.path[0]),station=point(leg.path.at(-1))
 const back=Math.max(0,distance(from,last)-distance(from,station))
 return result.meters+Math.min(leg.meters,back)
}
