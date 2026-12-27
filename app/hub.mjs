// All effects here go through the local Store. Engines and issued locations are memory-only.
import { randomUUID } from 'node:crypto'
import { config,assertOffline } from './config.mjs'
import {profiles} from './recommendations.mjs'
import { createEngine } from './planning/engine.mjs'
import {createDiscovery,createPublishedDiscovery} from './discovery/runtime.mjs'
import {continuous} from '../public/policy.mjs'
import {canonical} from './db/memory.mjs'
import {isLocal as localGrant} from './ops/scope.mjs'
import { newRequirements } from './planning/diy-search.mjs'
import {normalizeDraft} from './planning/validate.mjs'
import { issueFor } from './planning/recovery.mjs'
import {fixForWalk,stopGuide,rerouteForWalk} from './guide-fix.mjs'
import {Journeys} from './journeys.mjs'
import {bindings} from './bindings.mjs'
import {validateBrowserLocation,validateLocation} from './geo/location.mjs'
import { convertMock } from './geo/convert.mjs'
import { createMockMapGate } from './geo/map.mjs'

const uuid = v => typeof v==='string'&&/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(v)
export function fail(code,message,status=409){throw Object.assign(new Error(message),{code,status})}
function requireThat(ok,code,message,status){if(!ok)fail(code,message,status)}
const only=(data,names)=>requireThat(data&&typeof data==='object'&&!Array.isArray(data)&&Object.keys(data).every(k=>names.includes(k)),'INPUT','请求中存在未允许的字段。',400)
export function reusableDiy(before,payload){
  return !!(before?.preference&&payload.preference&&!before.located&&!payload.startRef&&before.draft&&payload.draft&&
    ['start','minutes','date','transport'].every(key=>before.draft[key]===payload.draft[key]))
}
export function tripPreference(mode,profile,keys){
  if(keys===undefined)return profile
  requireThat(mode==='quick'&&profile&&Array.isArray(keys)&&keys.length>0&&keys.length<=profile.criteria.length&&
    new Set(keys).size===keys.length&&keys.every(key=>profile.criteria.some(c=>c.key===key)),
    'PREFERENCE','请从已选兴趣中至少选择一项本次必选。',422)
  return {...profile,requiredKeys:[...keys]}
}
const actions={
  turn:['draft','text','useLLM','shareCategories'],resolve:['draft','startRef','retry','requestId','requestVersion','preference','requiredKeys','startNow'],plan:['choices','activityChoices','retry'],
  replace:['routeId','activityId','placeId'],select:['routeId','confirmActivities','retry','refreshTransit'],'route-revision':['routeId','stops'],
  'location/renew':['consent'],'location/reserve':['consent'],'location/resolve':['location','reviewed','ticket','consent'],confirm:['confirmId','save'],discard:[],
  'map/issue':['consent','continuous'],'map/renew':[],'map/redeem':['ticket'],'map/resource':['proof','resource'],'map/revoke':[]
}
const modes=['quick','itinerary']
const cap=(usage,kind)=>Math.min(...Object.values(usage).map(x=>Math.max(0,(x.limits[kind]??0)-(x.used[kind]??0))))
function success(obj){
  if(!obj?.ok)throw Object.assign(new Error(obj?.message||'操作未通过。'),{code:obj?.code||'INPUT',status:obj?.status||422,unknown:obj?.unknown===true})
  return obj
}
function checkAllowance(usage,keys,includeBusiness=true){
  for(const scope of ['project','user','session',...(includeBusiness?['business']:[])]){
    for(const key of keys){
      if(usage[scope].used[key]<usage[scope].limits[key])continue
      if(scope==='business')fail('LOCATION_RENEW','本单已使用定位。可明确重新定位并更换单号，或继续手输。',409)
      const who={project:'项目',user:'使用者',session:'会话'}[scope]
      fail('LIMIT',who+'的'+(key==='location'?'定位':'转换')+'次数已用完，请手动输入起点。',429)
    }
  }
}
function scope(ctx,ref){return {userId:ctx.uid,sessionId:ctx.sid,bid:ref.bid,revision:ref.revision}}

export class Hub{
  #engines=new Map()
  #busy=new Set()
  #clock
  constructor(store,{clock=Date.now,live=null,multi=false}={}){
    this.multi=multi
    assertOffline()
    this.store=store;this.#clock=clock;this.gateway=bindings(live,clock)
    if(live&&localGrant(live.policy))this.discovery=createDiscovery(live.policy.audience,()=>this.gateway.capability().enabled)
    else if(continuous(live?.policy))this.discovery=createPublishedDiscovery()
    this.journeys=new Journeys(store,clock,this.gateway.capability)
  }
  get capabilities(){return this.gateway.capability()}
  #attach(ctx,ref,fault,preview=false){
    const b={uid:ctx.uid,sid:ctx.sid,expires:ref.expires,previewRevision:preview?ref.revision:null,stage:'edit',fault,recovery:null}
    if(this.gateway.real)Object.assign(b,this.gateway.providers((kind,transport='walk')=>!!b.dispatch&&b.dispatch.kind===kind&&
      (kind!=='walk'||(b.dispatch.transport??'walk')===transport),ref.mode))
    b.engine=createEngine({mode:ref.mode,discovery:this.discovery,fault,now:this.#clock,observeIntent:this.gateway.observeIntent,observePlace:this.gateway.observePlace,weights:this.store.profile(ctx).weights,provider:b.provider})
    this.#engines.set(ref.bid,b)
    return {ref,usage:this.store.usage(ctx,ref.bid)}
  }
  #release(bid){
    const b=this.#engines.get(bid)
    if(b){stopGuide(b);b.gate?.stop();b.provider?.stop();b.position=null;b.ticket=null;b.route=null;this.#engines.delete(bid)}
  }
  sweep(){
    this.journeys.sweep()
    for(const [bid,b] of this.#engines){
      if(!this.#busy.has(b.sid)&&b.expires<=this.#clock())this.#release(bid)
      else if(b.position?.expiresAtMs<=this.#clock())b.position=null
    }
  }
  dropSession(sid){
    for(const [bid,b] of this.#engines)if(b.sid===sid)this.#release(bid)
    this.journeys.drop({sid})
  }
  close(){this.discovery?.close();this.journeys.close();for(const bid of this.#engines.keys())this.#release(bid)}
  #modelCapability(b,ref,usage){
    const current=this.capabilities
    if(!current.model)return current
    let state='available'
    if(b?.modelHeld)state='held'
    else if(['project','user','session'].some(k=>usage[k]?.used.llm>=usage[k]?.limits.llm))state='limit'
    else if(b&&ref?.mode==='itinerary'&&usage.business?.used.llm>=usage.business?.limits.llm)state='business_limit'
    return {...current,modelState:state,model:state==='available'}
  }
  state(ctx){
    const store=this.store,ref=store.latest(ctx)
    const b=ref&&this.#engines.get(ref.bid)
    const usage=store.usage(ctx,ref?.bid)
    let resume=b?.recovery??null
    if(resume&&ref.mode==='quick'&&b.sid===ctx.sid&&b.uid===ctx.uid&&b.expires>this.#clock()&&
       b.snapshot?.draft?.mode==='quick'&&!b.snapshot.located){
      const p=b.preference
      resume={...resume,located:false,startNow:b.startNow===true,quickDraft:structuredClone(b.snapshot.draft),
        choice:p?{id:p.id,version:p.version,...(p.requiredKeys?{requiredKeys:[...p.requiredKeys]}:{})}:null}
    }else if(resume&&ref.mode==='quick')resume={...resume,located:!!b.snapshot?.located,canRetry:false}
    let planningDraft=null
    if(this.capabilities.continuous&&b?.snapshot?.draft&&!b.snapshot.located&&b.sid===ctx.sid&&b.uid===ctx.uid){
      try{planningDraft=canonical(b.snapshot.draft)}catch(e){if(e.code!=='REQUEST')throw e}
    }
    const choice=planningDraft&&b.preference
    const planningChoice=choice?{id:choice.id,version:choice.version,...(choice.requiredKeys?{requiredKeys:choice.requiredKeys}:{})}:null
    return {...(this.capabilities.continuous?{planningDraft,planningChoice,planningStartNow:!!planningDraft&&b.startNow===true}:{}),
      ...(this.gateway.h5&&ref&&b?.previewRevision===ref.revision&&b.stage==='edit'&&!resume&&
        !planningDraft?{previewOnly:true}:{}),
      ...(this.multi?{diy:profiles(store,ctx,'list',{})}:{}),actor:ctx.uid.slice(0,8),expiresAt:ctx.expiresAt,ref:ref||null,
      ...(ctx.audience==='tech'?{}:{memory:store.memory(ctx)}),
      usage,history:this.journeys.history(ctx),simulated:!this.gateway.real,journey:this.journeys.current(ctx),capabilities:this.#modelCapability(b,ref,usage),
      editable:b?.stage==='edit'&&!b.recovery,resume,mode:this.gateway.real?'amap_live':config.engine,profile:store.profile(ctx)}
  }
  mapScope(ctx,bid){
    const b=this.#engines.get(bid)
    requireThat(b?.sid===ctx.sid&&b.uid===ctx.uid&&b.expires>this.#clock(),'EXPIRED','地图已过期。',410)
    return b.tripId?this.store.walkMapRef(ctx,bid,b.tripId):this.store.current(ctx,bid)
  }
  #forTrip(ctx,tripId){
    for(const [bid,b] of this.#engines)
      if(b.tripId&&b.tripId===tripId&&b.sid===ctx.sid&&b.uid===ctx.uid)return {bid,b}
    fail('EXPIRED','本次行程不可用。',410)
  }
  async run(ctx,action,data={},disconnect){
    const s=this.store
    requireThat(!this.#busy.has(ctx.sid),'BUSY','此会话已有操作正在执行。请稍候。',429)
    if(['guide/reroute','guide/convert','guide/status'].includes(action))
      requireThat((this.#forTrip(ctx,data.tripId).b.transport??'walk')==='walk','TRANSPORT','仅步行支持此项引导。',403)
    if(action==='guide/stop'){
      only(data,['tripId','version','station'])
      requireThat(this.gateway.h5&&ctx.audience==='live','LIVE_DISABLED','位置引导未启用。',403)
      const {bid,b}=this.#forTrip(ctx,data.tripId)
      const ref=s.walkMapRef(ctx,bid,b.tripId)
      requireThat(ref.version===data.version&&ref.station===data.station,'STALE','站序已改变。',409)
      stopGuide(b)
      return {stopped:true}
    }
    if(action==='guide/reroute'){
      only(data,['tripId','version','station','op','consent','capturedAtMs'])
      requireThat(this.gateway.h5&&this.capabilities.guide&&uuid(data.op),'LIVE_DISABLED','步行引导未获准。',403)
      const {bid,b}=this.#forTrip(ctx,data.tripId)
      const current=this.journeys.current(ctx)
      const target=current?.tripId===data.tripId&&current.route?.timeline[data.station]
      return rerouteForWalk({store:s,gateway:this.gateway,ctx,entry:b,bid,now:this.#clock,data,disconnect,target})
    }
    if(action==='guide/status'){
      only(data,['tripId','version','station'])
      requireThat(this.gateway.h5&&ctx.audience==='live'&&this.capabilities.guide,'LIVE_DISABLED','引导授权已关闭。',403)
      const {bid,b}=this.#forTrip(ctx,data.tripId)
      const r=s.walkMapRef(ctx,bid,b.tripId)
      requireThat(r.version===data.version&&r.station===data.station&&r.walkState==='WALKING'&&b.verified,'STALE','行程或授权已变更。',409)
      return {enabled:true}
    }
    if(action==='guide/convert'){
      only(data,['tripId','version','station','op','consent','location'])
      requireThat(this.gateway.h5&&this.capabilities.guide&&uuid(data.op),'LIVE_DISABLED','本次未开放前台位置转换。',403)
      const {bid,b}=this.#forTrip(ctx,data.tripId)
      return fixForWalk({store:s,gateway:this.gateway,ctx,entry:b,bid,now:this.#clock,data,disconnect})
    }
    this.#busy.add(ctx.sid)
    try{
      this.sweep()
      requireThat((ctx.audience==='live')===this.gateway.real,'AUDIENCE','请使用对应的会话。',403)
      if(this.gateway.real&&!this.capabilities.enabled){
        this.journeys.drop(ctx)
        for(const [bid,b] of this.#engines)if(b.sid===ctx.sid)this.#release(bid)
        requireThat(['state','logout','erase','trips/list','trips/delete','memory/disable','requests/delete','requests/cancel','receipt','walk/current','walk/cancel','walk/early','discard','feedback-state','feedback','route-feedback'].includes(action),'LIVE_STOP','真实授权已停止。请结束本次行程。',403)
      }
      if(action.startsWith('walk/')){
        const out=this.journeys.handle(ctx,action.slice(5),data)
        const j=out.journey
        if(this.gateway.h5&&j&&action!=='walk/current'){
          for(const [bid,b] of this.#engines)if(b.tripId===j.tripId&&b.sid===ctx.sid){
            if(!j.route)this.#release(bid)
            else stopGuide(b)
          }
        }
        return out
      }
      if(action.startsWith('map/')&&data.tripId){
        requireThat(this.gateway.h5&&this.capabilities.walkMap&&Object.hasOwn(actions,action)&&action!=='map/resource',
          'MAP_DISABLED','行程底图暂未开放。',403)
        only(data,['tripId','version','station','op',...actions[action]])
        const {tripId,version,station,op,...payload}=data
        const {bid,b}=this.#forTrip(ctx,tripId)
        const ref=this.mapScope(ctx,bid)
        requireThat(b.verified&&uuid(op)&&ref.version===version&&ref.station===station,'STALE','站序或单据已变化。',409)
        return await this.#map(ctx,b,ref,action,op,payload)
      }
      if(this.multi&&action.startsWith('preferences/'))return profiles(s,ctx,action.slice(12),data)
      if(action==='state'){only(data,[]);return this.state(ctx)}
      if(action==='memory/enable'||action==='memory/disable'){
        const result=s.retention(ctx,action==='memory/enable',data)
        this.journeys.retention(ctx,result.memory.expiresAt)
        return result
      }
      if(['requests/save','requests/delete','requests/cancel','requests/restore'].includes(action))
        return s.requests(ctx,action.slice(9),data)
      if(action==='logout'||action==='erase'){
        only(data,action==='erase'?['confirmation']:[])
        if(action==='erase')requireThat(data.confirmation==='ERASE_MY_TEST_DATA','CONSENT','需要明确确认删除本人的演示数据。',400)
        if(action==='erase')s.erase(ctx);else s.logout(ctx)
        for(const [bid,b] of this.#engines)if(b.sid===ctx.sid||action==='erase'&&b.uid===ctx.uid)this.#release(bid)
        this.journeys.drop(ctx,action==='erase')
        return {closed:true,erased:action==='erase'}
      }
      if(action==='trips/list'){
        only(data,[])
        return {trips:this.journeys.trips(ctx),...(ctx.audience==='tech'?{}:{memory:s.memory(ctx)}),journey:this.journeys.current(ctx)}
      }
      if(action==='trips/delete'){
        only(data,['tripId','confirmation'])
        requireThat(data.confirmation==='DELETE_TRIP'&&uuid(data.tripId),'CONSENT','请确认删除所选行程。',400)
        requireThat(!s.latest(ctx),'ACTIVE','请先保存或放弃当前规划。')
        this.journeys.forget(ctx,data.tripId)
        return {deleted:true}
      }
      if(action==='feedback-state'){
        only(data,['tripId'])
        return s.feedbackState(ctx,data.tripId)
      }
      if(action==='route-feedback'){
        only(data,['tripId','revision','stars','paceFeel','tooMuchBacktrack','stay','withdraw'])
        return s.routeFeedback(ctx,data)
      }
      if(action==='preferences'||action==='feedback'){
        requireThat(!s.latest(ctx),'ACTIVE','请先保存或作废当前单，再更新偏好。')
        if(action==='preferences'){
          only(data,['version','enabled','settings'])
          return s.preferences(ctx,data)
        }
        only(data,['tripId','version','ratings','withdraw'])
        return s.feedback(ctx,data)
      }
      if(action==='receipt'){
        only(data,['bid'])
        requireThat(uuid(data.bid),'BID','回执编号无效。',400)
        const receipt=s.receipt(ctx,data.bid)
        requireThat(receipt,'NO_RECEIPT','没有已确认的回执。请核对本单状态。',409)
        return {receipt}
      }
      if(action==='new'){
        only(data,['mode','op','fault','preview'])
        requireThat(!Object.hasOwn(data,'preview')||data.preview===true&&this.gateway.h5&&this.capabilities.mapPreview,
          'INPUT','当前入口不能预览地图。',400)
        const {mode,op,fault=''}=data
        requireThat(modes.includes(mode)&&uuid(op)&&config.faults.includes(fault),'INPUT','请选择模式与有效的模拟情景。',400)
        requireThat(!fault||ctx.audience==='tech','FAULT','此入口不可使用故障注入。',403)
        this.journeys.guard(ctx)
        const ref=s.begin(ctx,{mode,op})
        return this.#attach(ctx,ref,fault,data.preview)
      }
      requireThat(Object.hasOwn(actions,action),'NOT_FOUND','此操作不可用。',404)
      only(data,['bid','mode','op','revision',...actions[action]])
      const {bid,mode,revision,op,...payload}=data
      requireThat(uuid(bid)&&uuid(revision)&&uuid(op)&&modes.includes(mode),'REF','缺少有效的操作号或单据引用。',400)
      const ref=s.current(ctx,bid)
      requireThat(ref.revision===revision&&ref.mode===mode,'STALE','版本已改变，请刷新状态。')
      if(action==='discard'){
        const ended=s.transition(ctx,{bid,revision,op},'REVOKED')
        this.#release(bid)
        return {ref:ended,invalidated:true}
      }
      const b=this.#engines.get(bid)
      requireThat(b?.sid===ctx.sid&&b.uid===ctx.uid&&ref.expires>this.#clock(),'EXPIRED','单据已结束。请核对回执或新建。',410)
      requireThat(!b.tripId,'LOCKED','请使用已确认行程操作。',409)
      if(action==='location/renew'){
        requireThat(payload.consent===true&&b.stage==='edit'&&!b.recovery,'CONSENT','请确认放弃旧位置后重新定位。',409)
        checkAllowance(s.usage(ctx,bid),['location','coord_convert'],false)
        const next=s.renew(ctx,{bid,revision,op})
        this.#release(bid)
        return this.#attach(ctx,next,'')
      }
      if(action==='confirm'){
        requireThat(b.stage==='verified'&&ref.state==='GRANTED'&&payload.save===true&&uuid(payload.confirmId),'CONFIRM','仅允许明确保存已核验的本单。')
        let route=b.route,snapshot=b.snapshot
        if(this.multi&&this.gateway.real){
          const at=this.#clock(),until=Math.min(ctx.expiresAt,this.capabilities.until,ref.expires)
          requireThat(at<until,'EXPIRED','本次规划已到期。',410)
          if(b.startNow===true){
            requireThat(mode==='quick'&&!b.request&&snapshot.draft.mode==='quick','CONFIRM','请核对原出发条件。')
            const fresh=b.engine.confirmNow(at)
            requireThat(fresh.route.id===route.id&&fresh.route.stops.length===route.stops.length&&
              fresh.route.stops.every((s,i)=>s.id===route.stops[i].id&&s.stay===route.stops[i].stay&&s.visit===route.stops[i].visit),
              'STALE','路线或停留已改变，请重新核对。')
            route=fresh.route
            snapshot={...snapshot,draft:{...snapshot.draft,date:fresh.draft.date,depart:fresh.draft.depart}}
          }else{
            const start=snapshot?.draft,when=Date.parse(start?.date+'T'+start?.depart+':00+08:00')
            requireThat(when>at&&when<Math.min(ctx.expiresAt,this.capabilities.until),'DATE_PAST','请核对出发时间，调整后再确认。',422)
          }
        }
        const allowDemoRecap=this.gateway.real===false&&!b.usedLocation
        const result=this.journeys.confirm(ctx,{bid,revision,op,confirmId:payload.confirmId,save:true,request:b.request,snapshot,startNow:b.startNow},route,allowDemoRecap,b.engine.confirmedGuides)
        if(this.gateway.h5){
          // Drop transient planning data. Only a specifically consented lease can follow the walk.
          b.provider?.stop()
          if(!b.continuous||!this.capabilities.walkMap){b.gate?.stop();b.gate=null}
          Object.assign(b,{transport:route.transport??'walk',guideSeconds:route.total,tripId:result.receipt.tripId,expires:result.journey.expiresAt,verified:true,mode})
          for(const key of ['route','engine','provider','position','convert','ticket','request','snapshot','preference','dispatch','recovery'])delete b[key]
        }else this.#release(bid)
        return result
      }
      if(action.startsWith('map/'))return await this.#map(ctx,b,ref,action,op,payload)
      return await this.#handle(ctx,b,ref,op,action,payload)
    }catch(e){
      if(data?.mode==='itinerary'&&['resolve','turn','plan','replace','select'].includes(action)&&!e.issue){
        e.issue=issueFor(e,data.draft)
        e.issues=[e.issue]
      }
      throw e
    }finally{this.#busy.delete(ctx.sid)}
  }

  async proxy(ctx,bid,request){
    const b=this.#engines.get(bid)
    requireThat(ctx.audience==='live'&&b?.sid===ctx.sid&&b.uid===ctx.uid&&b.gate&&this.capabilities.map,'MAP_GATE','地图实例无效。',403)
    const ref=this.mapScope(ctx,bid),op=randomUUID()
    requireThat((ref.state==='GRANTED'||this.capabilities.mapPreview&&['DRAFT','READY'].includes(ref.state)||b.tripId&&this.capabilities.walkMap&&ref.state==='CONFIRMED')&&ref.expires>this.#clock(),'MAP_GATE','图层已失效。',410)
    if(b.tripId)this.store.walkMapOp(ctx,{bid,tripId:b.tripId,revision:ref.revision,op})
    else this.store.register(ctx,{bid,revision:ref.revision,op})
    return b.gate.proxy(scope(ctx,ref),request,op)
  }
  async #map(ctx,b,ref,action,op,payload){
    const s=this.store, {bid,revision}=ref
    const identity=scope(ctx,ref)
    requireThat(['DRAFT','READY','GRANTED'].includes(ref.state)||b.tripId&&ref.state==='CONFIRMED','MAP_STATE','当前阶段不可操作地图。')
    if(b.tripId)s.walkMapOp(ctx,{bid,revision,op,tripId:b.tripId})
    else s.register(ctx,{bid,revision,op})
    if(this.gateway.real){
      requireThat(this.capabilities.map&&(b.tripId?this.capabilities.walkMap&&b.verified:ref.state==='GRANTED'&&b.route?.validation==='amap_checked'||this.capabilities.mapPreview&&['DRAFT','READY'].includes(ref.state)),'MAP_DISABLED','真实地图未授权或路线尚未核验。',403)
      if(action==='map/issue')requireThat(payload.consent===true,'CONSENT','请明确同意本次展示地图。',403)
      if(action==='map/revoke'){b.gate?.stop();b.gate=null;return {ok:true,revoked:true}}
      if(action==='map/renew'){
        requireThat((b.tripId||this.capabilities.mapPreview)&&b.continuous&&b.gate&&this.capabilities.walkMap,'MAP_GATE','请重新选择打开底图。',403)
        const usage=s.usage(ctx,bid)
        requireThat(cap(usage,'map_proxy')>0,'LIVE_LIMIT','本次地图额度不足。',429)
        const result=b.gate.renew(identity,ref.expires)
        return {ok:true,expiresAtMs:result.expiresAtMs,tripId:b.tripId}
      }
      if(!b.gate){
        const reserve=({scope:sc,op,kind})=>{
          requireThat(sc?.revision===this.mapScope(ctx,bid).revision&&sc.bid===bid&&sc.sessionId===ctx.sid&&kind.startsWith('map_'),'MAP_SCOPE','地图授权不匹配。',403)
          const dispatch=b.tripId?s.walkMapOp(ctx,{bid,revision:sc.revision,op,kind,tripId:b.tripId}):s.reserve(ctx,{bid,revision:sc.revision,op,kind,index:1})
          let permit=false
          try{permit=this.gateway.permit(kind,dispatch,ctx)}finally{if(!permit)s.settle(ctx,dispatch,'failed')}
          requireThat(permit,'MAP_LIMIT','未获本次地图许可。',403)
          return dispatch
        }
        b.gate=this.gateway.map(reserve,(id,result)=>{try{if(this.gateway.h5)this.gateway.finish?.(id,result)}finally{s.settle(ctx,id,result)}})
      }
      if(action==='map/issue'){
        const issued=success(await b.gate.issue(identity,op))
        b.continuous=payload.continuous===true&&this.capabilities.walkMap===true
        return issued
      }
      if(action==='map/redeem'){
        const result=success(await b.gate.redeem(identity,payload.ticket,op,ref.expires))
        if(this.gateway.h5)Object.assign(result.mapConfig,{walk:b.tripId,continuous:b.continuous})
        return result
      }
      fail('MAP_ROUTE','真实地图资源必须使用指定通道。',403)
    }
    if(!b.gate){
      b.gate=createMockMapGate({enabled:true,now:this.#clock,reserve:ticket=>{
        const {kind,op}=ticket,active=b.mapOp
        if(op!==active?.op||ticket.scope.revision!==active.revision)return false
        const id=s.reserve(active.ctx,{bid,revision:active.revision,op,kind,index:1})
        s.settle(active.ctx,id,'ok')
        return true
      }})
    }
    b.mapOp={ctx,op,revision}
    try{
      let result
      switch(action){
        case 'map/issue':result=b.gate.issue(identity,op);break
        case 'map/redeem':result=b.gate.redeem(identity,payload.ticket);break
        case 'map/resource':result=b.gate.resource(identity,payload.proof,op,payload.resource);break
        case 'map/revoke':b.gate.revoke(identity);result={ok:true,revoked:true};break
      }
      return {...success(result),usage:s.usage(ctx,bid)}
    }finally{b.mapOp=null}
  }

  async #handle(ctx,b,old,op,action,payload){
    const s=this.store,{revision,mode}=old
    let bid=old.bid
    const retry=payload.retry===true
    // A rejected revision (including duplicate op) must leave the previous
    // grant, request binding and active preference together.
    const pending=action==='resolve'&&!retry?{request:null,preference:null,startNow:false}:null
    const refreshTransit=action==='select'&&payload.refreshTransit===true
    const reuse=!!(pending&&mode==='quick'&&this.multi&&b.preference&&reusableDiy(b.snapshot,payload)&&['ready','verified','edit'].includes(b.stage))
    if(retry){
      only(payload,['retry'])
      requireThat(b.recovery?.canRetry&&b.recovery.action===action,'RETRY','本单没有该项续算资格。')
      if(mode==='quick'&&b.preference)s.preference(ctx,{id:b.preference.id,version:b.preference.version})
    }else{
      requireThat(!b.recovery,'PAUSED','请明确续算或作废后重新规划。')
      const stage={replace:'verified',turn:'edit',resolve:'edit',plan:'matched',select:'ready','location/resolve':'edit','location/reserve':'edit','route-revision':'ready'}
      const revise=mode==='itinerary'&&(['turn','resolve','plan'].includes(action)&&['matched','ready','verified'].includes(b.stage)||action==='select'&&b.stage==='verified')||this.multi&&mode==='quick'&&['select','route-revision'].includes(action)&&b.stage==='verified'
      requireThat(stage[action]===b.stage||revise||reuse,'STEP','操作与当前阶段不一致。')
      if(action==='turn'){
        requireThat(mode==='itinerary','MODE','请切换到智能行程。',400)
        requireThat(payload.useLLM===true,'MODEL_CONSENT','请勾选同意本轮发送，再整理行程。',403)
        const {modelState}=this.#modelCapability(b,old,s.usage(ctx,bid))
        if(modelState==='held')fail('MODEL_PAUSED','上次模型调用结果或用量待核对，已暂停发送。可继续填写表单。',403)
        if(modelState==='disabled')fail('MODEL_DISABLED','模型服务暂未获授权，未发送。可继续填写表单。',403)
        if(modelState==='limit'||modelState==='business_limit')fail('MODEL_LIMIT',
          (modelState==='business_limit'?'本单整理次数已用完。':'本次可用的模型额度已用完。')+'未发送，请继续填写表单。',429)
        requireThat(!b.ticket&&!b.position,'START_REF','已确认定位后请直接匹配，不再发送对话。')
      }
      if(action==='resolve'){
        const {requestId,requestVersion,preference}=payload
        if(Object.hasOwn(payload,'startNow')){
          requireThat(payload.startNow===true&&mode==='quick'&&this.multi&&this.gateway.real&&
            requestId===undefined&&requestVersion===undefined,'INPUT','仅新建城市探索可选择现在出发。',400)
          pending.startNow=true
          delete payload.startNow
        }
        if(preference!==undefined)requireThat(this.multi&&preference&&uuid(preference.id)&&Number.isSafeInteger(preference.version)&&Object.keys(preference).length===2,'INPUT','请重新选择偏好方案。')
        const chosen=preference?s.preference(ctx,preference):null
        delete payload.preference
        if(requestId!==undefined||requestVersion!==undefined){
          requireThat(!payload.startRef,'REQUEST_CHANGED','使用定位请另作新规划。')
          pending.request=s.matchRequest(ctx,{requestId,version:requestVersion},payload.draft,chosen)
          delete payload.requestId
          delete payload.requestVersion
        }
        pending.preference=tripPreference(mode,chosen,payload.requiredKeys)
        pending.canSupplement=!!(reuse&&!b.supplementOf&&!b.request&&!pending.request&&
          newRequirements(b.preference,pending.preference))
        delete payload.requiredKeys
      }
      if(action==='resolve'&&this.gateway.real){
        const delta=Date.parse(payload.draft?.date+'T'+payload.draft?.depart+':00+08:00')-this.#clock()
        requireThat(delta>0&&(!pending.startNow||delta<=120000),'DATE_PAST','请核对北京出发时间。尚未检索地点。',422)
      }
      if(action==='resolve'&&payload.startRef!==undefined){
        requireThat(!payload.draft?.start&&b.position&&b.position.id===payload.startRef&&
          b.position.revision===revision&&b.position.expiresAtMs>this.#clock(),'START_REF','定位引用无效或已过期，请手动填写公开地名。',410)
      }
      if(action==='replace'||action==='select'&&b.stage==='verified'){
        requireThat((mode==='itinerary'||this.multi&&action==='select')&&old.state==='GRANTED'&&b.route?.checked,'STEP','请先核验行程。')
        b.engine.checkChange(action,payload)
      }
      if(action==='select'){
        requireThat(payload.confirmActivities===true,'CONSENT','请先确认路线和活动。',400)
        if(Object.hasOwn(payload,'refreshTransit')){
          requireThat(refreshTransit&&b.startNow&&mode==='quick'&&b.stage==='verified'&&b.route?.transport==='transit'&&
            b.route.id===payload.routeId,'STEP','只能更新本次现在出发的已选公交路线。')
        }
      }
      if(action==='location/reserve'){
        requireThat(this.gateway.real&&this.capabilities.location&&payload.consent===true,'LOCATION_DISABLED','本入口未授权真实设备定位。',403)
        const usage=s.usage(ctx,bid)
        requireThat(!usage.business.used.location&&!usage.business.used.coord_convert,'LOCATION_RENEW','请明确重新定位并更换规划。',409)
        checkAllowance(usage,['location','coord_convert'])
      }
      if(action==='location/resolve'){
        const real=this.gateway.real
        if(real){
          requireThat(this.capabilities.location&&payload.consent===true&&b.ticket&&b.ticket.key===payload.ticket&&b.ticket.revision===revision&&b.ticket.expiresAtMs>this.#clock(),'LOCATION_TICKET','取点凭证无效，请重新定位或手输。',410)
        }else requireThat(payload.ticket===undefined,'LOCATION_TICKET','演示不能使用设备凭证。',400)
        success((real?validateBrowserLocation:validateLocation)(payload.location,{reviewed:payload.reviewed===true,now:this.#clock()}))
        checkAllowance(s.usage(ctx,bid),real?['coord_convert']:['location','coord_convert'])
      }
    }
    // Only an explicitly continuous, already redeemed mobile lease follows
    // a planning revision. A frame failure must not abort the business step.
    const carry=(from,to)=>{
      if(!b.gate)return to
      try{
        if(to.state!=='FAILED'&&b.continuous&&this.capabilities.mapPreview&&
           b.gate.advance?.(scope(ctx,from),scope(ctx,to))===true)return to
      }catch{}
      b.gate.stop();b.gate=null;b.continuous=false
      return to
    }
    const editing=reuse||mode==='itinerary'&&['turn','resolve','plan'].includes(action)
    const verifying=action==='select'||action==='replace'
    const reviseQuick=this.multi&&mode==='quick'&&action==='route-revision'
    let ref=carry(old,s.transition(ctx,{bid,revision,op},verifying?'CHECKING':editing?'DRAFT':reviseQuick?'READY':old.state,this.multi))
    if(pending)Object.assign(b,pending)
    if(reviseQuick){b.stage='ready';b.route=null}
    if(editing||verifying)b.route=null
    if(editing){
      if(action==='turn')b.request=null
      b.stage=action==='plan'?'matched':'edit'
    }
    let index=0
    const snapshot=s.usage(ctx,bid)
    const remaining=Object.fromEntries(['text','around','walk','llm','location','coord_convert'].map(k=>[k,cap(snapshot,k)]))
    // Labels come from the binding server-side scope, never from the request.
    const outer=['session','user','project']
    const available=(s,k)=>Math.max(0,snapshot[s].limits[k]-snapshot[s].used[k])
    const outsideRemaining=Object.fromEntries(['text','around','walk'].map(k=>
      [k,Math.min(...outer.map(s=>available(s,k)))]))
    const resourceScopes=Object.fromEntries(Object.keys(outsideRemaining).map(k=>
      [k,[...outer,'business'].find(s=>available(s,k)===remaining[k])]))
    const walkScope=resourceScopes.walk
    const metered=async(kind,execute,transport='walk')=>{
      requireThat(Object.hasOwn(remaining,kind),'CATEGORY','未获准的资源。',403)
      if(kind==='walk'){
        const selected=b.snapshot?.draft?.transport??'walk'
        requireThat(['walk','bike','shared','transit'].includes(transport)&&
          (selected===transport||selected==='transit'&&transport==='walk'),'TRANSPORT','出行方式已改变，请重新核验路线。',409)
      }
      if(this.gateway.available&&!this.gateway.available(kind))fail('LIVE_DISABLED','本次资源暂不可用。请稍后核对授权和使用情况，或选择手动填写。',403)
      const id=s.reserve(ctx,{bid,revision:ref.revision,op,kind,index:++index,verifyPlan:action==='plan'&&kind==='walk'})
      let value
      try{
        b.dispatch={kind,id,transport}
        if(this.gateway.real&&!this.gateway.permit(kind,id,{...ctx,transport}))fail('LIVE_DISABLED','未取得本次派发许可。',403)
        value=await execute()
      }catch(e){
        const unknown=e.code==='MOCK_TIMEOUT'||e.code==='LIVE_UNKNOWN'||e.unknown===true
        if((unknown||e.code==='LIVE_REJECTED')&&kind==='llm')b.modelHeld=true
        this.gateway.finish?.(id,unknown?'unknown':'failed',e.code)
        s.settle(ctx,id,unknown?'unknown':'failed',{rejected:!unknown&&kind==='walk'&&(e.code==='ENDPOINT_OFFSET_EXCEEDED'||e.rejected===true)})
        throw e
      }finally{b.dispatch=null}
      this.gateway.finish?.(id,'ok')
      s.settle(ctx,id,'ok')
      return value
    }
    const transition=state=>carry(ref,s.transition(ctx,{bid,revision:ref.revision,op:randomUUID()},state,this.multi))
    try{
      if(action==='location/reserve'){
        await metered('location',async()=>true)
        const serverNowMs=this.#clock()
        const expiresAtMs=Math.min(serverNowMs+config.locationMs,ref.expires,ctx.expiresAt,this.capabilities.until)
        b.ticket={key:randomUUID(),expiresAtMs,revision:ref.revision}
        return {ref,ticket:b.ticket.key,expiresAtMs,serverNowMs,usage:s.usage(ctx,bid)}
      }
      b.ticket=null
      if(action==='location/resolve'){
        if(!this.gateway.real)await metered('location',async()=>true)
        const {point}=await metered('coord_convert',async()=>{
          if(b.fault==='convert:1')fail('MOCK_TIMEOUT','模拟转换结果未知，已计次，不会自动重发。可以手输或明确重新定位。',504)
          const convert=this.gateway.real?b.convert:convertMock
          return success(await convert(payload.location,{reviewed:payload.reviewed===true,now:this.#clock()}))
        })
        const serverNowMs=this.#clock()
        const expiresAtMs=Math.min(serverNowMs+config.locationMs,ref.expires,ctx.expiresAt,this.capabilities.until??Infinity)
        const id=randomUUID()
        b.position={id,point,revision:ref.revision,expiresAtMs}
        return {ref,startRef:id,...point,expiresAtMs,serverNowMs,usage:s.usage(ctx,bid)}
      }
      const position=b.position
      b.position=null
      let consumed=false
      const resolveStartRef=id=>{
        requireThat(!consumed&&id===position?.id&&position&&position.expiresAtMs>this.#clock(),'START_REF','定位引用已失效。',410)
        consumed=true
        // Later revisions can reuse nearby candidates from this bid.
        if(!this.gateway.real)b.usedLocation=true
        return position.point
      }
      const context={metered,resolveStartRef,remaining,walkScope,resourceScopes,outsideRemaining,preference:b.preference,multi:this.multi,continuation:mode==='itinerary'}
      // No client flag can request a handoff. The engine must also match
      // the actual origin, exhaust the old pool and find a novel query.
      if(action==='plan'&&mode==='quick'&&this.multi&&this.gateway.real&&
         b.canSupplement&&!b.supplementOf&&!retry&&outsideRemaining.around>0){
        context.supplement=()=>{
          requireThat(!b.supplementOf&&b.sid===ctx.sid&&b.uid===ctx.uid&&
            this.#engines.get(bid)===b&&ref.expires>this.#clock(),'EXPIRED','原规划已失效。',410)
          if(this.gateway.available&&!this.gateway.available('around'))return null
          s.preference(ctx,{id:b.preference.id,version:b.preference.version})
          const nextOp=randomUUID()
          const next=s.supplementDiy(ctx,{bid,revision:ref.revision,op:nextOp})
          b.supplementOf=bid
          b.canSupplement=false
          this.#engines.delete(bid)
          bid=next.bid
          ref=next
          op=nextOp
          index=0
          b.expires=next.expires
          this.#engines.set(bid,b)
          b.gate?.stop()
          b.gate=null
          b.continuous=false
          b.provider.stop()
          Object.assign(b,this.gateway.providers((kind,transport='walk')=>!!b.dispatch&&b.dispatch.kind===kind&&
            (kind!=='walk'||b.dispatch.transport===transport),mode))
          const quota=s.usage(ctx,bid)
          return {provider:b.provider,remaining:cap(quota,'around')}
        }
      }
      let out
      if(refreshTransit){
        const {draft,...updated}=await b.engine.refreshTransitNow(this.#clock(),context)
        requireThat(updated.route?.id===payload.routeId,'STALE','路线已变化，请重新核对。')
        Object.assign(b.snapshot.draft,{date:draft.date,depart:draft.depart})
        out=updated
      }else out=await b.engine.handle(action,payload,context)
      // Only retain the form used by this verified bid, never a map result or a client-supplied archive.
      if(action==='turn')b.snapshot=null
      if(action==='resolve'&&!retry&&payload.draft){
        const form=structuredClone(normalizeDraft(payload.draft))
        if(payload.startRef)form.start=''
        b.snapshot={draft:form,located:!!payload.startRef,...(b.preference?{preference:b.preference}:{})}
      }
      let next=ref
      if(out.adjustment&&(mode==='itinerary'||this.multi&&mode==='quick'&&b.preference)){
        b.recovery=null
        b.stage=out.adjustment.action==='plan'?'matched':'edit'
        if(ref.state!=='DRAFT')next=transition('DRAFT')
      }else if(out.recovery){
        b.recovery=out.recovery
      }else{
        b.recovery=null
        if(action==='resolve')b.stage='matched'
        else if(action==='plan'||action==='route-revision'){
          requireThat(out.routes?.length,'ROUTE','没有可供核验的路线。',422)
          for(const item of out.routes){
            if(!item.checked){
              for(const key of ['meters','walk','stay','total','finish','timeline','legs','distance','duration','path','geometry','polyline'])delete item[key]
            }
          }
          if(action==='route-revision')b.request=null
          b.stage='ready'
          if(action==='plan')next=transition('READY')
        }else if(this.multi&&mode==='quick'&&action==='select'&&out.selectionFailed){
          requireThat(!out.route&&!out.confirmId&&out.routes?.length&&out.routes.every(r=>!r.checked&&!r.legs&&!r.timeline),'ROUTE','请重新核对候选。',422)
          next=transition('READY')
          b.route=null
          b.stage='ready'
        }else if(verifying){
          requireThat(out.route?.checked===true&&out.route.legs?.length&&out.route.timeline?.length,'INCOMPLETE','缺少逐段核验结果。',422)
          next=transition('GRANTED')
          b.route=structuredClone(out.route)
          b.stage='verified'
        }
      }
      const {confirmId,...safeRef}=next
      return {...out,ref:safeRef,...(bid!==old.bid?{supplementOf:old.bid}:{}),...(confirmId?{confirmId}:{}),usage:s.usage(ctx,bid)}
    }catch(e){
      // Keep editable form failures scoped to this draft. A failed verification cannot be saved.
      if(verifying||retry||action==='resolve'&&index>0||action==='plan'&&!['MATCH','DUPLICATE_PLACE','STALE','CONSENT'].includes(e.code)){
        try{transition('FAILED')}finally{this.#release(bid)}
      }else if((e.status||500)<500||action==='location/resolve'||action==='turn'&&e.status){e.editableRef=ref}
      throw e
    }
  }
}
