// Correcting a venue must preserve a separately identified purpose (e.g. 烧香).
export function renamePlace(activity,value){
  const old=activity.place
  if(activity.type==='category'){
    delete activity.action
    delete activity.activityType
  }else if(old&&activity.action?.includes(old))activity.action=activity.action.replace(old,value)
  activity.place=value
}

// Editing one public name requires no model call. The server checks the new
// text, the bid and every selected option again. Never copy a POI into a turn.
export function placeRepair({section,group,choices,draft,button,node,flow,update,issue}){
  if(!group.query)return
  const reason=issue?.message||group.issue
  if(reason)node(section,'p',[reason,...issue?.fixes||[]].join(' '),group.unresolved?'note':'hint')
  const editor=node(section,'details')
  editor.open=!!group.unresolved
  node(editor,'summary','修改'+group.label+' · '+group.query)
  const label=node(editor,'label','公开地名或公开场所地址')
  const field=node(label,'input')
  field.type='text'
  field.autocomplete='off'
  field.maxLength=60
  field.value=group.query
  field.dataset.testid='repair-'+group.key
  node(editor,'small','可补充所在区、地铁出口或场馆入口。请勿填写私人住址。其他条件会保留。')
  const error=node(editor,'p','','danger')
  error.setAttribute('role','status')
  const apply=button(editor,'只修改'+group.label+'并重新匹配','repair-apply-'+group.key,async()=>{
    const value=field.value.trim()
    if(!value||value===group.query){error.textContent='请先改写这个地点。';field.focus();return}
    if(!/^[\p{Script=Han}a-zA-Z0-9·()（） \-]+$/u.test(value)||/\d{6}|酒店|住址|住宅|我家|小区|宿舍|房间号|公寓/.test(value)){
      error.textContent='请使用公开地标或公共场所地址，不含私人信息。';return
    }
    const next=structuredClone(draft)
    if(group.key==='start'||group.key==='end')next[group.key]=value
    else{
      const activity=next.activities.find(a=>a.id===group.key)
      if(!activity||activity.type==='category')throw Error('活动已改变，请返回核对。')
      renamePlace(activity,value)
    }
    const keep={...flow.choices,...choices}
    delete keep[group.key]
    flow.choices=keep
    await update(next)
  },'secondary wide')
  field.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();apply.click()}}
}
