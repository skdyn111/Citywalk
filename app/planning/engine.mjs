import {QUICK_WALK_LIMIT,walkBudgetIssue} from './walk-budget.mjs'
// One short-lived instance per bid. The host checks session, expiry,
// op, version and grants/receipts. This module never writes user data.
import {randomUUID} from 'node:crypto'
import {channel} from 'node:diagnostics_channel'
const diyCounts=channel('citywalk:quick-counts')
const pairStats=channel('citywalk:paired-local')
import {candidates,evaluate,chooseDiyOptions,nextLegDeparture,checkWalkLimit} from './planner.mjs'
import {serviceInstant} from './service-instant.mjs'
import {checkRequest, describe, enrich, publicPoint, specific, inspectPlaces, searchTerms, themeCandidates} from './reference.mjs'
import {productIntent} from './product-intent.mjs'
import {categoryFor,matchesCategory} from './categories.mjs'
import {pointDistanceMeters,cycling} from './protocol.mjs'
import {stationSearch,stationRows,stationScore} from './nearby.mjs'
import {quickProfile,TRANSIT_HINT_METERS} from './client.mjs'
import {check, validate, normalizeDraft, smartDraft} from './validate.mjs'
import {collect, combinations, needsCorridor, searchPlan, shortlist} from './corridor.mjs'
import {adjustable, adjustmentMessage, issueFor, legFailure, preferredConflict, rejectedLeg, replaceable} from './recovery.mjs'
import {coverage,preferenceReason,requiredKeys,diyFeatures} from './preference.mjs'
import {boundedDiySites,diyParameters,nextDiyQuery,newRequirements} from './diy-search.mjs'
import {exploration} from './spaces.mjs'
import {streetSection} from './spaces.mjs'
import {stopReason} from './stop-reason.mjs'
import {personalizeGuide,guideKeyword} from './knowledge.mjs'
import {knowledgeMatch} from './guide-evidence.mjs'
import {spatialIssues} from './spatial-intent.mjs'
import {namedRequests,pendingNames,nearbyRequests,lookupIssue,restartPossible} from './lookup-budget.mjs'

const fields = {
  turn: ['draft','text','useLLM','shareCategories'], resolve: ['draft','startRef'], plan: ['choices','activityChoices'],
  replace:['routeId','activityId','placeId'],select: ['routeId','confirmActivities'], 'route-revision': ['routeId','stops'],
}
const plain = value => !!value && Object.getPrototypeOf(value) === Object.prototype
const only = (value, keys) => plain(value) && Object.keys(value).every(k => keys.includes(k))
const stamp = s => (s >= 86400 ? '+1 ' : '') +
  [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60].map(n => String(n).padStart(2,'0')).join(':')
const publicFields = ({id,name,lng,lat}) => ({id,name,lng,lat})
const point = ([lng,lat]) => ({lng,lat})
const placeField = key=>key==='start'||key==='end'?{field:key}:key?{field:'place',activityId:key}:{}
const label = s => typeof s==='string'&&!/[<>\x00-\x1f]|https?:|1[3-9]\d{9}/i.test(s)?s.slice(0,120):''

export function createEngine({mode, fault = '', weights = {}, provider=null, now=Date.now,observeIntent,observePlace,discovery}) {
  check(['quick','itinerary'].includes(mode), 'MODE', '请选择有效模式。')
  const live=!!provider, source=live?'amap_live':'synthetic_demo'
  check(!live||!fault,'MODE','真实适配器不能注入模拟故障。',403)
  check(live,'REAL_PROVIDER_REQUIRED','需要已获授权的真实地图服务。',403)
  const quick = mode === 'quick'
  let upstream=provider, supplementScope=null
  const points = new Map(), memo = new Map()
  // Caches live only in this engine. A scoped supplement cannot extend
  // its deadline or transfer a previous route grant.
  const namedPages = new Map(), aroundPages = new Map(), refusals = new Map(), confirmed = new Map()
  const semantics=new Map()
  const diyPages=[]
  const reading={slots:5,wait:1750,seen:new Set()}
  const confirmedGuides=stops=>discovery?.confirmed(stops,points,
    preference?{criteria:preference.criteria.map(({key,weight})=>({key,weight}))}:null,
    quick&&!preference?draft.theme:null)
  const stats=channel('citywalk:discovery')
  async function readSites(rows){
    if(!discovery||!rows.length)return rows
    return discovery.prepare(rows,preference,reading)
  }
  // Actual selected shortlist vs the same input through the catalogue-only ranking.
  // Statistics may include independently published titles, never raw provider labels.
  function reportOrder(before,after,n){
    if(!stats.hasSubscribers)return
    const titles=a=>a.map(p=>p.guide?.verified?p.guide.names?.[0]??p.guide.publicTitle??null:null)
    stats.publish({event:'rank',count:n,before:titles(before),after:titles(after),
      changed:before.length!==after.length||before.some((p,i)=>p.id!==after[i]?.id)})
  }
  // Only for an explicit local audit subscriber. Never dispatch a second
  // provider request or push the counterfactual plans into the active bid.
  function comparePool(origin,original,updated,activity,rank){
    if(!pairStats.hasSubscribers||!live)return
    const strip=({guide,content,...poi})=>poi
    const calc=(start,rows)=>{
      let sites=[]
      try{
        if(activity){
          sites=rank(rows).map(p=>({...p,visit:activity.visit}))
          return {sites,orders:sites.slice(0,3).map(p=>[p.id])}
        }
        sites=themeCandidates(start,rows,draft.minutes,draft.theme,preference,{all:!!preference,transport:travelMode()})
        if(preference)sites=boundedDiySites(sites,preference)
        const local=candidates({...context(),points:[start,...sites],reconsider:!!preference})
        const options=preference?chooseDiyOptions(local,new Map()):local
        return {sites,orders:options.slice(0,3).map(x=>x.order.map(a=>a.place))}
      }catch(e){
        return {sites,orders:[],unavailable:['INSUFFICIENT','NO_SOLUTION'].includes(e.code)?e.code:'UNAVAILABLE'}
      }
    }
    const old=calc(origin,original),next=calc(origin,updated)
    const raw=calc(strip(origin),original.map(strip))
    const criteria={preference,theme:!activity&&!preference?draft.theme:null,category:activity?.place}
    const brief=v=>{
      const first=(v.orders[0]??[]).map(id=>v.sites.find(p=>p.id===id))
      return {sites:v.sites.length,options:v.orders.length,reason:v.unavailable,
        first:first.map(p=>p.guide?.verified?p.guide.publicTitle??null:null),
        positions:first.map(p=>original.findIndex(x=>x.id===p.id)+1),
        matches:first.map(p=>knowledgeMatch(p,criteria,diyFeatures(p))?.key??null)}
    }
    const diff=(a,b)=>{
      const l=a.orders[0]??[],r=b.orders[0]??[]
      return {any:JSON.stringify(a.orders)!==JSON.stringify(b.orders),
        first:JSON.stringify(l)!==JSON.stringify(r),
        members:l.length!==r.length||l.some(id=>!r.includes(id)),
        pool:a.sites.length!==b.sites.length||a.sites.some((p,i)=>p.id!==b.sites[i]?.id)}
    }
    pairStats.publish({kind:activity?'shortlist':'plan',size:original.length,raw:brief(raw),base:brief(old),next:brief(next),
      vsRaw:diff(raw,next),vsBase:diff(old,next)})
  }
  let diyRun
  let selectedRoute
  let choices={}, activityChoices={}, activityGroups=[], anchors=[], continuation=false, multi=false
  // Only the host may supply a licensed, normalized, request-local snapshot.
  // The shipped host has no such grant. No extra service is dispatched here.
  let preference=null
  const left = quick ? {llm:0,text:1,around:3,walk:QUICK_WALK_LIMIT} : {llm:5,text:5,around:4,walk:10}
  const maximum={...left}
  let resourceScopes, outsideRemaining
  let state = 'draft', busy = false, pending, retried = false, round = 0
  let groups, terms, input, draft, options, primary, search, cursor, modern
  const travelMode=()=>quick?(draft?.transport??input?.transport??'walk'):'walk'
  const sameKey=(from,to)=>travelMode()+'/'+from+'/'+to
  let budget, metered, dispatched, walkScope
  const previewable=()=>quick&&multi
  const visible=c=>serviceCandidate(c)&&(previewable()||needs(c)<=budget.walk)
  const shortage=count=>walkBudgetIssue(count,budget.walk,walkScope,travelMode())
  function enough(kind, count) {
    if(previewable()&&kind==='walk'&&count>budget.walk)
      check(false,'LIMIT',shortage(count).message,429)
    const resource={text:'文字检索',around:'周边检索',walk:'步行核验',llm:'智能整理'}[kind]
    check(count <= budget[kind], 'LIMIT', quick?'剩余次数不足以完成本次操作。':
      resource+'还需 '+count+' 次，本次仅剩 '+budget[kind]+' 次。', 429)
  }
  async function dispatch(kind, ...args) {
    enough(kind, 1)
    const service=kind==='walk'&&travelMode()==='transit'&&args[2]?.accessOnly?'walk':travelMode()
    return metered(kind, async () => {
      dispatched = true
      left[kind]--
      budget[kind]--
      if(outsideRemaining&&Number.isFinite(outsideRemaining[kind]))outsideRemaining[kind]--
      if(kind==='walk'&&service==='transit')return upstream.transit(...args)
      if(kind==='walk'&&service==='walk')return upstream.walk(args[0],args[1])
      if(kind==='walk')return upstream.ride(...args,service)
      return upstream[kind](...args)
    },kind==='walk'?service:'walk')
  }
  function pause(e, action, kind, completed, remaining, target, key) {
    if(!quick&&key)Object.assign(e,placeField(key))
    if(continuation&&key&&['text','around'].includes(kind)&&['LIMIT','LIVE_LIMIT'].includes(e.code)){
      // Another request may have consumed the shared allowance since
      // preflight. Do not guess which limit bound, or suggest a fresh bid.
      const row=(kind==='text'?terms:nearbyRequests(input)).find(([id])=>id===key)
      if(row){
        const [,title,placeName]=row
        const name=kind==='text'?'文字检索':'周边检索'
        check(false,'LIMIT',title+'“'+placeName+'”的'+name+'次数已用完。',429,
          {...placeField(key),...(kind==='around'&&key==='end'?{field:'endMode'}:{}),
            placeName,fixes:['请保留当前条件，待额度可用再查。']})
      }
    }
    if (!['MOCK_TIMEOUT','LIVE_UNKNOWN'].includes(e.code) || retried || remaining > budget[kind]) throw e
    const recovery = {action, completed, remaining, canRetry:true}
    const message=(kind === 'walk' ? '路径核验' : '检索')+'中断，已计次。可手动续算剩余 '+remaining+' 项。'
    if(continuation||modern)recovery.issue=issueFor({...e,message,fixes:['核对后手动续算剩余项目，或放弃本次规划。']},input)
    pending = {...recovery, target, kind}
    return {recovery,message,...(recovery.issue?{issues:[recovery.issue]}:{})}
  }
  function remember(p) {
    for (const row of points.values()) {
      if (p.name === row.name && p.lng === row.lng && p.lat === row.lat &&
          (!p.poi_id || !row.poi_id || p.poi_id===row.poi_id)) return row
    }
    const item = enrich({...p,id:randomUUID()},source,preference)
    points.set(item.id,item)
    return item
  }
  function publicOption(hit,visit,query) {
    const p=remember(hit)
    // Confidence belongs to this query, including when another query
    // previously resolved to the same point.
    return {...publicFields(p),...describe(p,visit,input.date,source,query),
      space:exploration(p,preference,null,visit).space,
      adname:label(hit.adname),type:label(hit.type),...(query&&modern?{typecode:label(hit.typecode)}:{}),
      ...(!query&&visit==='inside'?{hours:p.openDate===input.date?p.open||null:null}:{}),
      ...(query&&hit.relation?{relation:label(hit.relation)}:{}),
      ...(query?{matchConfidence:hit.matchConfidence==='high'?'high':'possible',matchReason:label(hit.matchReason)}:{})}
  }
  function release() {
    diyPages.length=0
    diyRun=null
    points.clear()
    memo.clear()
    semantics.clear()
    selectedRoute=null
    for(const map of [namedPages,aroundPages,refusals,confirmed])map.clear()
    choices=activityChoices=activityGroups=anchors=null
    preference = null
    input = draft = groups = terms = pending = primary = options = search = null
  }
  function textNeeds() {
    return pendingNames(terms.slice(cursor),namedPages).length
  }
  function lookupShortage(resource,rows) {
    const remaining=budget[resource]
    if(rows.length<=remaining)return null
    const [key,,query,visit]=rows[remaining]
    const prev=resource==='text'&&visit!=='start'&&visit!=='end'&&confirmed.get(key)
    const selected=prev&&points.get(prev.id)
    const reuse=selected&&prev.query.trim()!==query.trim()&&prev.visit===visit&&namedPages.has(prev.query.trim())&&
      describe(selected,visit,input.date,source,prev.query).admitted?{place:prev.query,visit}:undefined
    const fresh={text:pendingNames(terms,new Set()).length,around:nearbyRequests(input).length,
      walk:Math.max(1,input.activities.filter(a=>a.required).length)+Number(input.endMode!=='free')+Number(modern&&needsCorridor(input))}
    return lookupIssue({resource,rows,remaining,reuse,scope:resourceScopes[resource],
      canRestart:input.start!=='本次定位'&&restartPossible(fresh,outsideRemaining,maximum)})
  }

  async function turn({draft, text, useLLM, shareCategories=false}) {
    const limit=smartDraft(draft)?5:3
    check(!quick && round < limit, 'TURN', '本次智能整理已达 '+limit+' 轮。请在表单中继续调整。',422)
    check(useLLM === true && typeof shareCategories==='boolean', 'MODEL_CONSENT', '需要逐轮同意才可整理本轮文字。',403)
    try {
      const data = await productIntent({draft,text,shareCategories,revision:round,now,observeIntent,
        generate:messages=>dispatch('llm',messages)})
      // Hypotheses are bid-local server state, never accepted from drafts.
      const {placeIntents=[],...rest}=data
      const active=new Set([['start',rest.draft.start],['end',rest.draft.end],...rest.draft.activities.map(a=>['activity',a.place])].map(v=>JSON.stringify(v)))
      for(const k of semantics.keys())if(!active.has(k))semantics.delete(k)
      if(!data.rolledBack)for(const intent of placeIntents){
        const k=JSON.stringify([intent.role,intent.original_name])
        if(active.has(k))semantics.set(k,intent)
      }
      observePlace?.({stage:'turn',placeIntents})
      return {...rest,source:data.reason||data.placeRecovery?'local_rules':live?'deepseek':'mock_deepseek'}
    } catch (e) {
      // Retain the original demo protocol for invalid private requests.
      if (!live && !dispatched && e.code==='PRIVATE')e.code='INTENT_INVALID'
      if (!dispatched || !['MOCK_TIMEOUT','LIVE_UNKNOWN','LIVE_REJECTED','INTENT_INVALID'].includes(e.code)) throw e
      return {draft,source:live?'rejected':'rejected_mock',reason:e.code,changes:[],suggestions:[],
        questions:[(e.code === 'MOCK_TIMEOUT' ? '本轮模拟超时' : live?'本轮未获得有效模型结果':'模拟输出校验失败')+'，保留原条件。请用表单继续。']}
    } finally {
      if (dispatched) round++
    }
  }

  async function resolve(data, resolveStartRef) {
    let blockers=[]
    if (!data.retry) {
      const {draft:d,startRef} = data
      const located = Object.hasOwn(data,'startRef')
      check(!located || (typeof startRef === 'string' && startRef.trim() && startRef.length <= 256 &&
        d?.start === '' && typeof resolveStartRef === 'function'), 'START_REF', '定位和手输起点只能选一种。')
      input = located ? {...d,start:'本次定位'} : d
      validate(input,mode,true)
      checkRequest(input,located)
      groups = []
      modern=smartDraft(input)
      cursor=Number(located)
      terms = namedRequests(input)
      if(continuation){
        // A relation or an environment is not a POI name. Resolve all such
        // ambiguities locally before reserving any query or location.
        blockers=spatialIssues(input)
        if(!blockers.length)blockers=[
          lookupShortage('text',pendingNames(terms.slice(cursor),namedPages)),
          lookupShortage('around',nearbyRequests(input).filter(([key,,name])=>
            ![...aroundPages.values()].some(p=>p.category===(key==='end'?stationSearch.category:name))))
        ].filter(Boolean)
      }else{
        enough('text',textNeeds())
        if(quick){if(!preference||!diyPages.length)enough('around',1)}
        else if(!aroundPages.size)enough('around',nearbyRequests(input).length)
      }
      const visits = quick ? quickProfile(input.minutes,input.transport).stopLimit : Math.max(1,input.activities.filter(a=>a.required).length)
      // Quick comparison still has a useful preview when walking is capped.
      // Text and nearby searches retain their own checks. Only complete
      // candidates may spend walking requests in verify().
      if (!blockers.length&&!previewable()&&!memo.size&&!refusals.size) enough('walk',visits + Number(input.endMode !== 'free') + Number(modern&&needsCorridor(input)))
      if (located&&!blockers.length) {
        const p = await resolveStartRef(startRef)
        const origin = {name:input.start,lng:p?.lng,lat:p?.lat,coordinate_system:p?.crs}
        check(publicPoint(origin), 'START_REF', '定位坐标不可用，请手动输入起点。',422)
        const item = remember(origin)
        groups.push({key:'start',label:'起点',defaultId:item.id,options:[{...publicFields(item),admitted:true,
          notes:[live?'设备单次定位，精度须自行复核。':'定位模拟点，仅供本次规划。']}]})
      }
    }
    if(data.retry&&continuation){
      const block=lookupShortage('text',pendingNames(terms.slice(cursor),namedPages))
      if(block)blockers.push(block)
    }
    const cacheOnly=blockers.length>0
    if(!cacheOnly)enough('text',textNeeds())
    for (const [key,title,query,visit,required] of terms.slice(cursor)) {
      const role=key==='start'||key==='end'?key:'activity'
      const intent=modern?semantics.get(JSON.stringify([role,query])):undefined
      const keywords=modern?searchTerms(query,visit,intent).slice(0,3):[query]
      const queries=[],combined=[]
      let matches=[],status='none',rejected=[],skipped=0
      // Never spend the last slot of an untouched required name, or a
      // spare local correction, on suggestions for an earlier point.
      const reserved=new Set(terms.slice(cursor+1).map(x=>x[2].trim()).filter(q=>!namedPages.has(q)&&q!==query.trim()))
      const inspected=continuation&&!data.retry&&namedPages.has(query.trim())
      for(const word of keywords){
        let hits=namedPages.get(word.trim())
        if(!hits){
          // Even an empty response is a completed query. An unchanged
          // field must not spend more on aliases when only the time changed.
          if(cacheOnly||inspected)continue
          if(word!==query&&budget.text<=reserved.size+1){skipped++;continue}
          try{hits=await dispatch('text',word,...(modern?[{literal:true}]:[]))}
          catch(e){return pause(e,'resolve','text',cursor,textNeeds(),null,key)}
          namedPages.set(word.trim(),hits)
          queries.push(word)
        }
        combined.push(...hits)
        const result=inspectPlaces(query,combined,visit,intent)
        ;({matches,rejected,status}=result)
        if(!modern)break
        if(status==='unique'||matches.length>=2&&status==='ambiguous'||matches.some(p=>p.relation==='facility_complex'))break
      }
      cursor++
      const options=matches.map(p=>publicOption(p,visit,query))
      const available=options.filter(p=>p.admitted)
      // Counts belong to the post-validation set, never an assertion about everything in the city.
      const breakdown={}
      for(const {reason} of rejected)breakdown[reason]=(breakdown[reason]??0)+1
      if(discovery&&stats.hasSubscribers)stats.publish({event:'names',role,hits:combined.length,options:options.length,
        admitted:available.length,exact:combined.filter(p=>p.name===query).length,breakdown})
      if(cacheOnly&&!available.length)continue
      const high=available.filter(p=>p.matchConfidence==='high')
      const prior=confirmed.get(key)
      const same=prior?.query.trim()===query.trim()&&prior.visit===visit&&available.some(p=>p.id===prior.id)
      const defaultId=same?prior.id:high.length===1&&(!modern||status==='unique')?high[0].id:null
      const missingTip=!combined.length?'本次没有可核对的北京地点，请填写完整地名或所在区。':
        options.length?'候选不符合本次到访要求，请核对地点或到访方式。':
        specific(query)?'未找到指定出入口，请核对入口名称。':
        breakdown['车站主体或地铁类别不符']?'未匹配到对应车站，请核对站名和线路，或填写具体出口。':
        breakdown['地点限定的行政区不符']?'候选与指定区或名称不符，请核对所在区和地点全名。':
        breakdown['地点类别不符或属于附属设施']?'未核实目标本身，不能用附属设施或其他类别替代。请核对全名或明确入口。':
        '候选名称与目标无法对应，请补充所在区或地点全名。'
      const issue=!available.length?title+'“'+query+'”'+missingTip:
        defaultId?'':status==='related'?'仅有相关地点，请核对能否作为步行到达点，尚未核实具体场馆入口。':
        '请根据名称、类别与地址确认你指的是哪一处。'
      if(modern&&!cacheOnly)observePlace?.({stage:'search',role,key,query,intent,keywords,queries,skipped,
        candidates:combined,rejected,options,status,selected:!!defaultId})
      if(required===false&&!available.length)continue
      if(!available.length&&!(modern&&continuation))check(false,'NO_MATCH',issue,422,placeField(key))
      groups.push({key,label:title,options,...(modern?{query,issue,unresolved:!available.length,ambiguous:!!available.length&&!defaultId}:{}),
        ...(defaultId?{defaultId}:{})})
    }
    if(cacheOnly){
      // Only new matches from this draft's still-admissible pages may be
      // shown. Old IDs cannot authorize a plan from this partial result.
      state='draft'
      const issue=blockers[0]
      const kept=Object.fromEntries(groups.filter(g=>g.defaultId&&confirmed.get(g.key)?.id===g.defaultId)
        .map(g=>[g.key,g.defaultId]))
      return {groups,choices:kept,issues:blockers,adjustment:{action:'resolve',code:issue.code,message:issue.message,issue}}
    }
    const issues=groups.filter(g=>g.unresolved||g.ambiguous).map(g=>{
      if(g.unresolved&&continuation&&budget.text===0){
        // No match is the primary failure. Surface the exhausted allowance
        // here too, before the user edits a word that cannot be looked up.
        const repair=lookupShortage('text',[terms.find(t=>t[0]===g.key)])
        return {...repair,kind:'place',code:'NO_MATCH',
          message:g.label+'“'+g.query+'”没有可靠匹配。换名称还需 1 次文字检索，剩余 0 次。'}
      }
      return issueFor({code:g.unresolved?'NO_MATCH':'AMBIGUOUS',message:g.issue,placeName:g.query,...placeField(g.key),
        ...(!g.unresolved?{fixes:['对照名称、类别和地址，选定一个地点。']}:{})},input)
    })
    const missing=issues.find(i=>i.code==='NO_MATCH')
    if(missing){
      state='draft'
      return {groups,issues,adjustment:{action:'resolve',code:'NO_MATCH',message:missing.message,issue:missing}}
    }
    state = 'matched'
    return {groups,...(issues.length?{issues}:{})}
  }

  function endId(candidate) {
    if(draft.endMode==='nearby')return candidate?.stationId??null
    return draft.endMode === 'return' ? draft.start : draft.endMode === 'fixed' ? draft.end : null
  }
  function pairs(candidate) {
    const ids = [draft.start,...candidate.order.map(a => a.place)]
    if (endId(candidate)) ids.push(endId(candidate))
    return ids.slice(1).map((id,i) => [ids[i],id])
  }
  // Short transfers consume one real walking request. A public transport
  // plan must still have a substantial hop verified by the transit service.
  const accessOnly=(from,to)=>pointDistanceMeters(points.get(from),points.get(to))<TRANSIT_HINT_METERS
  function serviceCandidate(c){
    return travelMode()!=='transit'||pairs(c).some(([a,b])=>!accessOnly(a,b))
  }
  // Only reuse time-dependent service after an identical prefix. Even one
  // changed stay or departure invalidates all subsequent transit legs.
  function legKey(a,b,candidate,n){
    const key=sameKey(a,b)
    if(travelMode()!=='transit'||accessOnly(a,b))return key
    return key+JSON.stringify([draft.date,draft.depart,draft.start,
      candidate.order.slice(0,n).map(x=>[x.place,x.stay,x.from,x.to])])
  }
  function knownWalk(candidate) {
    return pairs(candidate).reduce((meters,[a,b],n)=>{
      const leg=memo.get(legKey(a,b,candidate,n))
      return meters+(leg?.walkMeters??leg?.meters??0)
    },0)
  }
  const withinWalk=c=>draft.maxWalk==null||draft.maxWalk===''||knownWalk(c)<=draft.maxWalk
  const missingLegs=candidate=>pairs(candidate).filter(([a,b],n)=>!memo.has(legKey(a,b,candidate,n))).length
  function needs(candidate) {
    // The successor must have its own successful path attempt (DB trigger
    // walk_required). Ordinarily the new stop supplies it. In the fully
    // cached case only the first leg needs a fresh verification.
    return missingLegs(candidate)||(supplementScope?.needsVerification?1:0)
  }
  function blocked(candidate) {
    for(const [n,[from,to]] of pairs(candidate).entries()){
      const error=refusals.get(legKey(from,to,candidate,n))
      if(error)return error
    }
  }
  async function directedLeg(from,to,candidate,legs=[]) {
    const key=legKey(from,to,candidate,legs.length)
    if(supplementScope?.needsVerification&&!legs.length&&!missingLegs(candidate))memo.delete(key)
    if(memo.has(key))return memo.get(key)
    if(refusals.has(key))throw refusals.get(key)
    const origin=points.get(from),destination=points.get(to)
    try{
      let leg
      if(travelMode()==='transit'&&accessOnly(from,to)){
        const raw=await dispatch('walk',origin,destination,{accessOnly:true})
        leg={...raw,transport:'transit',accessOnly:true,walkSeconds:raw.seconds,walkMeters:raw.meters,
          parts:[{mode:'walk',meters:raw.meters,path:raw.path,steps:raw.steps,seconds:raw.seconds}]}
      }else if(travelMode()==='transit'){
        const {date,time,delay}=serviceInstant(draft.date,nextLegDeparture({...context(candidate),candidate,legs}))
        const raw=await dispatch('walk',origin,destination,{date,time})
        check(raw.transport==='transit'&&raw.parts?.some(p=>p.mode==='transit'),'NO_TRANSIT','缺少有效乘车段，不能按公交行程确认。',422)
        leg={...raw,serviceDate:date,serviceTime:time,serviceDelay:delay,seconds:raw.seconds+delay}
      }else leg=await dispatch('walk',origin,destination)
      check((leg.transport??'walk')===travelMode(),'TRANSPORT','上游返回的路径与所选出行方式不符。',422)
      memo.set(key,leg)
      if(supplementScope)supplementScope.needsVerification=false
      return leg
    }catch(e){
      if(!rejectedLeg(e))throw e
      const error=legFailure(e,origin,destination)
      refusals.set(key,error)
      throw error
    }
  }
  function context(candidate,keepStays=false) {
    const active = quick ? null : new Set(candidate&&modern?
      [draft.start,endId(candidate),...candidate.order.map(a=>a.place)]:anchors.map(p=>p.id))
    const pool = [...points.values()].filter(p=>!active||active.has(p.id)).map(p => {
      const locked = (candidate?.revised||keepStays) && candidate.order.find(a => a.place === p.id)
      return locked ? {...p,stay:locked.stay} : p
    })
    let concrete=draft
    if(modern&&candidate){
      const stops=new Map(candidate.order.map(a=>[a.id,a.place]))
      check(draft.activities.every(a=>!a.required||stops.has(a.id)),'ORDER','缺少必选活动。',422)
      concrete={...draft,activities:draft.activities.filter(a=>stops.has(a.id)).map(a=>({...a,place:stops.get(a.id)}))}
      // Prior to station lookup only the activities are pre-screened.
      // A verified itinerary must always include its concrete station.
      if(draft.endMode==='nearby'){
        concrete.endMode=candidate.stationId?'fixed':'free'
        concrete.end=candidate.stationId??''
      }
    }
    return {draft:concrete, points:pool, weights, preference, integrated:true, reference:true, environment:live?'amap_live':'mock_reference'}
  }
  function present(candidate, verified, conflict) {
    const origin = publicFields(points.get(draft.start))
    const end = endId(candidate) && publicFields(points.get(endId(candidate)))
    const stops = candidate.order.map((a,i) => {
      const p = points.get(a.place)
      const request=input.activities.find(x=>x.id===a.id)
      const space=p.space??exploration(p,preference,null,a.visit).space
      const theme=quick&&!preference?draft.theme:null
      const point={...p,visit:a.visit,space}
      const keys=diyFeatures(point)
      const match=knowledgeMatch(point,{preference,theme,category:request?.type==='category'?request.place:null},keys)
      const guide=personalizeGuide(p.guide,preference,theme,keys,match??null)
      const recommendation=live?stopReason({point,match,space,request,preference,quick,theme,leg:verified?.legs?.[i]}):''
      return {...publicFields(p),visit:a.visit,stay:verified ? verified.visits[i].stay / 60 : a.stay,
        ...(modern?{activityId:a.id,...(request.type==='category'?{category:request.place}:{}),
          ...(request.action?{action:request.action}:{}),...(request.activityType?{activityType:request.activityType}:{})}:{}),
        staySource:!quick ? a.staySource??'form' : candidate.revised ? 'locked' : verified ? 'allocated' : 'suggested',
        space,content:p.content,guide,...(match?{knowledgeMatch:match}:{}),
        ...(recommendation?{recommendation}:{}),notes:describe(p,a.visit,draft.date,source,request?.place).notes}
    })
    const route = {
      ...(quick?{transport:travelMode(),reserveMinutes:draft.reserveMinutes??0}:{}),
      id:candidate.id,title:candidate.title,reason:candidate.reason,origin,end,stops,
      ...(draft.endMode==='nearby'?{endMode:'nearby',endOptions:candidate.endOptions}:{}),
      checked:!!verified,additionalWalks:needs(candidate),simulated:!live,
      ...(conflict ? {mainConflict:conflict.code,warning:conflict.message} : {}),
    }
    if(preference){
      const visits=candidate.order.map(a=>({...points.get(a.place),visit:a.visit}))
      const pool=quick?[...points.values()].filter(p=>p.referenceCandidate):
        activityGroups.flatMap(g=>g.options.map(o=>points.get(o.id)))
      route.diy=preferenceReason(preference,visits,pool,quick,candidate.revised)
    }
    if (!verified) {
      if(previewable()&&route.additionalWalks>budget.walk)
        route.verificationIssue=shortage(route.additionalWalks)
      return route
    }
    const {meters,walk,stay,wait,total,remaining,finish,issues,legs,feasible} = verified
    const endpoint = (p,kind,t) => ({...p,kind,visit:kind,arrival:t,begin:t,finish:t,wait:0,stay:0,waitReason:''})
    const timeline = [endpoint(origin,'start',verified.finish-verified.total)]
    for (const [i,v] of verified.visits.entries()) {
      const {arrival,begin,finish,stay,wait,waitReason,visit} = v
      if(travelMode()!=='transit')stops[i].space=streetSection(stops[i],legs[i],legs[i+1])
      timeline.push({...publicFields(stops[i]),kind:'activity',space:stops[i].space,visit,arrival,begin,finish,stay,staySource:stops[i].staySource,wait,waitReason})
    }
    if (end) {
      timeline.push(endpoint(end,'end',finish))
      route.endGuide=points.get(end.id).guide
    }
    const {walkMeters,ride,rideMeters,travel,reserve,transitMeters,transitSeconds}=verified
    return {...route,meters,walk,stay,wait,total,remaining,finish,issues,legs,feasible,timeline,
      ...(quick?{walkMeters,ride,rideMeters,travel,reserve,transitMeters,transitSeconds}:{}),validation:'amap_checked'}
  }
  async function verify(candidate, action) {
    check(serviceCandidate(candidate),'NO_TRANSIT','各站距离较近，无法组成公共交通路线。请放宽范围或主动改选步行。',422)
    if(quick&&preference)checkDiy(candidate.order)
    check(draft.endMode!=='nearby'||points.has(candidate.stationId),'END','请先确定末站附近的地铁站。',422)
    if(quick)checkWalkLimit(draft.maxWalk,knownWalk(candidate))
    enough('walk',needs(candidate))
    const legs = []
    let measuredWalk=0
    for (const [from,to] of pairs(candidate)) {
      let leg
      try { leg = await directedLeg(from,to,candidate,legs) }
      catch (e) {
        if (quick&&e.rejected&&e.code==='ENDPOINT_OFFSET_EXCEEDED'&&['origin','destination','both'].includes(e.offsetSide))
          e.unusable=e.offsetSide==='both'?[from,to]:[e.offsetSide==='origin'?from:to]
        if(selectedRoute)throw e // do not turn a trial failure into a pending official route
        const key=candidate.order.find(a=>a.place===(e.offsetSide==='origin'?from:to))?.id??(to===endId(candidate)?'end':'start')
        return pause(e,action,'walk',legs.length,needs(candidate),candidate,key)
      }
      if (legs.length) {
        const prior = legs.at(-1)
        const previousEnd=(prior.parts?.at(-1)?.path??prior.path).at(-1)
        check(pointDistanceMeters(point(previousEnd), point(leg.path[0])) <= 10,
          'DISCONNECTED',points.get(from).name+' 处的两段路径相距超过 10 米，无法可靠接续。',422)
      }
      legs.push(leg)
      if(quick)checkWalkLimit(draft.maxWalk,measuredWalk+=leg.walkMeters??leg.meters)
    }
    const result = evaluate({...context(candidate),candidate,legs})
    check(result.feasible,'CONFLICT','路线存在未解决冲突。',422)
    return result
  }

  function pageKey({a,centre,radius},alternate) {
    return JSON.stringify([a.place,centre.lng,centre.lat,radius,!!alternate])
  }

  function planSearch(origin,end) {
    const queries=searchPlan(draft,origin,end,search.base,points)
    const pending=[]
    search.scopes=new Map()
    for(const query of queries){
      const {a,second}=query
      if(!second)search.scopes.set(a.id,query)
      const rows=search.hits.get(a.id)??[]
      // A radius, date, anchor or scope edit must recheck every constraint.
      // A still-admissible cached page can save an entire lookup.
      for(const page of aroundPages.values()){
        if(page.category===a.place)collect(query,page.rows,rows,anchors,draft.date,source)
      }
      search.hits.set(a.id,rows)
      if(second||!rows.length&&!aroundPages.has(pageKey(query,false)))pending.push(query)
    }
    return pending
  }

  function checkNearbyPages(requests) {
    // The same category can require two different search centres. Count
    // only distinct missing primary pages, not optional or follow-up pages.
    const missing=new Set(),required=new Set()
    for(const q of requests){
      if(q.second||!q.a.required)continue
      const key=pageKey(q,false)
      if(!aroundPages.has(key)&&!missing.has(key)){
        missing.add(key)
        required.add(q.a.id)
      }
    }
    if(input.endMode==='nearby'&&![...aroundPages.values()].some(p=>p.category===stationSearch.category))
      required.add('end')
    const issue=lookupShortage('around',nearbyRequests(input).filter(([key])=>required.has(key)))
    if(issue)check(false,issue.code,issue.message,429,issue)
  }

  async function prepareItinerary(){
    const origin=points.get(draft.start),end=points.get(endId())
    if(needsCorridor(draft)&&!search.base&&!search.baseFailure){
      try{search.base=await directedLeg(draft.start,draft.end)}
      catch(e){
        if(!rejectedLeg(e))return pause(e,'plan','walk',0,1)
        // This pair is only a search guide. It will never be a verified
        // itinerary leg. Every actual stop still needs both adjacent legs.
        search.baseFailure=e
      }
    }
    search.requests??=planSearch(origin,end)
    const requests=search.requests
    if(continuation)checkNearbyPages(requests.slice(search.index))
    while(search.index<requests.length){
      // Spend spare requests on missing required categories before adding
      // more choices to a group that already has a usable point.
      if(requests[search.index].second&&!search.prioritized){
        const spare=requests.splice(search.index)
        const missing=q=>q.a.required&&!search.hits.get(q.a.id).length
        requests.push(...spare.sort((x,y)=>Number(missing(y))-Number(missing(x))))
        search.prioritized=true
      }
      const query=requests[search.index],{a,centre,radius,second}=query
      const rows=search.hits.get(a.id)
      const reserve=Number(draft.endMode==='nearby'&&![...aroundPages.values()].some(p=>p.category===stationSearch.category))
      if(second&&(rows.length>=3||query.onlyIfEmpty&&rows.length||budget.around<=reserve)){search.index++;continue}
      const alternate=!!(query.alternate&&!rows.length)
      const key=pageKey(query,alternate)
      let page=aroundPages.get(key)
      if(!page){
        if(budget.around<=reserve&&!a.required){search.index++;continue}
        try{
          const result=await dispatch('around',centre,{category:a.place,radius,...(alternate?{second:true}:{})})
          page={category:a.place,rows:result}
          aroundPages.set(key,page)
        }catch(e){
          const remaining=requests.slice(search.index).filter(q=>!q.second||q===query).length
          return pause(e,'plan','around',search.index,remaining,null,a.id)
        }
      }
      const before=rows.length
      collect(query,page.rows,rows,anchors,draft.date,source)
      if(observePlace){
        const rule=categoryFor(a.place)
        const count=predicate=>page.rows.filter(predicate).length
        observePlace({stage:'filter',category:a.place,alternate,total:page.rows.length,
          compatible:count(p=>!p.typecode||rule.type.test(p.typecode)),
          evidence:count(p=>rule.pattern.test(p.name)||rule.pattern.test(p.type??'')),
          matches:count(p=>matchesCategory(a.place,p)),admitted:rows.length-before})
      }
      search.index++
    }
    const sets=new Map()
    for(const a of draft.activities){
      if(a.type==='category'){
        const pool=search.hits.get(a.id)??[]
        const {from,to,centre}=search.scopes.get(a.id)
        // Attach knowledge only to records admitted by the real provider,
        // category, time, and corridor filters, before the top-three cut.
        const original=pool.map(remember)
        const admitted=await readSites(original)
        for(const p of admitted)points.set(p.id,p)
        const rank=list=>shortlist(list,from,to,centre,draft,a,Infinity,preference)
        const rows=rank(admitted)
        if(pairStats.hasSubscribers)comparePool(from,original,admitted,a,rank)
        const selected=Object.hasOwn(activityChoices,a.id)?activityChoices[a.id]:null
        observePlace?.({stage:'category',category:a.place,day:draft.date,rows,all:pool})
        activityGroups.push({key:a.id,label:a.place,options:rows.map(p=>publicOption(p,a.visit)),
          ...(selected&&rows.some(p=>p.id===selected)?{defaultId:selected}:{})})
        // The combination search stays bounded to three per activity, while
        // every valid option remains available for explicit selection.
        sets.set(a.id,selected?rows.filter(p=>p.id===selected):rows.slice(0,3))
      }else sets.set(a.id,a.place?[points.get(a.place)]:[])
    }
    check(Object.keys(activityChoices).every(id=>sets.get(id)?.length),
      'MATCH','手选的活动地点已不符合本次条件，请重新选择或让系统推荐。',422)
    let rejected
    options=[]
    for(const c of combinations({...draft,activities:input.activities},points,sets,preference)){
      const error=blocked(c)
      if(error){rejected??=error;continue}
      if(needs(c)+Number(draft.endMode==='nearby'&&!memo.size)>budget.walk)continue
      try{
        const ctx=context(c)
        // Check pricing, hours and time windows before requesting any legs.
        candidates({...ctx,draft:{...ctx.draft,activities:c.order}})
        let reason=c.reason
        if(activityGroups.length)reason+='优先考虑到访时段有营业信息支持的地点，并比较绕行距离。'
        if(c.evidence)reason+='同等条件下优先考虑有相关地点资料的活动。'
        if(search.baseFailure)reason+='起终点直达路径未通过核验，已改在确认的起终点周边查找。'
        options.push({...c,id:randomUUID(),reason})
      }catch(e){
        if(!['TIME_LIMIT','WINDOW','CLOSED','SPEND_LIMIT','PAID'].includes(e.code))throw e
        rejected??=e
      }
    }
    search=null
    if(!options.length&&rejected)throw rejected
    check(options.length,'LIMIT','剩余步行次数不足以核验活动清单。',429)
  }

  function cachedStations(candidate){
    const pages=[...aroundPages.values()].filter(page=>page.category===stationSearch.category)
    const visits=candidate.order.map(a=>points.get(a.place))
    return stationRows(visits.at(-1),pages.flatMap(page=>page.rows),draft.date)
      .filter(p=>!visits.some(v=>v.poi_id===p.poi_id||pointDistanceMeters(v,p)<=2))
      .slice(0,3)
  }

  // The planning phase can search. A replacement is already in CHECKING,
  // where the host authorizes only walking. Filter cached station results
  // around the new last stop and run the same checks for every alternative.
  async function verifyNearby(candidate,action,comparison=false){
    const last=points.get(candidate.order.at(-1).place)
    const key=JSON.stringify(['metro',last.lng,last.lat])
    if(!comparison&&action==='plan'&&!aroundPages.has(key)&&!cachedStations(candidate).length){
      if(continuation&&!budget.around){
        const issue=lookupShortage('around',nearbyRequests(input).filter(([id])=>id==='end'))
        if(issue)check(false,issue.code,issue.message,429,issue)
      }
      if(budget.around){
        try{
          const rows=await dispatch('around',last,stationSearch)
          aroundPages.set(key,{category:stationSearch.category,rows})
        }catch(e){return pause(e,'plan','around',activityGroups.length,1,null,'end')}
      }
    }
    const stations=cachedStations(candidate).map(remember)
    check(stations.length,'END',last.name+' 附近没有可用的地铁站候选。可换末站、指定终点或改为自由结束。',422)
    const valid=[]
    let conflict
    for(const p of stations){
      const trial={...candidate,stationId:p.id}
      const blockedLeg=blocked(trial)
      if(blockedLeg){conflict??=blockedLeg;continue}
      const missing=needs(trial)
      if(missing>0&&missing+Number(comparison&&!retried)>budget.walk)continue
      try{
        const result=await verify(trial,action)
        if(result.recovery)return result
        const {meters,seconds}=result.legs.at(-1)
        valid.push({result,score:stationScore(result),option:{...publicFields(p),meters,seconds}})
      }catch(e){
        if(!replaceable(e))throw e
        conflict=preferredConflict(conflict,e)
      }
    }
    if(!valid.length&&conflict)throw conflict
    check(valid.length,'LIMIT','余量不足以核验末站至附近地铁站的步行路径。',429)
    valid.sort((a,b)=>a.score-b.score||a.result.walk-b.result.walk)
    candidate.endOptions=valid.map(v=>v.option)
    candidate.stationId=valid[0].option.id
    candidate.reason+=valid.length>1?'比较已核验的步行距离和折返方向，选择末站附近的地铁站。':'已核验末站到附近地铁站的步行路径。'
    return valid[0].result
  }

  // Chords are a gate for spending spare calls, never route evidence.
  // Test at most one alternative with identical ordered activity IDs,
  // locked choices and prefix. Leave a call for an explicit retry.
  async function compareLastStop(candidate,result,resumed){
    const order=candidate.order,last=order.at(-1)
    if(last.type!=='category'||Object.hasOwn(activityChoices,last.id))return
    const prior=points.get(order.at(-2)?.place??draft.start)
    const span=(stop,end)=>Math.round(pointDistanceMeters(prior,stop)+pointDistanceMeters(stop,end))
    const end=points.get(candidate.stationId),current=span(points.get(last.place),end)
    const gain=100
    if(current-pointDistanceMeters(prior,end)<2*gain)return
    let best=current-gain,trial=resumed
    for(const row of resumed?[]:options.slice(1)){
      if(row.order.length!==order.length||row.priority<candidate.priority||row.match<candidate.match||
        row.order.some((a,i)=>a.id!==order[i].id||a.id!==last.id&&a.place!==order[i].place))continue
      const stop=points.get(row.order.at(-1).place)
      for(const p of cachedStations(row)){
        const estimate=span(stop,p)
        if(estimate>=best)continue
        const pair={...row,stationId:remember(p).id}
        const missing=needs(pair)
        if(blocked(pair)||missing>0&&missing+Number(!retried)>budget.walk)continue
        best=estimate
        trial={...row}
      }
    }
    if(!trial)return
    try{
      const checked=await verifyNearby(trial,'plan',true)
      if(checked.recovery){
        // A refused station must not cause the next explicit resume
        // to re-rank and silently try a different shop.
        pending.comparison=trial
        return checked
      }
      if(checked.meters+gain<=result.meters&&checked.total<=result.total&&stationScore(checked)<stationScore(result)){
        trial.reason+='比较另一处末站与地铁站的组合后，选用步行更短的方案。'
        return {candidate:trial,result:checked}
      }
    }catch(e){
      if(!replaceable(e))throw e
    }
  }

  async function verifyItinerary(comparison){
    let conflict
    while(options.length){
      let candidate={...options[0]}
      try{
        let result=draft.endMode==='nearby'?await verifyNearby(candidate,'plan'):await verify(candidate,'plan')
        if(result.recovery)return result
        if(draft.endMode==='nearby'){
          const alternative=await compareLastStop(candidate,result,comparison)
          if(alternative?.recovery)return alternative
          if(alternative)({candidate,result}=alternative)
        }
        options[0]=candidate
        primary=result
        if(conflict)candidate.reason+='已排除未通过核验的组合。'
        for(const group of activityGroups){
          const stop=candidate.order.find(a=>a.id===group.key)
          if(stop)group.defaultId=stop.place
        }
        break
      }catch(e){
        // No automatic repeats after unknown, blocked or unauthorized calls.
        if(!replaceable(e)&&e.code!=='END')throw e
        conflict=preferredConflict(conflict,e)
        options.shift()
        options=options.filter(c=>(e.code!=='END'||candidate.order.at(-1).place!==c.order.at(-1).place)&&needs(c)<=budget.walk&&!blocked(c)&&
          (draft.maxWalk==null||pairs(c).reduce((m,[a,b])=>m+(memo.get(sameKey(a,b))?.meters??0),0)<=draft.maxWalk))
      }
    }
    if(!primary&&conflict)throw conflict
    // Unchecked activity variants have no station binding. Offer their POIs
    // through the replacement groups, never as a route with a missing leg.
    if(draft.endMode==='nearby'){options=options.slice(0,1);return}
    const shown=[options[0]]
    for(const c of options.slice(1)){
      if(shown.length===3)break
      if(needs(c)>budget.walk||shown.some(row=>row.order.length===c.order.length&&
        row.order.every(a=>c.order.some(b=>b.place===a.place))))continue
      shown.push({...c,title:'备选行程',reason:c.reason+'选择后再核验步行。'})
    }
    options=shown
  }

  function checkDiy(order){
    const visits=order.map(s=>points.get(s.place))
    const info=coverage(preference,visits)
    const missing=preference.criteria.filter(c=>info.missingRequired.includes(c.key)).map(c=>c.label).join('、')
    check(new Set(order.map(a=>a.place)).size>=2,'INSUFFICIENT','城市探索需要保留两个独立看点。',422)
    check(info.ok,'INSUFFICIENT',missing?'请保留必选兴趣对应的站点 · '+missing:'请保留至少 '+info.minimum+' 种所选兴趣。',422)
  }
  // Candidate pages may follow a single server-authorised handoff
  // without extending their deadline. Grants are always bid-local.
  // Re-evaluate eligibility after every preference change, including on a cache hit.
  async function planDiy(supplement){
    const {origin,failed,unusable}=diyRun
    const pages=diyPages.filter(x=>x.startId===origin.id)
    if(supplementScope&&(supplementScope.origin!==origin.id||supplementScope.id!==preference.id||
       supplementScope.version!==preference.version))budget.around=0
    const key=c=>c.order.map(a=>a.place).join('/')
    const canTry=c=>serviceCandidate(c)&&!failed.has(key(c))&&!blocked(c)&&!c.order.some(a=>unusable.has(a.place))&&
      withinWalk(c)
    let lastConflict=null,refusedServices=0
    for(;;){
      const originals=pages.flatMap(p=>p.rows)
      const rows=discovery?originals.map(p=>discovery.apply(p,preference)):originals
      if(discovery&&rows.length&&stats.hasSubscribers){
        const select=list=>themeCandidates(origin,list,draft.minutes,draft.theme,preference,{transport:travelMode()})
        reportOrder(select(originals),select(rows),rows.length)
      }
      if(rows.length&&pairStats.hasSubscribers)comparePool(origin,originals,rows)
      const sites=boundedDiySites(themeCandidates(origin,rows,draft.minutes,draft.theme,preference,{all:true,transport:travelMode()})
        .filter(p=>!unusable.has(p.id)),preference)
      points.clear()
      for(const p of [origin,...sites])points.set(p.id,p)
      let pool=[],shortageError
      try{pool=candidates({...context(),reconsider:true,canTry}).filter(canTry)}
      catch(e){
        if(!['INSUFFICIENT','NO_SOLUTION','NO_TRANSIT'].includes(e.code))throw e
        shortageError=e
      }
      const complete=pool.some(c=>coverage(preference,c.order.map(a=>points.get(a.place))).matched.length===preference.criteria.length)
      if(diyCounts.hasSubscribers&&pages.length){
        const last=pages.at(-1)
        const keyword=diyParameters(last.query,last.minutes,last.transport??travelMode())?.keywords
        diyCounts.publish({n:pages.length,channel:keyword?(guideKeyword(last.query.interests[0],keyword)?'catalog':'keyword'):'category',target:last.query.interests,
          rows:last.rawCount,accepted:last.rows.length,cards:last.rows.filter(p=>p.guide?.verified).length,
          basic:last.rows.filter(p=>p.guide?.verified&&p.guide.level==='basic').length,
          guide:last.rows.filter(p=>p.guide?.verified&&p.guide.level==='guide').length,
          qualifiedCards:new Set(sites.filter(p=>p.guide?.verified).map(p=>p.guide.id)).size,
          sites:sites.length,matched:coverage(preference,sites).matched,combinations:pool.length})
      }
      const canExtend=!!(supplement&&diyRun.changed&&!supplementScope&&!pool.length&&!lastConflict&&
        pages.length===3&&left.around===0&&outsideRemaining.around>0&&
        pages.every(p=>p.profileId===preference.id&&p.profileVersion===preference.version))
      if(!complete&&(budget.around>0||canExtend)){
        const pick=nextDiyQuery({preference,origin,minutes:draft.minutes,transport:travelMode(),pages,sites,
          remaining:canExtend?Math.min(2,outsideRemaining.around):budget.around,
          viable:pool.length>0,supplement:canExtend||!!supplementScope,priority:diyRun.priority})
        if(pick&&canExtend){
          const successor=supplement()
          if(successor){
            upstream=successor.provider
            left.around=budget.around=Math.min(2,successor.remaining)
            supplementScope={origin:origin.id,id:preference.id,version:preference.version,needsVerification:true}
            primary=selectedRoute=options=null
          }
        }
        if(pick&&budget.around>0){
          const {center,query}=pick
          const raw=await dispatch('around',center,query,draft.minutes,travelMode())
          const page={query,center,minutes:draft.minutes,startId:origin.id,profileId:preference.id,profileVersion:preference.version,
            transport:travelMode(),rawCount:raw.rawCount,maxDistance:raw.maxDistance,
            rows:raw.map(p=>enrich({...p,id:randomUUID()},source,preference))}
          pages.push(page)
          diyPages.push(page)
          if(discovery)await readSites(page.rows)
          continue
        }
      }
      if(!pool.length){
        if(!pages.length&&budget.around===0)enough('around',1)
        if(lastConflict)throw lastConflict
        if(shortageError){
          const {missingRequired}=coverage(preference,sites)
          const notSearched=preference.criteria.filter(c=>missingRequired.includes(c.key)&&
            !pages.some(page=>page.query.interests.includes(c.key)))
          if(notSearched.length)shortageError.message+=' 本次未专门检索“'+notSearched.map(c=>c.label).join('、')+'”。'
          throw shortageError
        }
        check(false,'NO_SOLUTION','目前没有同时满足本次必选与可达条件的独立看点组合。',422)
      }
      // Compare all fully known schedules for free. Never spend on a partial route.
      const known=new Map()
      for(const option of pool)if(needs(option)===0){
        try{known.set(option,await verify(option,'plan'))}
        catch(e){if(!replaceable(e))throw e;failed.add(key(option));lastConflict=e}
      }
      pool=pool.filter(canTry)
      if(!pool.length)continue
      const bookable=pool.filter(c=>needs(c)<=budget.walk)
      const ranked=chooseDiyOptions(bookable.length?bookable:pool,known)
      const first=ranked[0]
      const list=bookable.length&&bookable.length<pool.length?
        chooseDiyOptions([first,...pool.filter(c=>c!==first)],known,first):ranked
      options=[first,...list.filter(c=>key(c)!==key(first)&&c.order.map(s=>s.place).sort().join('/')!==first.order.map(s=>s.place).sort().join('/'))]
        .slice(0,3).map(c=>({...c,id:randomUUID()}))
      if(!bookable.length)return
      try{
        const result=await verify(options[0],'plan')
        if(result.recovery)return result
        primary=result
        return
      }catch(e){
        // A snapped cycling endpoint may depend on the direction of approach.
        // Keep the fixed origin, rejecting only that measured pair there.
        if(!replaceable(e)&&e.code!=='NO_TRANSIT'||e.unusable?.includes(draft.start)&&!cycling(travelMode()))throw e
        if(e.transport==='transit'&&++refusedServices>=3)throw e
        failed.add(key(first))
        for(const id of e.unusable??[])if(id!==draft.start)unusable.add(id)
        lastConflict=e
      }
    }
  }
  async function plan({choices:requested,activityChoices:locked={},retry},comparison,supplement) {
    const refusalsBefore=refusals.size
    if (!retry) {
      check(plain(requested) && Object.keys(requested).length === groups.length &&
        groups.every(g => g.options.some(p => p.admitted && p.id === requested[g.key])),
        'MATCH','请为每组选择本次匹配到的有效候选。')
      check(plain(locked)&&Object.entries(locked).every(([id,value])=>
        typeof value==='string'&&points.has(value)&&input.activities.some(a=>a.id===id&&a.type==='category')),
        'MATCH','仅能选择本单推荐过的活动地点。')
      const selected = groups.map(g => points.get(requested[g.key]))
      check(selected.every((p,i) => selected.slice(0,i).every(q => pointDistanceMeters(p,q) > 2)),
        'DUPLICATE_PLACE','地点重合。返回起点请用返程选项。',422)
      choices=requested
      activityChoices=locked
      activityGroups=[]
      anchors=selected
      for(const [key,,query,visit] of terms){
        if(Object.hasOwn(choices,key))confirmed.set(key,{id:choices[key],query,visit})
      }
      draft = {...input,start:choices.start,end:choices.end || '',
        activities:input.activities.map(a => a.type==='category'?a:{...a,place:Object.hasOwn(choices,a.id)?choices[a.id]:null})}
      if(discovery&&!quick){
        const named=selected.filter(p=>p.id!==draft.start&&p.id!==draft.end)
        for(const p of await readSites(named))points.set(p.id,p)
      }
      if (quick) {
        points.clear()
        for (const p of selected) points.set(p.id,p)
        const origin = selected[0]
        if(preference){
          const changed=diyRun?.origin.id===origin.id&&newRequirements(diyRun.preference,preference)
          const priority=changed?requiredKeys(preference).filter(key=>!requiredKeys(diyRun.preference).includes(key)):[]
          diyRun={origin,preference,failed:new Set(),unusable:new Set(),changed,priority}
        }
        else {
          const raw=await dispatch('around',origin,draft.theme,draft.minutes,travelMode())
          const nearby=raw.map(p=>enrich({...p,id:randomUUID()},source,null))
          const choose=list=>themeCandidates(origin,list,draft.minutes,draft.theme,null,{transport:travelMode()})
          const enriched=await readSites(nearby)
          const picked=choose(enriched)
          if(pairStats.hasSubscribers)comparePool(origin,nearby,enriched)
          if(discovery&&stats.hasSubscribers)reportOrder(choose(nearby),picked,nearby.length)
          for(const p of picked)points.set(p.id,p)
        }
      }
      if(modern)search={index:0,hits:new Map()}
      else if(!quick||!preference){
        options = candidates(context()).filter(visible)
          .map(c => ({...c,id:randomUUID()}))
        if(travelMode()==='transit')check(options.length,'NO_TRANSIT','各站距离较近，没有匹配的公交方案。请改选步行或扩大探索范围。',422)
        check(options.length,'LIMIT','可用方向请求次数不足以完成核验。',429)
      }
    }
    let conflict
    if(quick&&preference){
      const paused=await planDiy(supplement)
      if(paused)return paused
    }
    if(modern){
      const paused=(search&&await prepareItinerary())||await verifyItinerary(comparison)
      if(paused)return paused
    }
    if (previewable() && needs(options[0])>budget.walk) {
      // Prefer a verifiable first choice, but keep every valid preview even
      // when no card can be fully checked. Never buy a partial route.
      const index=options.findIndex(c=>needs(c)<=budget.walk)
      if(index>0)options.unshift(...options.splice(index,1))
    }
    while (quick && !preference && (!multi||needs(options[0])<=budget.walk)) {
      try {
        const result = await verify(options[0],'plan')
        if (result.recovery) return result
        primary = result
        break
      } catch (e) {
        const offset=e.code==='ENDPOINT_OFFSET_EXCEEDED' && e.rejected && e.unusable?.length
        const otherRide=cycling(travelMode())&&(offset||['EARLY_RETURN','WINDOW'].includes(e.code))
        // A measured arrival outside opening hours invalidates this order.
        // Only automatic quick-walk alternatives are eligible; never change
        // an explicit itinerary or retry failed map requests.
        const closedWindow=travelMode()==='walk'&&e.code==='WINDOW'
        if(multi&&(otherRide||closedWindow||!offset&&(rejectedLeg(e)||e.code==='DISCONNECTED'))){
          // The list shrinks on each attempt. Timeouts and permission failures never enter here.
          options=options.slice(1).filter(c=>visible(c)&&!blocked(c)&&withinWalk(c)&&
            !(otherRide&&c.order.some(a=>e.unusable?.includes(a.place))))
          if(!options.length)throw e
          const index=options.findIndex(c=>needs(c)<=budget.walk)
          if(index>0)options.unshift(...options.splice(index,1))
          continue
        }
        const limit=['TIME_LIMIT','WALK_LIMIT'].includes(e.code)
        if (!offset && !limit || offset && e.unusable.includes(draft.start)) throw e
        const failed=options.shift()
        const hint=c=>pairs(c).reduce((m,[a,b])=>m+(memo.get(sameKey(a,b))?.meters??pointDistanceMeters(points.get(a),points.get(b))),0)
        // Only the optional suggestions of a quick walk may be replaced.
        // No call is made here. Selection runs the same verification for every
        // missing directed segment, retaining the successful ones in memo.
        if (offset || failed.order.length>2) {
          const ctx=context()
          if (offset) ctx.points=ctx.points.filter(p=>!e.unusable.includes(p.id))
          try {
            const replacement=candidates({...ctx,twoStopFallback:failed.order.length>2})
              .filter(visible).map(c=>({...c,id:randomUUID()}))
            if (offset) options=replacement.map(c=>({...c,reason:'去掉端点偏移的看点，保留两处主题看点。选择后按原约束核验。'}))
            else if (replacement.length) {
              replacement.sort((a,b)=>b.reward-a.reward||hint(a)-hint(b))
              const short={...replacement[0],title:'两站漫步',reason:'原方案超出限制。保留两处主题看点，选择后按原约束核验。'}
              options=[short,...options].slice(0,3)
            }
          } catch (error) {
            if (!['INSUFFICIENT','NO_SOLUTION'].includes(error.code)) throw error
            if (offset) throw e
          }
        }
        if(limit && draft.maxWalk!=null && draft.maxWalk!==''){
          // Only confirmed, directed legs contribute to this lower bound.
          // A new pair with no measured legs is still unverified.
          options=options.filter(withinWalk)
          if(failed.order.length===2&&e.code==='WALK_LIMIT'){
            const rank=(a,b)=>b.reward-a.reward||hint(a)-hint(b)
            options.sort(rank)
            if(draft.theme==='market'){
              const setKey=c=>c.order.map(a=>a.place).sort().join('/')
              const seen=new Set([setKey(failed)])
              const pool=candidates({...context(),twoStopFallback:true,reconsider:true})
                .filter(c=>visible(c)&&withinWalk(c)).sort(rank)
              const picks=[]
              for(const c of pool){
                if(seen.has(setKey(c)))continue
                seen.add(setKey(c))
                picks.push({...c,id:randomUUID()})
                if(picks.length===2)break
              }
              if(!picks.length&&pool.length&&draft.endMode==='free'){
                // Reversing is meaningful only if the first leg changes. Never
                // present a reversal as a distinct pair of sights.
                picks.push({...pool[0],id:randomUUID(),title:'调整站序',reason:'保留原有两个看点，调换先后顺序后仍须逐段核验。'})
              }
              options=picks
            }
          }
        }
        conflict = offset ? {code:e.code,message:'原路线端点偏移超出 30 米，已排除相应看点。请选择其他方案重新核验。'} : e
        break
      }
    }
    options = options.filter(c => visible(c)&&(!previewable()||!blocked(c)&&withinWalk(c)))
    if (!options.length && conflict) throw conflict
    check(options.length,'LIMIT','步行余量不足以继续。',429)
    state = 'ready'
    const routes=options.map((c,i) => present(c,i === 0 && primary,conflict))
    // No credential here. This verified route is only a fallback for failed
    // trials, and still needs a fresh revision plus explicit confirmation.
    if(multi)selectedRoute=primary?{candidate:options[0],route:routes[0],summary:summaryOf(primary)}:null
    const skipped=quick&&cycling(travelMode())&&refusals.size>refusalsBefore?
      [...refusals.values()].slice(refusalsBefore):[]
    return {routes,...(quick&&preference?{searchUsage:{around:diyPages.length,remaining:budget.around}}:{}),
      ...(skipped.length?{rideFallback:skipped[0].message+(primary?'已跳过不可用路段，其他骑行路线已核验，请核对站序。':'已排除不可用路段，剩余路线仍待核验。')}:{}),
      ...(modern?{choices,activityChoices,activityGroups}:{})}
  }

  function revise({routeId,stops}) {
    check(quick,'MODE','智能行程请结束原清单后修改表单。',409)
    const before = options.find(c => c.id === routeId)
    check(before && Array.isArray(stops) && stops.length && stops.length <= before.order.length,
      'ROUTE','请保留至少一个原路线中的站点。')
    const order = stops.map((entry,i) => {
      check(only(entry,['index','stay']) && Number.isInteger(entry.index) &&
        entry.index > (i ? stops[i-1].index : -1) && entry.index < before.order.length,
        'ORDER','仅限按原顺序保留站点。')
      const a = before.order[entry.index]
      const stay = Object.hasOwn(entry,'stay') ? entry.stay :
        primary?.id === routeId ? primary.visits[entry.index].stay / 60 : a.stay
      check(Number.isInteger(stay) && stay >= 3 && stay <= 20, 'STAY','每站停留可选 3 至 20 分钟。')
      return {...a,stay}
    })
    check(order.reduce((n,a) => n + a.stay*60, 90+60*(draft.reserveMinutes??0)) < draft.minutes*60,
      'TIME_LIMIT','停留和预留时间已占满行程时长。',422)
    if(preference)checkDiy(order)
    check(serviceCandidate({...before,order}),'NO_TRANSIT','修改后缺少适合乘车的路段，请保留较远一站或改为步行。',422)
    const next = {...before,id:randomUUID(),order,revised:true,title:'调整后的漫步',reason:'保留所选站序和停留，待确认核验。'}
    enough('walk',needs(next))
    primary = null
    // The old grant was revoked. Keep the last verified in-memory candidate
    // for recovery only, until the edited station order passes verification.
    if(!multi)selectedRoute=null
    options = [next]
    return {routes:[present(next)]}
  }

  function checkChange(action,data){
    if(action==='select'){
      check(options?.some(c=>c.id===data.routeId),'STALE','所选路线已经失效。',409)
      return
    }
    const {routeId,activityId,placeId}=data
    const before=selectedRoute?.candidate
    check(modern&&before&&routeId===before.id,'STALE','请先核对当前已确认的路线。',409)
    if(activityId==='end'){
      check(draft.endMode==='nearby'&&before.stationId!==placeId&&before.endOptions?.some(p=>p.id===placeId),
        'MATCH','请从这条行程已核验的地铁站中选择。',422)
      return
    }
    const group=activityGroups.find(g=>g.key===activityId)
    const target=before.order.find(a=>a.id===activityId)
    check(target&&target.place!==placeId&&group?.options.some(p=>p.id===placeId&&p.admitted),
      'MATCH','请选择这个活动的其他有效候选。',422)
  }

  async function replace(data){
    checkChange('replace',data)
    const {activityId,placeId}=data
    const before=selectedRoute.candidate
    if(activityId==='end'){
      const candidate={...before,id:randomUUID(),stationId:placeId,reason:'已按选择更换地铁站并重新核验全程。'}
      const result=await select({},candidate)
      options=[candidate]
      return {...result,routes:[result.route]}
    }
    const order=before.order.map(a=>a.id===activityId?{...a,place:placeId}:a)
    // Keep the verified sequence and every other stop. Filter duplicate
    // venues, prices and hard time constraints before reserving a new leg.
    const sets=new Map(order.map(a=>[a.id,[points.get(a.place)]]))
    const locked={...draft,orderPolicy:'fixed',activities:order}
    combinations({...locked,activities:order.map(a=>({...a,required:true}))},points,sets)
    const candidate={...before,id:randomUUID(),order,title:'已更换的行程',reason:'已保留其他站点并重新核验行程。'}
    const ctx=context(candidate)
    candidates({...ctx,draft:{...ctx.draft,activities:order,orderPolicy:'fixed'}})
    if(draft.endMode==='nearby'){
      const previous=before.stationId
      await verifyNearby(candidate,'replace')
      if(order.at(-1).id!==activityId&&candidate.endOptions.some(p=>p.id===previous))candidate.stationId=previous
    }
    const error=blocked(candidate)
    if(error)throw error
    const result=await select({},candidate)
    options=[candidate]
    activityChoices={...activityChoices,[activityId]:placeId}
    return {...result,activityChoices,routes:[result.route]}
  }

  // A quota shortage affects verification, not the identity of a valid preview.
  // Confirm credentials are always issued by Hub for a single fresh revision.
  function summaryOf(result){
    return {depart:draft.depart,returned:stamp(result.finish),walkSeconds:result.walk,
      staySeconds:result.stay,waitSeconds:result.wait,meters:result.meters,slackSeconds:result.remaining}
  }
  function eligible(){
    options=options.filter(c=>!blocked(c)&&visible(c))
    const eligible=[],unavailable=[]
    for(const c of options){
      const walks=needs(c)
      if(walks<=budget.walk)eligible.push({id:c.id,walks})
      else unavailable.push({id:c.id,walks,verificationIssue:shortage(walks)})
    }
    return {eligible,...(previewable()?{unavailable}:{})}
  }
  async function select(data, resumed) {
    let candidate = resumed || options.find(c => c.id === data.routeId)
    check(candidate, 'STALE','所选路线已经失效。',409)
    check(resumed || data.confirmActivities === true, 'CONSENT','请先确认活动清单。',403)
    const excluded=new Set()
    let result, replacementError
    for(;;){
      try{ result=await verify(candidate,'select'); break }
      catch(e){
        // Only try other displayed, unedited quick rides. A provider outage,
        // quota refusal, ambiguous response or explicit edit is never retried.
        if(!quick||!multi||!cycling(travelMode())||candidate.revised||resumed||
          !replaceable(e))throw e
        excluded.add(candidate.id)
        options=options.filter(c=>!excluded.has(c.id)&&!blocked(c)&&
          (c.id===selectedRoute?.candidate.id||!c.order.some(a=>e.unusable?.includes(a.place))))
        const alternatives=options.filter(c=>!c.revised&&visible(c)&&withinWalk(c)&&needs(c)<=budget.walk)
        if(!alternatives.length)throw e
        replacementError??={code:e.code,message:e.message+' 已切换到其他可核验路线，请核对新站序后再确认。'}
        candidate=alternatives.find(c=>c.id!==selectedRoute?.candidate.id)??alternatives[0]
      }
    }
    if (result.recovery) return result
    const route = present(candidate,result)
    const summary=summaryOf(result)
    if(!continuation&&!multi){
      state = 'complete'
      release()
      return {route,summary}
    }
    for(const group of activityGroups){
      group.defaultId=candidate.order.find(a=>a.id===group.key)?.place??null
    }
    selectedRoute={candidate,route,summary}
    return {route,summary,choices,activityChoices,activityGroups,...(multi?eligible():{}),
      ...(replacementError?{replacementError}:{})}
  }

  // Hub owns consent, the server clock and the current grant. Never accept
  // route geometry, a replacement time or a set of stops from the client.
  function selectedAt(at) {
    check(!busy,'BUSY','当前清单正忙。',409)
    check(quick&&multi&&state==='ready'&&!pending&&selectedRoute?.route.checked&&
      options?.some(c=>c.id===selectedRoute.candidate.id),'STALE','请先核验当前路线。',409)
    const date=new Date(at+8*3600000)
    check(Number.isSafeInteger(at)&&Number.isFinite(date.getTime()),'TIME_FORMAT','无法核对当前出发时间。',422)
    const stamp=date.toISOString()
    check(stamp.slice(0,10)===draft.date,'DATE_PAST','出发日期已变化，请重新核对日期和开放时段。',422,{field:'date'})
    return {depart:stamp.slice(11,16),departSecond:date.getUTCSeconds()}
  }

  function confirmNow(at) {
    const {depart,departSecond}=selectedAt(at)
    const {candidate,route}=selectedRoute
    // A quick suggestion may already have been shortened during verification.
    // Freeze the displayed stays and the original stop identities for this check.
    const order=candidate.order.map((a,i)=>{
      const stop=route.stops[i]
      check(stop?.id===a.place&&stop.visit===a.visit,'STALE','路线站点已变化，请重新核验。',409)
      return {...a,stay:stop.stay}
    })
    const locked={...candidate,order}
    const ctx=context(locked,true)
    const legs=[]
    const params={...ctx,draft:{...draft,depart},departSecond,candidate:locked,legs,keepStays:true}
    try {
      for(const [i,leg] of route.legs.entries()){
        if(travelMode()!=='transit'||leg.accessOnly){legs.push(leg);continue}
        const prior=route.timeline[i].finish
        const query=serviceInstant(draft.date,prior)
        check(query.date===leg.serviceDate&&query.time===leg.serviceTime&&query.delay===leg.serviceDelay,
          'TRANSIT_REFRESH','请按当前时间重新核验乘车方案。',409)
        const departure=nextLegDeparture(params)
        // The preview starts 30–90 seconds ahead, then each timetable lookup
        // rounds up by at most 59 seconds. Account for the entire difference.
        const delay=prior+query.delay-departure
        check(delay>=0&&delay<=149,'TRANSIT_REFRESH','乘车时刻已变化，请按原站序重新核验公交地铁。',409)
        legs.push({...leg,serviceDelay:delay,seconds:leg.seconds-query.delay+delay})
      }
      const result=evaluate(params)
      check(result.feasible,'CONFLICT','路线存在未解决冲突。',422)
      return structuredClone({route:present(candidate,result),draft:{...input,depart}})
    }catch(e){
      if(e.code&&!e.status)e.status=422
      throw e
    }
  }

  // Recheck the same candidate with a fresh server-owned meter. An expired
  // timetable must never be refreshed as a side effect of confirmNow().
  async function refreshTransitNow(at,ctx={}) {
    selectedAt(at)
    check(travelMode()==='transit'&&typeof ctx.metered==='function'&&
      Number.isSafeInteger(ctx.remaining?.walk)&&ctx.remaining.walk>=0,
      'CONSENT','需要本次公交核验许可。',403)
    const {depart}=selectedAt(Math.ceil((at+30000)/60000)*60000)
    const old=draft
    const candidate=selectedRoute.candidate
    budget={walk:Math.min(left.walk,ctx.remaining.walk)}
    walkScope=left.walk<ctx.remaining.walk?'business':ctx.walkScope??'business'
    outsideRemaining={...ctx.outsideRemaining}
    metered=ctx.metered
    busy=true
    try {
      draft={...old,depart}
      const result=await verify(candidate,'select')
      const route=present(candidate,result),summary=summaryOf(result)
      const out=structuredClone({route,summary,...eligible(),draft:{...input,depart}})
      selectedRoute={candidate,route,summary}
      return out
    }catch(e){
      draft=old
      if(e.code&&!e.status)e.status=422
      throw e
    }finally{
      busy=false
      metered=budget=null
    }
  }

  async function handle(action,payload,context = {}) {
    check(!busy, 'BUSY','当前清单正忙。',409)
    check(Object.hasOwn(fields,action) && typeof context.metered === 'function','INPUT','无效的操作或计量器。')
    const expected = {replace:'ready',turn:'draft',resolve:'draft',plan:'matched',select:'ready','route-revision':'ready'}
    multi=context.multi===true
    continuation=!quick&&context.continuation===true
    const edit=continuation&&['ready','matched'].includes(state)&&['turn','resolve','plan'].includes(action)||
      quick&&multi&&preference&&context.preference&&state==='ready'&&action==='resolve'
    check(expected[action] === state||edit, 'STALE','此清单已变更或失效。',409)
    const resume = pending
    if (resume) {
      check(action === resume.action && only(payload,['retry']) && payload.retry === true,
        'STALE','只能明确续算原清单。',409)
    } else check(only(payload,fields[action]), 'INPUT','操作包含不允许的字段。')
    budget = Object.fromEntries(Object.keys(left).map(k => [k,Math.min(left[k],context.remaining?.[k] ?? Infinity)]))
    resourceScopes=Object.fromEntries(['text','around'].map(k=>[k,
      left[k]<(context.remaining?.[k]??Infinity)?'business':context.resourceScopes?.[k]??'business']))
    outsideRemaining={...context.outsideRemaining}
    walkScope=left.walk<(context.remaining?.walk??Infinity)?'business':context.walkScope??'business'
    if (resume) {
      if(!continuation||!['text','around'].includes(resume.kind))enough(resume.kind,resume.remaining)
      retried = true
      pending = null
    }
    metered = context.metered
    dispatched = false
    busy = true
    try {
      if(!resume&&edit){
        // The host revokes any grant before editing. A stale route must
        // remain unavailable even when a replacement fails validation.
        selectedRoute=null
        state=expected[action]
        primary=options=search=null
        if(action!=='plan'){
          choices={}
          activityChoices={}
          activityGroups=[]
          groups=[]
        }
      }
      const data = structuredClone(payload)
      if (Object.hasOwn(data,'draft')) data.draft = normalizeDraft(data.draft)
      let out
      switch (action) {
        case 'turn': out = await turn(data); break
        case 'resolve':
          if(!resume)preference=structuredClone(context.preference??null)
          out = await resolve(data,context.resolveStartRef); break
        case 'plan': out = await plan(data,resume?.comparison,context.supplement); break
        case 'route-revision': out = revise(data); break
        case 'replace': out=await replace(data); break
        case 'select': out = await select(data,resume?.target); break
      }
      return structuredClone(out)
    } catch (e) {
      if(multi&&quick&&preference&&action==='plan'&&['INSUFFICIENT','NO_SOLUTION','NO_TRANSIT'].includes(e.code)){
        const canRestart=budget.around===0&&outsideRemaining.text>0&&outsideRemaining.around>0&&outsideRemaining.walk>=2
        const message=e.message+(budget.around===0?
          !supplementScope&&outsideRemaining.around>0&&diyPages.length===3&&input.start!=='本次定位'?
            ' 修改本次必选后先复用候选，仍不足时最多自动补查两次。':
            ' 本次可用检索已用完，可调整必选并复用已有地点。':'')
        const issue={code:e.code,message,field:'preference',canRestart,fixes:['调整本次必选兴趣，或更换起点后重新规划。']}
        state='draft'
        selectedRoute=primary=options=null
        return {groups,adjustment:{action:'resolve',code:e.code,message,issue},issues:[issue],searchUsage:{around:diyPages.length,remaining:budget.around}}
      }
      if(previewable()&&!selectedRoute&&action==='select'&&e.code==='LIMIT'){
        return {routes:options.map(c=>present(c)),selectionFailed:{code:e.code,message:e.message}}
      }
      if(multi&&quick&&!selectedRoute&&action==='select'&&replaceable(e)){
        // No eligible automatic fallback. Keep only valid previews.
        const failed=resume?.target?.id??payload.routeId
        const others=options.filter(c=>c.id!==failed&&!blocked(c))
        if(others.length){
          options=others
          return {routes:options.map(c=>present(c)),selectionFailed:{code:e.code,
            message:adjustmentMessage(e,input)+' 已排除这条路线，请核对其他待核验方案。'}}
        }
      }
      if((continuation||multi)&&selectedRoute&&['select','replace'].includes(action)&&
          (adjustable(e)||['LIVE_UNKNOWN','MOCK_TIMEOUT','LIVE_LIMIT','LIVE_DISABLED','LIVE_REJECTED','CONFLICT','LEG'].includes(e.code))){
        if(multi&&action==='select'&&payload.routeId!==selectedRoute.candidate.id&&!(quick&&e.code==='LIMIT'))options=options.filter(c=>c.id!==payload.routeId)
        if(multi&&!options.some(c=>c.id===selectedRoute.candidate.id))options=[selectedRoute.candidate]
        const {route,summary}=selectedRoute
        const msg=quick&&e.code==='LIMIT'?e.message:e.unknown||e.code==='MOCK_TIMEOUT'?'网络中断，本次结果未知，未自动重发。':adjustmentMessage(e,input)
        const message=msg+' 已保留原核验方案。'
        const issue=issueFor({...e,...placeField(payload.activityId),message},input)
        return structuredClone({route,summary,choices,activityChoices,activityGroups,issues:[issue],
          ...(multi?eligible():{}),replacementError:{code:e.code,message,issue}})
      }
      if(continuation&&['resolve','plan','select'].includes(action)&&adjustable(e)){
        const resolved=action!=='resolve'
        state=resolved?'matched':'draft'
        const adjustment={code:e.code,message:adjustmentMessage(e,input),action:resolved?'plan':'resolve'}
        if(search?.baseFailure)adjustment.message=search.baseFailure.message+' 已改查起终点周边。'+adjustment.message
        adjustment.issue=issueFor({...e,message:adjustment.message},input)
        primary=options=search=null
        return structuredClone({adjustment,issues:[adjustment.issue],groups:groups??[],choices,activityChoices,activityGroups})
      }
      if ((resume || action === 'select' || action === 'plan' || action === 'resolve' && dispatched) &&
          !['STALE','CONSENT','MATCH','DUPLICATE_PLACE'].includes(e.code)) {
        state = 'failed'
        release()
      }
      if (e.code && !e.status) e.status = 422
      throw e
    } finally {
      busy = false
      metered = budget = null
    }
  }
  async function handleItinerary(action,payload,context){
    try{return await handle(action,payload,context)}
    catch(e){
      e.issue=issueFor(e,payload?.draft??input)
      e.issues=[e.issue]
      throw e
    }
  }
  return Object.freeze({handle:quick?handle:handleItinerary,checkChange,confirmNow,refreshTransitNow,confirmedGuides})
}
