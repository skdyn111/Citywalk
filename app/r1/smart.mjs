// R1 智能行程只编辑普通产品的草稿。地点检索、算路与确认均由宿主触发。
import {compactTurn, normalizeTurn, TURN_LIMIT} from '/planning/turn-input.mjs'
import {spatialIssues} from '/planning/spatial-intent.mjs'
import {renamePlace} from '/experience/place-repair.mjs'

const sample='从什刹海地铁站出发，先看银锭桥，再逛烟袋斜街，90 分钟内回到起点。'
const endings={return:'回到起点',free:'就地结束',fixed:'指定终点',nearby:'末站附近的地铁站'}
const scopes={along_route:'沿途',near_start:'起点附近',near_end:'终点附近'}
const visits={inside:'入内',outside:'外观',pass:'途经'}
const types={named_place:'指定地点',category:'按类别寻找'}
const conditions={avoidPaid:'尽量避开收费地点'}
const times=['end','endMode','date','depart','durationMinutes','earliest','target','latest','maxWalk','maxSpend','transport',...Object.keys(conditions)]
const perStop=['place','from','to','stay','required','searchScope','visit','type']
const timeText=t=>t?.replace('+1 ','次日 ')||''
const label=a=>[a.action&&a.action!==a.place?a.action:'',a.place||'待补地点'].filter(Boolean).join(' · ')
const endText=d=>d.endMode==='fixed'?'到'+(d.end||'指定终点'):endings[d.endMode]
const combine=parts=>parts.filter(Boolean).join(' · ')
const spec=a=>combine([a.required?'必去':'可选',a.type==='category'?scopes[a.searchScope]||'按类别寻找':'',
  visits[a.visit],a.visit!=='pass'?(a.staySource==='suggested'?'建议 ':'')+a.stay+' 分钟':'',
  a.from||a.to?(timeText(a.from)||'不限')+'–'+(timeText(a.to)||'不限'):''])
const schedule=d=>combine([d.date||'待补日期',d.depart?d.depart+' 出发':'待补时间',d.durationMinutes&&d.durationMinutes+' 分钟'])
const limits=d=>combine([endText(d),d.latest&&timeText(d.latest)+' 前结束',d.earliest&&'最早 '+timeText(d.earliest)+' 结束',d.target&&'希望 '+timeText(d.target)+' 结束',
  d.maxWalk!=null&&'最多走 '+d.maxWalk+' 米',d.maxSpend!=null&&'预算 '+d.maxSpend+' 元',
  ...Object.keys(conditions).filter(k=>d[k]).map(k=>conditions[k]),d.transport!=='walk'&&'需确认步行'])
const el=(root,tag,text='',cls='',key='')=>{
  const n=document.createElement(tag)
  if(text)n.textContent=text
  if(cls)n.className=cls
  if(key)n.dataset.testid=key
  root.append(n)
  return n
}
function btn(root,title,key,click,cls='link'){
  const b=el(root,'button',title,cls,key)
  b.type='button'
  b.onclick=click
  return b
}
function row(root,title,hint,key,click,marker=''){
  const b=btn(root,'',key,click,'row smart-row')
  if(marker)el(b,'span',marker,'smart-number')
  const summary=el(b,'span','','grow')
  el(summary,'strong',title)
  el(summary,'small',hint)
  el(b,'span','›','smart-chevron').ariaHidden='true'
  return b
}
function details(root,label,open=false){
  const box=el(root,'details','','smart-fold')
  box.open=open
  el(box,'summary',label)
  return box
}
function field(root,title,key,value,type='text',hint=''){
  const box=el(root,'label',title,'field')
  const input=el(box,'input','','',key)
  Object.assign(input,{type,placeholder:hint,value:value??'',autocomplete:'off'})
  if(type==='number')input.inputMode='numeric'
  return input
}
function pick(root,title,key,options,value){
  const s=el(el(root,'label',title,'field'),'select','','',key)
  for(const [v,t] of Object.entries(options))el(s,'option',t).value=v
  s.value=value
  return s
}
function check(root,title,key,value=false){
  const box=el(root,'label','','smart-check')
  const input=el(box,'input','','',key)
  input.type='checkbox'
  input.checked=!!value
  el(box,'span',title)
  return input
}
function time(root,title,key,value){
  const box=el(root,'div','','smart-when'),input=field(box,title,key,value?.slice(-5),'time')
  const next=check(box,'次日',key+'-tomorrow',value?.startsWith('+1 '))
  return {input,next,read:()=>input.value&&(next.checked?'+1 ':'')+input.value}
}
function focus(node){
  if(!node)return
  for(let d=node.closest('details');d;d=d.parentElement.closest('details'))d.open=true
  node.focus({preventScroll:true})
  node.scrollIntoView({block:'nearest'})
}
function alert(root,message=''){
  const a=el(root,'div',message,'smart-alert')
  a.hidden=!message
  a.setAttribute('role','alert')
  return (text,input)=>{
    a.textContent=text
    a.hidden=!text
    if(input){
      input.setAttribute('aria-invalid','true')
      input.addEventListener('input',()=>input.removeAttribute('aria-invalid'),{once:true})
      focus(input)
    }
  }
}
function focusReported(root,key){
  if(key)queueMicrotask(()=>{
    const input=[...root.querySelectorAll('[data-testid]')].find(x=>x.dataset.testid===key)
    if(!input||!input.isConnected)return
    input.setAttribute('aria-invalid','true')
    input.addEventListener('input',()=>input.removeAttribute('aria-invalid'),{once:true})
    focus(input)
    input.scrollIntoView({block:'center'})
  })
}
function apply(ctx,next){
  // A successful turn can also clear a field (notably latestSource).
  for(const key of Object.keys(ctx.draft))if(!Object.hasOwn(next,key))delete ctx.draft[key]
  Object.assign(ctx.draft,next)
  ctx.changed()
}
function replace(ctx,fields,close){
  const {state:s,draft:d}=ctx
  s.issues=(s.issues||[]).filter(i=>{
    if(i.activityId&&!d.activities.some(a=>a.id===i.activityId))return false
    if(i.kind==='count')return d.activities.length>4
    return !fields.includes(i.field)&&!fields.includes(i.activityId)
  })
  if(fields.includes('depart'))s.now=false
  s.edited=true
  ctx.changed()
  close?.()
  ctx.go('review')
}
function usable(d){
  return d?.mode==='itinerary'&&Array.isArray(d.activities)&&d.activities.every(a=>typeof a?.place==='string'&&typeof a.id==='string')&&
    ['start','date','depart','latest'].every(k=>typeof d[k]==='string')
}
export function smartInput(ctx){
  const {main,footer,state:s,draft:d,capabilities:cap}=ctx
  const demo=cap.mode==='demo',many=d.activities.length>4
  const unavailable=s.quota|| (many?'请先选出最多 4 项活动。':cap.model!==true||cap.modelState&&cap.modelState!=='available'?
    ({business_limit:'本次整理次数已用完。',limit:'本次整理次数已用完。',held:'整理权限已暂停。'}[cap.modelState]||'本轮文字整理不可用。'):'')
  const heading=el(main,'div','','bt')
  el(heading,'h3',s.history?.length?'还想调整什么？':'想去哪儿，做什么？')
  const input=el(main,'textarea','','smart-words','intent')
  input.setAttribute('aria-label','本轮行程需求')
  input.placeholder=s.history?.length?'例如，把第一站停留改为 20 分钟':'写下地点、活动、时间和返程要求'
  input.value=s.words??''
  const help=el(main,'div','','bt smart-help')
  const count=el(help,'small','','','turn-count')
  const review=()=>ctx.go('review')
  btn(help,d.activities.length?'查看已有条件 ›':'手动填写 ›','manual',review)
  const agree=check(main,demo?'同意本轮离线整理，仅在本机处理':'同意将本轮文字、轮次和活动编号发给 DeepSeek','agree')
  agree.disabled=!!unavailable
  const status=alert(main,unavailable&&unavailable+' 可手动填写。')
  const submit=btn(footer,s.history?.length?'更新并核对':'整理行程  →','turn',submitTurn,'primary')
  const sync=()=>{
    s.words=input.value
    agree.checked=false
    input.removeAttribute('aria-invalid')
    agree.removeAttribute('aria-invalid')
    const n=compactTurn(s.words).length
    count.textContent=n+' / '+TURN_LIMIT+' 字 · 仅填公开信息'
    count.classList.toggle('smart-over',n>TURN_LIMIT)
    submit.disabled=!!(unavailable||s.quota)
    if(!submit.disabled)status('')
  }
  btn(heading,s.history?.length?'修改示例':'填入示例','example',()=>{
    input.value=s.history?.length?'把第一站停留改为 20 分钟':sample
    sync()
  }).disabled=!!unavailable
  input.oninput=sync
  agree.onchange=()=>status('')
  sync()
  async function submitTurn(){
    let text
    try{text=normalizeTurn(input.value)}
    catch(e){agree.checked=false;return status(e.message,input)}
    if(!agree.checked)return status('请先同意本轮整理，或直接手动填写。',agree)
    const words=input.value
    agree.checked=false
    const draft=structuredClone(d)
    draft.orderPolicy??='flexible'
    await ctx.run(async()=>{
      let out
      try{out=await ctx.turn({draft,text,useLLM:true})}
      catch(error){
        if(!['MODEL_LIMIT','LIVE_LIMIT','TURN'].includes(error.code))throw error
        s.quota='本次整理次数已用完。'
        submit.disabled=agree.disabled=true
        return status('本次整理次数已用完，原话仍保留。请手动填写或调整已有条件。')
      }
      if(!usable(out?.draft)||out.proposedDraft&&!usable(out.proposedDraft)||out.issues!=null&&!Array.isArray(out.issues)){
        return status('未读到完整结果，原话和之前的条件都已保留。请手动核对。')
      }
      if(input.value!==words)return ctx.notice('文字已改变，未用上一轮结果覆盖。')
      ;(s.history??=[]).push(words)
      s.words=''
      s.proposed=out.proposedDraft
      s.issues=out.issues||[]
      s.now=out.departureMode==='now'
      s.edited=false
      s.reason=out.reason
      s.changes=Array.isArray(out.changes)?out.changes:[]
      s.suggestions=Array.isArray(out.suggestions)?out.suggestions:[]
      apply(ctx,out.draft)
      review()
    },'正在整理行程，请稍候…')
  }
}
function options(ctx,root,issue,i,choose){
  if(!issue)return
  if(issue.suggestions?.length){
    const list=el(root,'div','','smart-places')
    for(const [index,suggestion] of issue.suggestions.entries()){
      const button=btn(list,suggestion.place,'suggest-'+i+'-'+index,()=>choose(suggestion.place),'sub')
      if(suggestion.hint)el(button,'small',suggestion.hint)
    }
    el(list,'small','选定后再用高德匹配实际地点。')
  }
  if(issue.reuse&&i>=0)btn(root,'改回已确认的「'+issue.reuse.place+'」','reuse-'+i,
    ()=>choose(issue.reuse.place,issue.reuse.visit),'link')
  if(issue.quota?.canRestart&&ctx.restart){
    const inEditor=root.closest('.popup')
    const b=btn(root,'保留条件另开规划',inEditor?'restart-editor':'restart-plan',ctx.restart,'sub')
    if(inEditor)root.addEventListener('input',()=>{
      b.disabled=true;b.textContent='请先应用修改，再核对地点'
    },{once:true})
  }
}
function setPlace(a,value){
  const stale=a.action&&a.action===spatialIssues({activities:[a]})[0]?.originalPlace
  renamePlace(a,value)
  if(stale)delete a.action
  a.type='named_place'
  delete a.searchScope
}
export function editStop(ctx,index,issue){
  const d=ctx.draft,adding=index===d.activities.length
  if(adding&&index>=4)return ctx.notice('最多安排 4 项，起终点另计。')
  let n=1
  while(d.activities.some(a=>a.id==='a'+n))n++
  const before=d.activities[index]||{id:'a'+n,place:'',stay:10,staySource:'suggested',visit:'outside',type:'named_place',from:'',to:'',required:true}
  const suffix='-'+index
  ctx.modal(adding?'添加活动':'修改第 '+(index+1)+' 站',(body,close)=>{
    const fail=alert(body,issue?.message)
    const a=structuredClone(before)
    const type=pick(body,'怎么找','type'+suffix,types,a.type||'named_place')
    const place=field(body,'公开地点或类别','place'+suffix,a.place,'text','如银锭桥、咖啡店')
    options(ctx,body,issue,index,(value,mode)=>{
      place.value=value;type.value='named_place'
      if(mode)visit.value=mode
      visibility()
      place.dispatchEvent(new Event('input'))
      focus(place)
    })
    const scope=pick(body,'查找范围','scope'+suffix,scopes,a.searchScope||(d.endMode==='fixed'?'along_route':'near_start'))
    const pair=el(body,'div','','smart-pair')
    const visit=pick(pair,'到访方式','visit'+suffix,visits,a.visit)
    const stay=field(pair,'停留分钟','stay'+suffix,a.stay,'number')
    const required=check(body,'必须安排，不能略过','required'+suffix,a.required)
    const windowBox=details(body,'到访时段 · 可选',!!(a.from||a.to))
    const from=time(windowBox,'最早开始','from'+suffix,a.from),to=time(windowBox,'最晚离开','to'+suffix,a.to)
    let previous=a.stay||10
    const visibility=()=>{scope.parentElement.hidden=type.value!=='category';stay.disabled=visit.value==='pass'}
    type.onchange=()=>{
      if(type.value==='category'&&adding&&visit.value==='outside')visit.value='inside'
      visibility()
    }
    visit.onchange=()=>{
      if(visit.value==='pass'){previous=+stay.value||previous;stay.value='0'}
      else if(stay.disabled)stay.value=previous
      visibility()
    }
    visibility()
    if(!adding){
      const remove=btn(body,'移除这一站','remove'+suffix,()=>{
        if(remove.dataset.confirm!=='yes'){
          remove.dataset.confirm='yes';remove.textContent='确认移除「'+a.place+'」？'
          return
        }
        d.activities.splice(index,1)
        replace(ctx,['activities',a.id],close)
      },'smart-remove')
    }
    const actions=el(body,'div','','smart-actions')
    btn(actions,'取消','cancel-stop',close,'sub')
    btn(actions,'应用修改','apply-stop',()=>{
      if(!place.value.trim()||place.value.trim().length>80)return fail('请填写 1 到 80 字的公共地点或类别。',place)
      if(visit.value!=='pass'&&(!Number.isInteger(+stay.value)||+stay.value<1||+stay.value>1440))
        return fail('停留时间应为 1 到 1440 的整数分钟。只路过可选「途经」。',stay)
      if(from.read()&&to.read()&&minutes(from.read())>minutes(to.read()))return fail('最晚离开早于最早开始。跨天请勾选次日。',to.input)
      if((a.type||'named_place')!==type.value){delete a.action;delete a.activityType}
      a.type=type.value
      if(a.place!==place.value.trim()){
        if(a.type==='named_place')setPlace(a,place.value.trim())
        else renamePlace(a,place.value.trim())
      }
      if(a.type==='category')a.searchScope=scope.value
      else delete a.searchScope
      if(+stay.value!==a.stay||a.visit!==visit.value||adding)a.staySource='user'
      Object.assign(a,{from:from.read(),to:to.read(),required:required.checked,stay:visit.value==='pass'?0:+stay.value,visit:visit.value})
      d.activities[index]=a
      d.orderPolicy??='fixed'
      replace(ctx,['activities',a.id],close)
    },'primary')
    const key=issue?.field==='searchScope'?'scope':issue?.field==='stay'&&stay.disabled?'visit':issue?.field
    focusReported(body,issue&&perStop.includes(issue.field)?key+suffix:null)
  })
}
function minutes(t){
  return (t.startsWith('+1 ')?1440:0)+60*Number(t.slice(-5,-3))+Number(t.slice(-2))
}
function finishTime(depart,duration){
  if(!depart||!duration||duration>1440||!Number.isInteger(duration))return ''
  const t=minutes(depart)+duration
  const z=n=>String(n).padStart(2,'0')
  return (t>=1440?'+1 ':'')+z(Math.floor(t/60)%24)+':'+z(t%60)
}
export function editTime(ctx,issue){
  const d=ctx.draft
  ctx.modal('出发与结束',(body,close)=>{
    const fail=alert(body,issue?.message)
    const row=el(body,'div','','smart-pair')
    const date=field(row,'北京日期','date',d.date,'date'),depart=field(row,'出发时间','depart',d.depart,'time')
    if(issue?.quota)options(ctx,body,issue,-1)
    const duration=field(body,'总可用分钟','durationMinutes',d.durationMinutes,'number','不限制')
    const latest=time(body,'最晚结束 · 可不填','latest',d.latestSource==='derived'?'':d.latest)
    const hint=el(body,'small')
    const update=()=>{
      const t=finishTime(depart.value,+duration.value)
      hint.textContent=t?'按时长推算 '+timeText(t)+' 前结束，另填的截止时间会保留。':'如未指定时长，可单独设置最晚结束时间。'
    }
    duration.oninput=depart.oninput=update
    update()
    const mode=pick(body,'结束方式','endMode',endings,d.endMode)
    const end=field(body,'指定终点','end',d.endMode==='fixed'?d.end:'','text','如鼓楼大街地铁站')
    mode.onchange=()=>{end.parentElement.hidden=mode.value!=='fixed'}
    mode.onchange()
    const walk=d.transport!=='walk'?check(body,'此版本仅支持步行，同意改为步行','transport'):null
    const more=details(body,'其他时间与偏好',!!(d.earliest||d.target||d.maxWalk!=null||d.maxSpend!=null||Object.keys(conditions).some(k=>d[k])))
    const early=time(more,'最早结束','earliest',d.earliest),target=time(more,'希望结束','target',d.target)
    const pair=el(more,'div','','smart-pair')
    const maxWalk=field(pair,'最多步行（米）','maxWalk',d.maxWalk,'number','不限')
    const maxSpend=field(pair,'预算（元）','maxSpend',d.maxSpend,'number','不限')
    const flags=Object.entries(conditions).map(([k,v])=>[k,check(more,v,k,d[k])])
    el(more,'small','费用与开放情况可能未知，请出发前自行核实。')
    const actions=el(body,'div','','smart-actions')
    btn(actions,'取消','cancel-time',close,'sub')
    btn(actions,'应用条件','apply-time',()=>{
      if(!date.value)return fail('请补充出发日期。',date)
      if(!depart.value)return fail('请补充出发时间。',depart)
      const durationMinutes=duration.value===''?null:Number(duration.value)
      if(duration.validity.badInput||durationMinutes!==null&&(!Number.isInteger(durationMinutes)||durationMinutes<1||durationMinutes>1440))return fail('时长应为 1 到 1440 的整数分钟，也可以留空。',duration)
      if(mode.value==='fixed'&&!end.value.trim())return fail('请填写终点或更换结束方式。',end)
      if(walk&&!walk.checked)return fail('请先确认是否改为步行。',walk)
      for(const f of [maxWalk,maxSpend])if(f.validity.badInput||+f.value<0||+f.value>1000000)return fail('上限应在 0 至 1000000 之间，也可留空。',f)
      const derived=finishTime(depart.value,durationMinutes)
      Object.assign(d,{date:date.value,depart:depart.value,durationMinutes,latest:latest.read()||derived,
        earliest:early.read(),target:target.read(),endMode:mode.value,end:mode.value==='fixed'?end.value.trim():mode.value==='nearby'?'地铁站':'',
        maxWalk:maxWalk.value===''?null:+maxWalk.value,maxSpend:maxSpend.value===''?null:+maxSpend.value,transport:'walk'})
      if(d.latest)d.latestSource=latest.read()?'user':'derived'
      else delete d.latestSource
      d.orderPolicy??='fixed'
      for(const [k,f] of flags)d[k]=f.checked
      replace(ctx,times,close)
    },'primary')
    focusReported(body,issue?.field==='end'&&d.endMode!=='fixed'?'endMode':issue?.field)
  })
}

function explain(ctx,issue,position){
  const {draft:d,main}=ctx
  const i=d.activities.findIndex(a=>a.id===issue.activityId)
  const stop=i>=0&&perStop.includes(issue.field)
  const title=stop?'第 '+(i+1)+' 站 · '+label(d.activities[i]):
    issue.field==='start'?'起点':times.includes(issue.field)?'出发与结束':issue.field==='intent'?'原话':'需要核对'
  const card=el(main,'div','','smart-alert')
  el(card,'strong',title)
  el(card,'div',issue.message||'请检查当前条件。')
  for(const fix of issue.fixes||[])if(fix!==issue.message)el(card,'small',fix)
  if(issue.kind==='network')return
  if(stop||issue.quota)options(ctx,card,issue,i,(value,visit)=>{
    if(!stop)return
    const a=d.activities[i]
    setPlace(a,value)
    if(visit)a.visit=visit
    replace(ctx,['activities',a.id])
  })
  if(issue.code==='CLARIFY'&&issue.field==='depart'&&d.depart)
    btn(card,'按 '+d.depart+' 出发','accept-depart',()=>replace(ctx,['depart']),'sub')
  if(issue.kind==='quota'&&!stop&&!times.includes(issue.field)&&issue.field!=='start')return
  const edit=stop?()=>editStop(ctx,i,issue):issue.field==='start'?()=>ctx.origin(issue):
    times.includes(issue.field)?()=>editTime(ctx,issue):issue.field==='intent'?()=>ctx.go('smart'):
    !d.activities.length?()=>editStop(ctx,0):()=>focus(main.querySelector('[data-testid=edit-0]'))
  btn(card,stop?'修改这一站':issue.field==='start'?'修改起点':times.includes(issue.field)?'修改时间或条件':issue.field==='intent'?'补充原话':d.activities.length?'核对活动':'添加活动','fix-'+position,edit)
}
function proposed(ctx){
  const {main,footer,state:s}=ctx,p=s.proposed
  el(main,'h2','本轮修改还有冲突')
  el(main,'p','原方案已保留。可带入新条件修正，也可以沿用之前的安排。')
  const summary=el(main,'div','','smart-alert')
  el(summary,'strong',schedule(p))
  el(summary,'div',combine([p.start,limits(p)]))
  for(const a of p.activities)el(summary,'div',label(a)+' · '+spec(a))
  for(const issue of s.issues)el(main,'p',issue.message)
  const choose=use=>{
    if(use)apply(ctx,p)
    else s.issues=[]
    s.proposed=null
    ctx.go('review')
  }
  btn(footer,'沿用原方案','keep-original',()=>choose(false),'sub')
  btn(footer,'带入并修正','edit-proposal',()=>choose(true),'primary')
}
export function smartReview(ctx){
  const {draft:d,main,footer,state:s}=ctx
  if(s.proposed)return proposed(ctx)
  const overflow=d.activities.length>4
  const heading=el(main,'div','','bt')
  el(heading,'h2','核对这段行程')
  btn(heading,'用一句话修改','reword',()=>ctx.go('smart'))
  if(s.history?.length||s.words?.trim()){
    const originals=details(main,'原话与修改记录',!!s.words?.trim())
    for(const line of s.history||[])el(originals,'p',line)
    if(s.words?.trim())el(originals,'p','未整理 · '+s.words)
    if(!s.edited&&s.history?.length>1&&s.changes?.length)el(originals,'small',s.changes.join(' · '))
    if(!s.edited&&s.suggestions?.length)el(originals,'small',s.suggestions.join(' · '))
  }
  if(s.now)el(main,'small','现在出发已预留 5 分钟核验，可点击时间调整。')
  if(s.reason)el(main,'small','本轮整理不完整，请核对已保留的原话与条件。')
  if(overflow)el(main,'div','已保留全部 '+d.activities.length+' 项，请移除至少 '+(d.activities.length-4)+' 项再继续。起点和终点另计。','smart-alert')
  const pending=spatialIssues(d)
  const issues=[ctx.issue,...pending,...(s.issues||[]).filter(x=>x.code!=='CLARIFY'||x.field!=='place'||!x.suggestions)].filter((issue,i,arr)=>issue&&issue.kind!=='count'&&arr.findIndex(x=>x&&x.message===issue.message&&x.activityId===issue.activityId)===i)
  issues.forEach((issue,i)=>explain(ctx,issue,i))
  const info=el(main,'div','','smart-list')
  const start=row(info,d.start||'请选择起点','出发地点','edit-origin',()=>ctx.origin(issues.find(x=>x.field==='start')),'起')
  const timing=row(info,schedule(d),limits(d),'edit-time',()=>editTime(ctx,issues.find(x=>times.includes(x.field))),'时')
  if(issues.some(i=>i.field==='start'))start.classList.add('smart-mark')
  if(issues.some(i=>times.includes(i.field)))timing.classList.add('smart-mark')
  const bar=el(main,'div','','bt')
  el(bar,'h3','计划活动 · '+d.activities.length+' / 4')
  btn(bar,d.orderPolicy==='flexible'?'顺序可调整 ⇄':'按所列顺序 ⇄','orderPolicy',()=>{
    d.orderPolicy=d.orderPolicy==='flexible'?'fixed':'flexible'
    replace(ctx,['orderPolicy'])
  })
  if(d.activities.length){
    const group=el(main,'div','','smart-list')
    d.activities.forEach((a,i)=>{
      const box=el(group,'div','','smart-stop')
      const edit=row(box,label(a),spec(a),'edit-'+i,()=>editStop(ctx,i,issues.find(x=>x.activityId===a.id)),String(i+1))
      if(issues.some(k=>k.activityId===a.id))edit.classList.add('smart-mark')
      const move=shift=>{
        d.activities.splice(i,1)
        d.activities.splice(i+shift,0,a)
        d.orderPolicy='fixed'
        replace(ctx,['orderPolicy'])
      }
      if(i>0)btn(box,'↑','up-'+i,()=>move(-1),'smart-shift').setAttribute('aria-label','上移第 '+(i+1)+' 站')
      if(i<d.activities.length-1)btn(box,'↓','down-'+i,()=>move(1),'smart-shift').setAttribute('aria-label','下移第 '+(i+1)+' 站')
    })
  }
  if(d.activities.length<4)btn(main,'＋ 添加活动','add',()=>editStop(ctx,d.activities.length),'smart-add')
  else el(main,'small','点站点可以替换、调整停留或移除。')
  const go=()=>ctx.run(ctx.resolve,'正在匹配起点和活动地点…')
  const submit=()=>{
    if(!d.activities.length)return editStop(ctx,0)
    if(!d.start?.trim())return ctx.origin()
    if(!d.date||!d.depart||d.endMode==='fixed'&&!d.end?.trim()||d.transport!=='walk')return editTime(ctx)
    if(pending.length)return editStop(ctx,d.activities.findIndex(a=>a.id===pending[0].activityId),pending[0])
    const morning=issues.find(x=>x.code==='CLARIFY'&&x.field==='depart')
    if(morning)return editTime(ctx,morning)
    if(s.words?.trim()&&s.words!==s.acceptedManualWords){
      return ctx.modal('按当前表单继续？',(body,close)=>{
        el(body,'p','你有一段尚未整理的文字，本次仅按已核对的条件规划。')
        el(body,'p',s.words,'smart-quote')
        const bar=el(body,'div','','smart-actions')
        btn(bar,'返回修改','return-words',()=>{close();ctx.go('smart')},'sub')
        btn(bar,'仅按表单继续','use-form',()=>{s.acceptedManualWords=s.words;close();go()},'primary')
      })
    }
    return go()
  }
  btn(footer,overflow?'请先选出最多 4 项':pending.length?'确认第 '+(1+d.activities.findIndex(a=>a.id===pending[0].activityId))+' 站的地点':'核对并匹配地点  →','resolve',submit,'primary').disabled=overflow
}
