// A choice is local to this view. Only the explicit apply button may start a
// replacement. Neither the previous route nor its confirmation is edited here.
function hours(point,visit,simulated){
 if(visit!=='inside')return visit==='outside'?'外观地点的现场通行条件待确认':'途经地点的现场通行条件待确认'
 if(!point?.hours)return '出行日营业时间未确认'
 return (simulated?'模拟时段 ':'高德今日营业时段 ')+point.hours
}

export function replacementButton({row,stop,groups,button,open}){
 const group=stop.category&&groups?.find(g=>g.key===stop.activityId)
 if(!group)return
 const current=group.options.find(p=>p.id===stop.id)
 const note=document.createElement('small')
 note.textContent=hours(current,stop.visit,current?.source==='合成示例')
 row.append(note)
 const target=button(row,'更换地点','replace-place-'+group.key,()=>open(group),'secondary')
 target.setAttribute('aria-label','更换地点，'+group.label+'，当前为'+stop.name)
}

export function replacementPicker({main,group,route,node,button,bottom,
 desktop,bottomMap,mapControls,preview,hasBack=false,back,apply}){
 const stop=route.stops.find(s=>s.category&&s.activityId===group.key)
 const occupied=new Set(route.stops.filter(s=>s!==stop).map(s=>s.id))
 const points=group.options.filter(p=>p.admitted&&!occupied.has(p.id))
 const current=points.findIndex(p=>p.id===stop?.id)
 if(!hasBack)button(main,'返回当前方案','replace-back',back,'text')
 if(current<0){
  node(main,'p','地点候选已变化，请返回路线查看当前方案。','note')
  bottom('返回当前方案','replace-return',back)
  return
 }
 const canMap=!route.simulated&&(!!desktop||preview)
 const map=desktop||bottomMap
 const controls=node(main,'div','','replace-controls')
 const status=node(main,'p','','note')
 status.dataset.testid='replace-error'
 status.setAttribute('role','alert')
 status.hidden=true
 const list=node(main,'div','','group')
 list.setAttribute('role','radiogroup')
 list.setAttribute('aria-label',group.label+'候选地点')
 const rows=[],inputs=[]
 let selected=current,busy=false,commit
 function choose(index,fromMap=false){
  if(busy||!Number.isInteger(index)||!inputs[index]||!list.isConnected)return
  selected=index
  if(selected!==current)status.hidden=true
  inputs[index].checked=true
  if(commit){
   commit.disabled=selected===current
   commit.textContent=commit.disabled?'请选择其他地点':'核验并更换为 '+(selected+1)+' 号地点'
  }
  if(fromMap){
   if(!desktop)rows[index].scrollIntoView({block:'nearest'})
  }else if(canMap)map.focus(index)
 }
 for(const [i,p] of points.entries()){
  const row=node(list,'label','','radio replace-option')
  const input=node(row,'input')
  input.type='radio'
  input.name='replace-choice'
  input.value=p.id
  input.dataset.testid='replace-choice-'+group.key+'-'+i
  input.checked=i===current
  input.onchange=()=>choose(i)
  rows.push(row)
  inputs.push(input)
  const body=node(row,'span')
  node(body,'b',(i+1)+' · '+p.name)
  node(body,'small',i===current?'当前推荐 · '+(route.simulated?'模拟已核验':'步行已核验'):'更换后路线待核验',
    i===current?'replace-checked':'replace-pending')
  node(body,'small',p.type||group.label)
  node(body,'small',[p.adname,p.address||'地址未提供'].filter(Boolean).join(' · '))
  node(body,'small',hours(p,stop.visit,route.simulated))
 }
 const onPick=i=>choose(i,true)
 if(canMap){
  if(desktop)desktop.candidates([{options:points}],{rows,selected:current,onPick})
  else{
   mapControls(controls,{kind:'candidates',points},onPick)
   map.focus(current)
  }
  if(desktop||controls.querySelector('button')){
   button(controls,'在地图定位所选地点','replace-map',async()=>{
    map.focus(selected)
    if(!desktop&&!map.active())return map.open()
    document.getElementById(desktop?'desktop-map':'map-slot')?.scrollIntoView({block:'center'})
   },'text')
   node(controls,'small','地图编号对应下方地点。可点地图或列表选择，核验后才会更换。')
  }
 }
 if(points.length===1){
  node(main,'p','本次只找到这一处可用的'+group.label+'。','hint')
  bottom('返回当前方案','replace-return',back)
  return
 }
 commit=bottom('请选择其他地点','replace-apply',async()=>{
  if(busy||selected===current)return
  busy=true
  commit.disabled=true
  commit.textContent='正在核验路线…'
  status.hidden=true
  inputs.forEach(input=>input.disabled=true)
  try{
   const result=await apply(group.key,points[selected].id)
   if(result?.error&&list.isConnected){
    status.textContent=points[selected].name+' · '+result.error
    status.hidden=false
    status.scrollIntoView({block:'nearest'})
   }
  }finally{
   busy=false
   if(list.isConnected){
    inputs.forEach(input=>input.disabled=false)
    choose(current)
   }
  }
 })
 commit.disabled=true
}
