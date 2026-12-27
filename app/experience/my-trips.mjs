import {themes} from '../planning/client.mjs'
import {transit,cycling,travelLabel,elapsedText,beijingClock,beijingStamp} from './navigation.mjs'

const modeName={quick:'城市探索',itinerary:'智能行程'}
const labels={
  CONFIRMED:'待出发',WALKING:'进行中',ARRIVED:'进行中',FINISHED:'已完成',
  ENDED_EARLY:'提前结束',CANCELLED:'已取消',EXPIRED:'已过期',
  pending:'待出发',recheck:'待出发 · 需重新核验',cancelled:'已取消',
}
const active=state=>['CONFIRMED','WALKING','ARRIVED'].includes(state)
const beijing=ms=>beijingStamp(ms).slice(0,16)
const endpoint=d=>({
  fixed:d.end||'待补终点',return:'回到起点',nearby:'附近地铁站',free:'自由结束',
})[d.endMode]
const when=d=>[d.date,d.depart].filter(Boolean).join(' ')
const span=d=>d.mode==='quick'?d.minutes:d.durationMinutes
const name=d=>d.theme==='quiet'?'安静':themes[d.theme]
const path=d=>(d.start||'待补起点')+' → '+endpoint(d)
const arrived=t=>'手动确认到达 '+t.arrivedCount+' 站'
const review=t=>t.hasFeedback?'已评价':'未评价'

const pendingRequest=r=>r.status==='pending'||r.status==='recheck'
export const planCount=memory=>memory?.requests?.filter(pendingRequest).length??0
const titleFor=trip=>{
  const title=trip.title||modeName[trip.mode]
  const suffix=' · '+trip.tripId.slice(0,8)
  const label=title.endsWith(suffix)?title.slice(0,-suffix.length):title
  if(trip.mode==='itinerary'&&label==='智能行程'){
    const activities=trip.draft?.activities?.map(a=>a.action||a.place).filter(Boolean)??[]
    return activities.slice(0,2).join(' · ')||'北京漫步'
  }
  return transit(trip)?label.replace('漫步','公交出行'):cycling(trip)?label.replace('漫步','骑行'):label
}
// Saved conditions stay in the planner. Once used, a confirmed receipt replaces
// its plan. Recheck moves an expired receipt back to the planner exactly once.
function entries(trips,requests,plans){
  const linked=new Map(requests.filter(r=>r.linkedTripId).map(r=>[r.linkedTripId,r]))
  const rows=[]
  for(const trip of trips){
    const request=linked.get(trip.tripId)
    const pending=trip.state==='EXPIRED'&&request&&pendingRequest(request)
    if(Boolean(pending)!==plans)continue
    rows.push({trip,request,pending,state:pending?request.status:trip.state,id:trip.tripId,title:titleFor(trip),
      mode:trip.mode,draft:trip.draft??request?.draft,at:trip.startedAt??trip.savedAt})
  }
  if(plans)for(const request of requests){
    if(request.linkedTripId&&trips.some(t=>t.tripId===request.linkedTripId))continue
    if(!pendingRequest(request)&&request.status!=='cancelled')continue
    const {draft,requestId:id,status:state,createdAt:at}=request
    rows.push({request,draft,id,state,at,mode:draft.mode,pending:pendingRequest(request),
      title:draft.mode==='quick'?(name(draft)||'城市')+(transit(draft)?'公交出行':cycling(draft)?'骑行':'漫步'):draft.activities?.[0]?.place||'智能行程'})
  }
  const rank=row=>active(row.state)||row.pending?0:1
  return rows.sort((a,b)=>rank(a)-rank(b)||(a.pending&&b.pending?when(a.draft).localeCompare(when(b.draft)):b.at-a.at))
}

// Cancelled and expired receipts also have endedAt, but it marks a status change.
function showTimes(root,trip,node,demo,brief=false){
  const {state,startedAt,endedAt}=trip
  const complete=state==='FINISHED'||state==='ENDED_EARLY'
  const elapsed=complete&&elapsedText(startedAt,endedAt)
  const start=beijingStamp(startedAt),end=elapsed&&beijingStamp(endedAt)
  const label=demo?'模拟':'实际'
  const tag=brief?'small':'p'
  if(elapsed)node(root,'b',label+'用时 '+elapsed)
  if(brief&&end&&start.slice(0,10)===end.slice(0,10)){
    node(root,tag,start+' – '+beijingClock(endedAt))
  }else{
    if(start)node(root,tag,label+'出发 '+start)
    else if(!brief)node(root,tag,'未记录出发时间')
    if(end)node(root,tag,label+'结束 '+end)
  }
  if(complete&&!elapsed)node(root,'small','起止时间缺失或异常，无法计算用时。')
  if(!brief){
    if(elapsed)node(root,'small','从点击开始计至确认结束，包含停留和等待。')
    const event={EXPIRED:'执行失效',CANCELLED:'取消时间'}[state]
    const stamp=event&&beijingStamp(endedAt)
    if(stamp)node(root,tag,event+' '+stamp)
  }
}

const planTime=value=>value.replace(/^\+1 /,'次日 ')
function showPlanTimes(root,d,node,plans){
  const depart=when(d),minutes=span(d)
  const limits=[minutes&&'可用时长 '+minutes+' 分钟',d.latest&&'截止 '+planTime(d.latest)].filter(Boolean)
  if(depart)node(root,'small',(plans?'计划出发 ':'原计划出发 ')+depart)
  if(limits.length)node(root,'small',limits.join(' · '))
}

function showPlan(root,d,node,plans){
  const plan=node(root,'section','','trip-summary')
  node(plan,'h3',plans?'出行计划':'原计划')
  if(d.mode==='quick')node(plan,'b',[travelLabel(d),name(d)].filter(Boolean).join(' · '))
  showPlanTimes(plan,d,node,plans)
  node(plan,'b',path(d))
  if(d.activities.length){
    node(plan,'small',d.orderPolicy==='flexible'?'活动顺序可调整':'按填写顺序安排活动')
    for(const [index,a] of d.activities.entries()){
      const visit={inside:'入内',outside:'外观',pass:'途经'}[a.visit]
      const description=[(index+1)+' · '+(a.place||'待补地点'),a.action,visit,a.required?'必去':'可选',
        a.stay?(a.staySource==='suggested'?'建议停留 ':'停留 ')+a.stay+' 分钟':'',
        a.from&&'最早 '+planTime(a.from),a.to&&'最晚 '+planTime(a.to)].filter(Boolean)
      node(plan,'p',description.join(' · '),'hint')
    }
  }
  const limits=[d.earliest&&'最早结束 '+planTime(d.earliest),d.target&&'希望结束 '+planTime(d.target),
    d.maxWalk!=null&&'步行上限 '+d.maxWalk+' 米',
    d.maxSpend!=null&&'预算 '+d.maxSpend+' 元',d.avoidPaid&&'避开收费'].filter(Boolean)
  if(limits.length)node(plan,'small',limits.join(' · '))
}

export function myTrips({root,trips=[],memory,selected,node,button,onDetail,onRestore,
  section='records',demo=false,drawRoute,share,onRecalculate,onReplan,onReview,onDelete,onContinue,onCancel}){
  const plans=section==='plans'
  const rows=entries(trips,memory?.requests??[],plans)
  if(!selected){
    if(!rows.length){
      node(root,'h2',plans?'暂无待出行计划':'还没有行程记录')
      node(root,'p',plans?'在规划页保存一份出行条件，出发前再核验路线。':'确认行程后就会自动记录。主动保存的条件可在「待出行计划」查看。')
      return
    }
    if(!plans){
      const done=rows.filter(r=>r.trip.startedAt!=null)
      const stats=node(root,'div','','recap-stats')
      for(const [label,value] of [['已出发',done.length+' 次'],['手动到达',done.reduce((a,r)=>a+r.trip.arrivedCount,0)+' 站'],['已评价',done.filter(r=>r.trip.hasFeedback).length+' 次']]){
        const part=node(stats,'div')
        node(part,'small',label)
        node(part,'strong',value)
      }
    }
    let cancelled=false
    for(const [i,row] of rows.entries()){
      const {state,trip,draft}=row
      if(plans&&!row.pending&&!cancelled){
        cancelled=true
        node(root,'h3','已取消的计划','cancelled-heading')
      }
      const card=node(root,'article','','route recap-list-item')
      const line=node(card,'div','','line')
      node(line,'b',transit(draft??trip)?'公交出行':cycling(draft??trip)?'快速骑行':modeName[row.mode])
      node(line,'span',labels[state],'badge')
      node(card,'h2',row.title)
      if(plans&&row.mode==='quick')node(card,'small',travelLabel(draft??trip))
      if(draft)node(card,'p',path(draft),'chain')
      if(!plans)showTimes(card,trip,node,demo,true)
      if(draft)showPlanTimes(node(card,'div','','recap-plan-window'),draft,node,plans)
      else if(trip?.startedAt==null&&beijing(row.at))node(card,'small','保存于 '+beijing(row.at))
      const tools=node(card,'div','','line')
      if(!plans&&trip.startedAt!=null)node(tools,'small',[arrived(trip),trip.canRate&&review(trip)].filter(Boolean).join(' · '))
      button(tools,'查看详情','trip-detail-'+i,()=>onDetail(row.id))
    }
    return
  }

  const row=rows.find(r=>r.id===selected)
  if(!row){
    node(root,'p','这条信息已更新。请返回列表查看最新状态。','note')
    return
  }
  const {draft,trip,request,pending,state}=row
  const cover=node(root,'section','','recap-cover')
  const line=node(cover,'div','','line')
  const mode=transit(draft??trip)?'公交出行':cycling(draft??trip)?'快速骑行':modeName[row.mode]
  const date=beijing(row.at).slice(0,10).replaceAll('-','.')
  node(line,'small',[mode,date].filter(Boolean).join('  /  '))
  node(line,'span',labels[state],'badge')
  node(cover,'h2',row.title)
  if(plans&&row.mode==='quick')node(cover,'small',travelLabel(draft??trip))
  if(draft)node(cover,'p',path(draft))
  if(!plans&&trip.startedAt!=null){
    const detail=[arrived(trip),trip.canRate&&review(trip)]
    const facts=node(cover,'div','','recap-facts')
    for(const part of detail.filter(Boolean))node(facts,'small',part)
    if(trip.canRate)share?.(cover,trip)
  }
  if(!plans&&trip){
    const actual=node(root,'section','','route recap-times')
    node(actual,'h3',demo?'演示进度':'实际进度')
    showTimes(actual,trip,node,demo)
    if(trip.stopCount)node(actual,'p','计划 '+trip.stopCount+' 站 · '+arrived(trip))
    if(!draft)node(actual,'small','这份历史记录未保留出行条件。')
    if(!active(state)&&trip.startedAt!=null&&!drawRoute?.(root,trip)){
      const fallback=node(root,'div','','trip-summary')
      node(fallback,'h3','全程路线')
      node(fallback,'p',demo?'模拟路线已失效或未保留，无法还原原图。下方仅显示手动到站进度。':
        '高德路线仅在行程有效期内可用，结束后不保存原始路线。下方仅显示手动到站进度。','hint')
      if(trip.stopCount>0){
        const trail=node(fallback,'ol','','recap-trail')
        for(let i=1;i<=trip.stopCount;i++){
          const reached=i<=trip.arrivedCount
          const dot=node(trail,'li',String(i),reached?'visited':'')
          node(dot,'span',reached?'已确认到达':'未确认到达','trail-label')
        }
        node(fallback,'small','深色代表已手动确认到达，空心代表未确认到达。')
      }
      if(draft){
        node(fallback,'small','重新核验会生成新路线，非原路线。')
        if(onRecalculate&&draft.start&&draft.activities.every(a=>a.place)&&
          (draft.endMode!=='fixed'||draft.end))
          button(fallback,'重新检索候选地点','trip-recalculate',()=>onRecalculate(trip),'secondary wide')
      }
    }
  }
  if(draft)showPlan(root,draft,node,plans)
  if(active(state)){
    button(root,state==='CONFIRMED'?'查看待出发行程':'继续行程','trip-continue',()=>onContinue(trip),'primary wide')
    return
  }
  if(pending){
    node(root,'small','计划可恢复至 '+beijing(request.expiresAt))
    button(root,'恢复计划并重新核验','trip-restore',()=>onRestore(request),'primary wide')
    if(onCancel)button(root,'取消计划','trip-cancel',()=>onCancel(request))
  }else if(draft){
    button(root,plans?'重新规划':'按原条件重新规划路线','trip-replan',()=>onReplan(trip?.draft?trip:request),'primary wide')
  }
  if(!plans&&trip.canRate)button(root,trip.hasFeedback?'查看评价':'补充评价','trip-review',()=>onReview(trip),'secondary wide')
  button(root,plans?'删除计划':'删除行程','trip-delete',()=>onDelete(plans?request:trip),'text danger')
}
