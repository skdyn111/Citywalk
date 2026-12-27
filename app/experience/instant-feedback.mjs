const routeFields = ['stars','paceFeel','tooMuchBacktrack','stay']
const feelings = [[1,'喜欢'],[0,'一般'],[-1,'不喜欢']]
const same=(key,a,b)=>key==='stay'?JSON.stringify(a)===JSON.stringify(b):a===b

// In this view only, use the public title or the planner's activity label
// and the planned duration. Never retain provider names, IDs or geometry.
export function stayHints(stops=[]) {
  return stops.map(({guide,stay,space})=>({
    title:guide?.verified&&!guide.simulated&&guide.publicTitle&&typeof guide.publicTitle==='string'
      ?guide.publicTitle:typeof space?.purpose==='string'?space.purpose:'',
    planned:Number.isFinite(stay)&&stay>0?Math.round(stay):null,
  }))
}

function validState(info,themes) {
  const {version,ratings,withdrawn,route}=info??{}
  if(!Number.isSafeInteger(version)||version<0||typeof withdrawn!=='boolean'||
     !ratings||typeof ratings!=='object'||Array.isArray(ratings))return false
  const entries=Object.entries(ratings)
  if((version===0 && withdrawn) || (version>0 && !withdrawn)!==(entries.length>0) ||
     !entries.every(([key,v])=>(Object.hasOwn(themes,key)||key==='quiet') && [-1,0,1].includes(v)))return false
  const {stayStations=[]}=info
  if(!Array.isArray(stayStations)||stayStations.length>9||!stayStations.every((n,i)=>n===i+1))return false
  if(route?.revision===0)return routeFields.every(key=>route[key]==null)
  const stay=route?.stay
  if(stay!=null&&(!['right','short','long'].includes(stay.fit)||!Array.isArray(stay.stations)||
    (stay.fit!=='short'&&stay.stations.length>0)||!stayStations.length||
    !stay.stations.every((v,i)=>stayStations.includes(v?.station)&&(!i||v.station>stay.stations[i-1].station)&&
      (v.minutes===undefined||Number.isInteger(v.minutes)&&v.minutes>0&&v.minutes<=1440))))return false
  return Number.isSafeInteger(route?.revision) && route.revision>0 &&
    [null,1,2,3,4,5].includes(route.stars) && [null,'slow','right','fast'].includes(route.paceFeel) &&
    [null,true,false].includes(route.tooMuchBacktrack) && route.withdrawn===routeFields.every(key=>route[key]==null)
}

function add(parent,tag,text='',cls='',id) {
  const node=document.createElement(tag)
  node.className=cls
  node.textContent=text
  if(id)node.dataset.testid=id
  parent.append(node)
  return node
}

function button(parent,label,id,click,cls='') {
  const el=add(parent,'button',label,cls,id)
  el.type='button'
  el.onclick=click
  return el
}

// One queue per trip. Keep confirmed values separate from the latest choice
// for each field, including changes made while its previous request is in flight.
export async function instantFeedback({root,tripId,request,themes,memory,personalized,paceLabel='步行节奏',hints=[]}) {
  const panel=add(root,'section','','instant-feedback','feedback-form')
  const rows=new Map(), pending=new Map(), removed=new Set()
  let state, task, problem, uncertain
  const values=key=>routeFields.includes(key)?state.route:state.ratings
  const saved=key=>values(key)[key]??null
  const latest=key=>pending.has(key)?pending.get(key):saved(key)
  let paintStay,editing

  function stayDetails() {
    const box=add(rows.get('stay').row,'div','','stay-details','stay-details')
    add(box,'b','哪几站的时间不够？')
    add(box,'p','可多选或跳过。每站可填你希望停留的总分钟数。','hint')
    const controls=state.stayStations.map(station=>{
      const hint=hints[station-1]
      const item=add(box,'div','','stay-row')
      const label=add(item,'label','','check')
      const tick=add(label,'input','','','stay-station-'+station)
      tick.type='checkbox'
      const name='第 '+station+' 站'+(hint?.title?' · '+hint.title:'')
      add(label,'span',name)
      if(hint?.planned)add(label,'small','原留 '+hint.planned+' 分钟')
      const line=add(item,'label','','stay-time')
      add(line,'span','建议停留')
      const input=add(line,'input','','','stay-minutes-'+station)
      input.type='text'
      input.inputMode='numeric'
      input.enterKeyHint='done'
      input.placeholder='选填'
      input.autocomplete='off'
      input.setAttribute('aria-label',name+' 预计足够的总分钟数（选填）')
      add(line,'span','分钟')
      const warning=add(item,'p','','hint danger')
      warning.setAttribute('role','alert')
      warning.hidden=true
      function update(selected,minutes) {
        const current=latest('stay')
        if(current?.fit!=='short')return
        const stations=current.stations.filter(s=>s.station!==station)
        if(selected)stations.push(minutes?{station,minutes}:{station})
        choose('stay',{fit:'short',stations:stations.sort((a,b)=>a.station-b.station)})
      }
      tick.onchange=()=>update(tick.checked)
      input.oninput=()=>{
        const raw=input.value.trim()
        const invalid=raw!==''&&(!/^\d{1,4}$/.test(raw)||Number(raw)<1||Number(raw)>1440)
        warning.hidden=!invalid
        warning.textContent=invalid?'请填 1 到 1440 的整数分钟，或留空。无效时长不会保存。':''
        input.setAttribute('aria-invalid',String(invalid))
        editing=()=>{
          editing=null
          if(!invalid)update(true,raw?Number(raw):undefined)
        }
      }
      input.onblur=()=>editing?.()
      input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();input.blur()}}
      return {tick,line,input,warning,station}
    })
    paintStay=(value,disabled)=>{
      box.hidden=value?.fit!=='short'
      for(const {tick,line,input,warning,station} of controls){
        const picked=value?.stations.find(v=>v.station===station)
        tick.disabled=disabled
        tick.checked=!!picked
        line.hidden=!picked
        input.disabled=disabled||!picked
        if(!picked||disabled){
          warning.hidden=true
          input.removeAttribute('aria-invalid')
        }
        if(!picked||disabled||document.activeElement!==input&&warning.hidden)input.value=picked?.minutes??''
      }
    }
  }

  function field(key,title,choices,id,alias=key) {
    const row=add(panel,'div','','feedback-row',id)
    row.setAttribute('role','group')
    row.setAttribute('aria-label',title)
    const header=add(row,'div','','line')
    add(header,'h3',title)
    const status=add(header,'span','','feedback-status',alias+'-status')
    status.setAttribute('role','status')
    const undo=button(header,'撤回','withdraw-'+alias,()=>choose(key,null),'text danger')
    undo.setAttribute('aria-label','撤回'+title)
    const controls=add(row,'div','','feedback-options')
    const options=choices.map(([value,label])=>{
      const el=button(controls,label,id+'-'+value,()=>{
        if(key==='stay'){
          if(latest(key)?.fit!==value)choose(key,{fit:value,stations:[]})
        }else choose(key,value)
      })
      el.setAttribute('aria-label',key==='stars'?value+' 星':title+' · '+label)
      return {el,value}
    })
    rows.set(key,{row,status,undo,options})
  }

  function build() {
    field('stars','整体评分',[1,2,3,4,5].map(n=>[n,'☆']),'stars')
    field('paceFeel',paceLabel,[['slow','偏慢'],['right','合适'],['fast','偏快']],'pace','pace')
    if(state.stayStations?.length){
      field('stay','预留的停留时间合适吗？',[['short','不够'],['right','合适'],['long','太长']],'stay')
      stayDetails()
    }
    field('tooMuchBacktrack','回头路多吗？',[[false,'不多'],[true,'有点多']],'backtrack','backtrack')
    add(panel,'h2','主题感受','divider')
    add(panel,'p',personalized?'已允许参考历史评价，主题感受会用于后续推荐。':'主题感受只记在本次行程中，不影响主动选择的 DIY 偏好。','hint')
    for(const [key,label] of Object.entries(themes))field(key,label,feelings,'rating-'+key)
    if(!Object.hasOwn(themes,'quiet') && Object.hasOwn(state.ratings,'quiet'))field('quiet','安静',feelings,'rating-quiet')
    add(panel,'p','跳过或撤回评价都不影响已完成记录。'+
      (memory?'本设备已启用记忆，可在有效期内恢复记录和评价。':'本设备未启用记忆，评价不会自动开启记忆。'),'hint')
  }

  const alert=add(panel,'div','','note','feedback-error')
  const reason=add(alert,'p')
  reason.setAttribute('role','alert')
  const retry=button(alert,'重试','feedback-retry',()=>start(),'secondary')
  const cancel=button(alert,'放弃这项修改','feedback-discard',()=>{
    pending.delete(problem.key)
    start()
  },'text')

  function paint() {
    panel.setAttribute('aria-busy',String(!!task))
    alert.hidden=!problem
    if(problem) {
      const owner=rows.get(problem.key)?.row??panel
      owner.append(alert)
      reason.textContent=problem.message
      retry.textContent=uncertain?'重新核对':state?'重试':'重新读取'
      cancel.hidden=!state || !!uncertain
    }
    for(const [key,{row,status,undo,options}] of rows) {
      const dirty=pending.has(key), actual=saved(key)
      const value=dirty?pending.get(key):actual
      const failed=problem?.key===key
      const label=dirty ? failed ? uncertain?'待核对':'未保存' : problem?'等待重试':uncertain?'核对中…':'保存中…'
        : actual!==null ? '已保存' : removed.has(key)?'已撤回':key==='stay'?'选填':'未评价'
      status.textContent=label+(key==='stars' && value!==null?' · '+value+' 星':'')
      row.dataset.state=dirty?failed?'failed':'pending':actual===null?'empty':'saved'
      undo.hidden=actual===null || value===null
      undo.disabled=!!problem
      for(const {el,value:v} of options) {
        el.disabled=!!problem
        el.setAttribute('aria-pressed',String((key==='stay'?value?.fit:value)===v))
        if(key==='stars')el.textContent=v<=value?'★':'☆'
      }
      if(key==='stay')paintStay(value,!!problem)
    }
  }

  async function read() {
    const next=await request('feedback-state',{tripId})
    if(!validState(next,themes))throw Error()
    state=next
    if(!rows.size)build()
  }

  // A dropped response could have been committed. Read before any retry,
  // and require an explicit choice if the latest server value differs.
  async function reconcile() {
    const {key,value}=uncertain
    try {await read()}
    catch {
      problem={key,message:'暂时无法确认结果。请先核对，暂未重新提交。'}
      return
    }
    uncertain=null
    if(!same(key,saved(key),value)) {
      problem={key,message:'最新记录与这次选择不同。重试会提交你的选择，放弃则保留最新记录。'}
    }
  }

  async function submit(key,value) {
    const route=routeFields.includes(key)
    const target=values(key)
    const version=route?'revision':'version'
    const fields=route?routeFields:Object.keys(state.ratings)
    const last=value===null && !fields.some(k=>k!==key && saved(k)!==null)
    const patch=last?{withdraw:true}:route?{[key]:value}:{ratings:{[key]:value}}
    const expected=route?state.route:state
    try {
      const out=await request(route?'route-feedback':'feedback',{tripId,[version]:expected[version],...patch})
      if(out?.[version]!==expected[version]+1)throw Error()
      expected[version]=out[version]
      if(value===null)delete target[key]
      else target[key]=value
    } catch(error) {
      if(error.api && !error.uncertain && error.code!=='VERSION') {
        problem={key,message:'这项修改未保存。'+error.message}
        return
      }
      uncertain={key,value}
      paint()
      await reconcile()
    }
  }

  async function drain() {
    if(!state) {
      try {await read()}
      catch {problem={message:'暂时无法读取评价，请稍后重试。'};return}
    }
    if(uncertain)await reconcile()
    while(pending.size && !problem) {
      const [key,value]=pending.entries().next().value
      if(!same(key,saved(key),value))await submit(key,value)
      if(!problem && pending.get(key)===value) {
        pending.delete(key)
        if(value===null)removed.add(key)
        else removed.delete(key)
      }
      paint()
    }
  }

  function start() {
    if(task)return task
    problem=null
    task=Promise.resolve().then(drain).finally(()=>{task=null;paint()})
    paint()
    return task
  }
  function choose(key,value) {
    if(problem)return
    pending.set(key,value)
    if(task)paint()
    else start()
  }
  await start()
  return {
    busy:()=>!!task||!!editing,
    async canLeave(ask) {
      editing?.()
      while(task)await task
      return !pending.size || ask('还有评价未确认','离开会放弃尚未提交的修改。已提交的评价和行程记录会保留。','离开')
    },
  }
}
