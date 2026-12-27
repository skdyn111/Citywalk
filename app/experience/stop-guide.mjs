// Content comes with the confirmed route. Choosing a station never looks up
// location, fetches a source, or infers a neighbouring venue from a name.
function append(parent,tag,text='',className=''){
  const el=document.createElement(tag)
  if(className)el.className=className
  el.textContent=text
  parent.append(el)
  return el
}
const sources=new Set([
  'www.bjchy.gov.cn','www.bjxch.gov.cn','www.bjtzh.gov.cn','www.bjdx.gov.cn','www.bjfsh.gov.cn','www.bjft.gov.cn',
  'www.beijing.gov.cn','wwj.beijing.gov.cn','english.beijing.gov.cn','www.bjdch.gov.cn','www.bjsjs.gov.cn',
  'video.bjchy.gov.cn','hdqw.bjhd.gov.cn','www.798artdistrict.com.cn','ghzrzyw.beijing.gov.cn',
  'swj.beijing.gov.cn','whlyj.beijing.gov.cn','www.wikidata.org','yllhj.beijing.gov.cn',
  'fgw.beijing.gov.cn','www.bjmy.gov.cn','tyj.beijing.gov.cn'
])
export function guideSourceAllowed(url){
  if(typeof url!=='string'||!url.startsWith('https://'))return false
  let link
  try{link=new URL(url)}catch{return false}
  return !link.username&&!link.password&&!link.port&&sources.has(link.hostname)&&
    (link.hostname!=='www.wikidata.org'||/^\/wiki\/Q\d+$/.test(link.pathname))
}
function citation(root,source){
  if(!source?.title||!guideSourceAllowed(source.url))return false
  const link=append(root,'a','资料出处 · '+source.title+' ↗')
  link.href=source.url
  link.rel='noopener noreferrer'
  link.target='_blank'
  if(document.querySelector('meta[name=cw-map]')){
    // The isolated desktop browser blocks external tabs. Keep the URL readable.
    link.removeAttribute('target')
    const info=append(root,'small',source.url)
    info.style.overflowWrap='anywhere'
    info.hidden=true
    link.textContent='资料出处 · '+source.title+' · 查看网址'
    link.setAttribute('aria-expanded','false')
    link.addEventListener('click',event=>{
      event.preventDefault()
      info.hidden=!info.hidden
      link.setAttribute('aria-expanded',String(!info.hidden))
    })
  }
  link.setAttribute('aria-label','资料出处 · '+source.title+(link.target?'（在新窗口打开）':'（查看网址）'))
  return true
}
const normal=text=>text?.normalize('NFKC').replace(/[\s，。,.、；;！!？?]/g,'')??''
const tierOf=guide=>guide.evidenceTier??(guide.level==='basic'?'none':'basic')
const cited=source=>source?.title&&guideSourceAllowed(source.url)

// Work only with the public guide attached to this stop. A refreshed guide
// may no longer contain the source used during selection. In that case show
// its own introduction, without assigning the older interest to the new fact.
export function stopHighlight(stop,{arrived=false}={}){
  const guide=stop?.guide
  if(guide?.verified!==true||guide.simulated||stop.simulated||['pass','unknown'].includes(stop.visit)||
     stop.space?.meetingOnly||!cited(guide.source)||!guide.intro)return
  const tier=tierOf(guide)
  const supplement=arrived&&!stop.knowledgeMatch&&stop.arrivalMatch
  const match=stop.knowledgeMatch||supplement
  const sources=[guide.source,...guide.references??[]].filter(cited)
  const attached=match?.detail&&(match.detail===guide.intro||match.detail===guide.angles?.[match.key])
  const source=tier!=='none'&&attached&&match.label&&match.key&&sources.find(s=>
    s.url===match.source?.url&&s.title===match.source.title)
  const exact=guide.discovered===true&&(!source||match.sourceScope==='fact')
  return {
    tier,interest:source?match.key:null,
    label:tier==='none'?'仅有名录':source?(supplement?'到站补充 · ':'')+match.label+'看点':'本站看点',
    detail:source?match.detail:guide.intro,
    source:source||guide.source,scope:exact?'fact':'card',count:sources.length
  }
}
function highlight(parent,info){
  const box=append(parent,'span','','cw-knowledge')
  box.dataset.evidenceTier=info.tier
  if(info.interest)box.dataset.interest=info.interest
  append(box,'span',info.label,'cw-knowledge-label')
  append(box,'span',info.detail,'cw-knowledge-detail')
  const group=info.scope==='card'
  const caption=(group?'导览参考':'原文出处')+' · '+info.source.title+
    (group&&info.count>1?' 等 '+info.count+' 篇':'')
  append(box,'span',caption,'cw-knowledge-source').dataset.scope=info.scope
}
function remainingReason(why,...shown){
  const already=new Set(shown.map(normal))
  return why&&why.split(' · ').filter(line=>!already.has(normal(line))).join(' · ')
}

// The route itself is a selection button. Keep the preview non-interactive
// and put the disclosure and outbound links next to it, never inside it.
export function routeReading(card,route,alternative){
  if(route.simulated)return
  const facts=route.stops.map(stop=>stopHighlight(stop))
  const best=check=>{
    const diff=route.stops.indexOf(alternative)
    return check(facts[diff])?diff:facts.findIndex(check)
  }
  let i=best(info=>info?.interest)
  if(i<0)i=best(info=>info&&info.tier!=='none')
  if(i<0)i=facts.findIndex(Boolean)
  if(i<0)return
  const preview=append(card,'span','','stop-reason cw-preview')
  append(preview,'b','第 '+(i+1)+' 站 · '+route.stops[i].name)
  highlight(preview,facts[i])
  const reading=append(card.parentElement,'details','','cw-route-reading')
  append(reading,'summary','逐站推荐理由与出处 · '+route.stops.length+' 站')
  const reasons=append(reading,'div','','stop-reasons')
  return {reasons,render(row,index,description){
    const info=facts[index]
    if(!info){
      if(description)append(row,'span',description)
      const stop=route.stops[index]
      append(row,'small',stop.space?.meetingOnly?'仅作集合点。':stop.visit==='pass'?'本站仅安排途经。':'暂缺本站可核实的独立介绍。')
      return
    }
    highlight(row,info)
    const basis=remainingReason(description,info.detail)
    if(basis)append(row,'span',basis,'cw-selection')
    const sources=append(row,'div','','cw-route-credits')
    credits(sources,route.stops[index].guide)
  }}
}
export function guideLines(guide,why){
  const lines=[['值得观察',guide.observe],['体验建议',guide.tip],[guide.discovered?'补充资料':'推荐理由',guide.reason],
    ['独特之处',guide.baseReason],['历史沿革',guide.history],['留存线索',guide.remains],['空间特点',guide.space]]
  if(guide.discovered)for(const text of guide.more??[])lines.push(['延伸阅读',text])
  const seen=new Set([normal(guide.intro)])
  const reason=normal(why||'')
  return lines.filter(([,text])=>{
    const k=normal(text)
    if(!k||seen.has(k)||reason.includes(k))return false
    seen.add(k)
    return true
  })
}
function credits(body,guide){
  const seen=new Set(),rights=new Map()
  for(const source of [guide.source,...guide.references??[]]){
    if(!source?.url||seen.has(source.url)||!citation(body,source))continue
    seen.add(source.url)
    if(source.rights){
      const labels=rights.get(source.rights)??[]
      labels.push(seen.size)
      rights.set(source.rights,labels)
    }
    if(source.checkedAt)append(body,'small','资料核查于 '+source.checkedAt.slice(0,10))
  }
  for(const [credit,indices] of rights){
    append(body,'small',(rights.size>1?'出处 '+indices.join('、')+' · ':'')+credit)
  }
}
export function renderStopGuide(root,route,station,{arrived=false}={}){
  const stop=route.stops?.find(s=>s.id===station.id)
  const supplied=station.kind==='end'?route.endGuide:stop?.guide
  const simulated=route.simulated||supplied?.simulated
  const guide=simulated&&!supplied?.simulated?null:supplied
  const space=station.space??stop?.space
  const why=!simulated&&station.kind!=='end'&&stop?.recommendation
  if(!simulated&&!guide?.verified&&why){
    const item=append(root,'section','','cw-stop-guide')
    item.dataset.testid='culture'
    const body=append(item,'div','','cw-guide-body')
    append(body,'strong','为什么选这里 · '+stop.name)
    append(body,'p',why)
    const street=!space?.meetingOnly&&guide?.context
    const prior=route.stops[route.stops.indexOf(stop)-1]
    const lastStreet=prior?.guide?.verified&&!prior.guide.simulated&&prior.guide.kind==='line'&&prior.visit!=='pass'?prior:null
    if(street||lastStreet){
      const note=street||lastStreet.guide
      append(body,'strong',street?'所在街道 · '+street.name:'上一站的街巷 · '+lastStreet.name)
      append(body,'p',note.intro)
      if(note.history&&arrived)append(body,'p',note.history)
      append(body,'small','这里介绍街巷，本站没有独立史料。')
      citation(body,note.source)
    }else append(body,'small',space?.meetingOnly?'推荐的是周边区域，集合点不代表区域边界。':'以上是本次选点依据，暂缺可核实的地点介绍。')
    return item
  }
  if(!simulated&&!guide?.verified){
    const status=append(root,'p','','hint')
    status.dataset.testid='culture'
    status.textContent=station.kind==='end'?'终点 · 请按现场标识核对位置。':space?.meetingOnly?'到此集合后，可在附近约 '+space.radiusM+' 米内逛街。范围根据零售样本推荐，实际边界未知。':
      (space?.purpose?space.purpose+' · ':'')+'暂无本站的独立介绍，历史和特色未核实。'
    return status
  }
  const card=append(root,'details','','cw-stop-guide')
  card.dataset.testid='culture'
  card.open=arrived
  const tier=guide?tierOf(guide):'basic'
  const basic=tier==='none'
  if(!simulated)card.dataset.evidenceTier=tier
  const summary=append(card,'summary')
  const title=append(summary,'span','','cw-guide-heading')
  const grade=tier==='deep'?'多源核验':basic?'地点名录':guide?.discovered?'基础介绍':'地点导览'
  append(title,'strong',(simulated?'模拟':grade)+' · '+(guide?.label||'地点观察'))
  append(title,'span',basic?'展开资料':'展开导览','cw-guide-more')
  append(title,'span',basic?'收起资料':'收起导览','cw-guide-less')
  const info=!simulated&&station.kind!=='end'&&stopHighlight(stop,{arrived})
  if(info)highlight(summary,info)
  if(!info||normal(guide.intro)!==normal(info.detail))
    append(summary,'span',guide?.intro||(simulated?'模拟地点，暂无实地资料。':stop?.content||'本站资料暂缺，可先对照路名和门牌确认方向。'),'cw-guide-intro')
  const basis=remainingReason(why,guide?.intro,info?.detail)
  if(basis)append(summary,'span','入选理由 · '+basis,'cw-guide-intro')
  const body=append(card,'div','','cw-guide-body')
  append(body,'strong',station.name)
  if(guide){
    for(const [label,text] of guideLines(guide,why)){
      if(info&&normal(text)===normal(info.detail))continue
      const line=append(body,'p')
      append(line,'b',label)
      append(line,'span',text)
    }
  }
  const boundary=station.visit==='pass'?'本站仅安排途经。':space?.kind==='line'?'沿公共街段探索，请按现场标识通行。':station.visit==='inside'?'计划入内，票务、开放与入场要求以现场为准。':
    station.visit==='outside'?'本站安排外观，请在公共区域观察。':'请按已确认的路线和现场指引通行。'
  append(body,'small',boundary)
  if(simulated)append(body,'small','模拟地点，仅演示观察方式，内容不能作为实地资料。')
  else if(guide?.verified!==false&&guide?.source?.title&&guideSourceAllowed(guide.source.url)){
    if(tier==='deep')append(body,'small','不同发布机构的资料均指向本站。下方列出各项资料出处。')
    else if(basic)append(body,'small','已找到本站名录资料，暂无进一步核实的具体看点。')
    else if(guide.discovered&&guide.sourceCount===1)append(body,'small','具体介绍依据一份官方资料，其他链接仅供核对。')
    credits(body,guide)
    if(guide.reviewedByModel&&guide.proofKeys?.length)append(body,'small','AI 从公开资料中选取了兴趣依据。开放与通行以现场为准。')
  }else append(body,'small','仅根据地点名称或类型提供观察建议，沿革和现场情况未核实。')
  return card
}
