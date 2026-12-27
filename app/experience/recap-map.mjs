import {drawMap,mapData} from '../r1/street.mjs'

// Read-only view of journeys.trips() data. No location, lookup, planning or
// storage dependency and no route data in the DOM beyond the rendered view.
export function showRecap(root,{demoRoute,arrivedCount,stopCount,state},node,duration){
  const trip={demoRoute,arrivedCount,stopCount,state}
  const {points,checked}=mapData({mode:'recap',trip})
  if(!checked)return false
  const box=node(root,'section','','recap-route recap-map')
  box.dataset.testid='recap-route'
  const header=node(box,'div','','line')
  node(header,'h3','全程路线图')
  node(header,'span','离线模拟','badge')
  function action(parent,key,label,cls,fn){
    const b=node(parent,'button',label,cls)
    b.type='button'
    b.dataset.testid=key
    b.onclick=fn
    return b
  }
  action(header,'recap-fit','查看全程','recap-fit',()=>select(-1,true))
  const card=node(box,'div','','recap-frame')
  const canvas=node(card,'div','','recap-canvas')
  const info=node(card,'div','','recap-info')
  info.setAttribute('role','status')
  node(box,'small','确认时的规划路线 · 非实际 GPS 轨迹。底图为模拟街区，不能用于导航。','recap-caption')
  const stats=node(box,'div','','recap-stats')
  for(const [label,value] of [['计划距离',demoRoute.meters+' 米'],['步行预计',duration(demoRoute.walk)],['全程预计',duration(demoRoute.total)]]){
    const part=node(stats,'div')
    node(part,'small',label)
    node(part,'strong',value)
  }
  const statuses={origin:'起点',arrived:'已手动确认到达',pending:'未确认到达'}
  const list=node(box,'ol','','recap-stations')
  const rows=points.map(({name,mark,status,index:i})=>{
    const li=node(list,'li')
    li.dataset.status=status
    const button=action(li,'recap-stop-'+i,'','recap-station',()=>select(focus===i?-1:i,true))
    const leg=demoRoute.legs[i-1],stay=demoRoute.timeline[i].stay
    node(button,'span',mark,'recap-num')
    const body=node(button,'span')
    node(body,'b',name)
    node(body,'small',[statuses[status],leg&&leg.meters+' 米',leg&&'步行 '+duration(leg.seconds),
      stay?'停留 '+duration(stay):''].filter(Boolean).join(' · '))
    return button
  })
  let focus=-1,expanded=false
  function toggle(){
    expanded=!expanded
    canvas.classList.toggle('expanded',expanded)
    select(focus,false)
    card.scrollIntoView({block:'center'})
    canvas.querySelector('[data-testid=map-expand]').focus({preventScroll:true})
  }
  function select(i,fromList){
    focus=i
    const selected=points[focus]
    rows.forEach((row,k)=>row.setAttribute('aria-pressed',String(k===focus)))
    info.replaceChildren()
    if(selected){
      node(info,'strong',selected.mark+' · '+selected.name)
      node(info,'span',statuses[selected.status],'recap-state')
    }else{
      node(info,'span','手动确认 '+arrivedCount+' / '+stopCount+' 站','recap-reached')
      if(arrivedCount<stopCount)node(info,'span','未确认 '+(stopCount-arrivedCount)+' 站','recap-pending')
      else node(info,'span','点选站点查看','recap-hint')
    }
    const view=drawMap(canvas,{mode:'recap',trip,focus,expanded,onToggle:toggle,onStop:k=>{
      select(k===focus?-1:k,false)
      canvas.querySelectorAll('.cwmap-pin')[k].focus({preventScroll:true})
    }})
    if(fromList){
      view.fit()
      card.scrollIntoView({block:'center'})
    }
  }
  select(-1,false)
  return true
}
