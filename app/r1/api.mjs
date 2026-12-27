// Browser session state is held in memory. The server owns revisions and grants.
const issue = (code,message,extra={}) => Object.assign(new Error(message),{code,...extra})
const id = () => crypto.randomUUID()
const validRef = r => !!(r && r.bid && r.revision && ['quick','itinerary'].includes(r.mode))
const unreadable = () => issue('RESPONSE_FORMAT','响应格式异常，结果待核对。未自动重发。',{uncertain:true})
const planning = new Set(['new','turn','resolve','plan','route-revision','select','replace','discard','location/renew','location/reserve','location/resolve'])

// A scoped supplement can change the planning id only, never grant consent.
export function supplementRef(action,data,out,current){
  return action==='plan'&&data.mode==='quick'&&!!data.bid&&data.bid===current?.bid&&
    current.mode==='quick'&&current.revision===data.revision&&out.supplementOf===data.bid&&
    validRef(out.ref)&&out.ref.mode==='quick'&&out.ref.bid!==data.bid&&
    Number.isSafeInteger(out.ref.expires)&&out.ref.expires<=current.expires&&
    !out.confirmId&&!out.route&&!out.invalidated
}
function checkReply(action,data,out,current){
  if(action==='confirm'&&(!out.receipt?.tripId||!out.journey))throw unreadable()
  if(!planning.has(action))return
  if(!validRef(out.ref)||data.mode!==out.ref.mode||
      ((out.supplementOf!=null||data.bid&&action!=='location/renew'&&data.bid!==out.ref.bid)&&
        !supplementRef(action,data,out,current)))throw unreadable()
  if(out.recovery||out.adjustment)return
  if(action==='select'&&out.selectionFailed){
    if(out.ref.mode!=='quick'||out.ref.state!=='READY'||out.confirmId||out.route||
       !Array.isArray(out.routes)||!out.routes.length||!out.routes.every(r=>r?.checked===false&&!r.legs&&!r.timeline))
      throw unreadable()
    // A limit can change after planning. Only this specific refusal keeps
    // the requested card as a preview, never as a checked route or grant.
    const kept=out.routes.filter(r=>r.id===data.routeId)
    if(kept.length&&!(kept.length===1&&out.selectionFailed.code==='LIMIT'&&
        kept[0].verificationIssue?.code==='WALK_BUDGET'))throw unreadable()
    return
  }
  if(action==='discard'&&!out.invalidated||
      action==='turn'&&!out.draft||
      action==='resolve'&&!Array.isArray(out.groups)||
      ['plan','route-revision'].includes(action)&&!out.routes?.length||
      ['select','replace'].includes(action)&&(!out.confirmId||!out.route?.checked))throw unreadable()
}

export function createApi(){
  let app={connected:false,ref:null}, pending=false, released=false
  function active(){
    if(released)throw issue('RELEASED','规划页已关闭。')
  }

  async function request(action,data={},signal){
    active()
    if (!/^[a-z-]+(?:\/[a-z-]+)?$/.test(action)) throw issue('INPUT','请求路径不正确。')
    if (pending) throw issue('BUSY','当前操作还在处理中。')
    const headers={'Content-Type':'application/json','X-Citywalk':'v103-product'}
    if(app.nonce) headers['X-CW-Nonce']=app.nonce
    const body=JSON.stringify(data)
    const timeout=AbortSignal.timeout(signal||action==='status'||action==='session'||action.startsWith('map/')?10000:60000)
    pending=true
    try{
      let res,out
      try{
        res=await fetch('/product/'+action,{
          method:'POST',headers,body,redirect:'error',credentials:'same-origin',
          signal:signal?(AbortSignal.any?.([signal,timeout])??signal):timeout,
        })
        out=await res.json()
      }catch(e){
        if(e.name==='TimeoutError'||timeout.aborted)throw issue('TIMEOUT','请求超时，结果待核对。未自动重发。',{uncertain:true})
        if(e instanceof SyntaxError) throw unreadable()
        throw issue('NETWORK','连接中断，结果待核对。未自动重发。',{uncertain:true})
      }
      active()
      if(!out || typeof out!=='object' || Array.isArray(out)) throw unreadable()
      if(!res.ok){
        const editable=validRef(out.ref)&&out.ref.bid===app.ref?.bid&&out.ref.mode===app.ref.mode
        if(editable) app={...app,ref:out.ref}
        throw issue(out.code||'INTERNAL',out.message||'请核对当前状态。',{
          api:true,status:res.status,editable,uncertain:res.status>=500,
          issues:out.issues,issue:out.issue,ref:editable?out.ref:null,
        })
      }
      if(action==='status'||action==='session'){
        if(typeof out.connected!=='boolean'||!['demo','live'].includes(out.capabilities?.mode)||
          (out.connected&&!out.nonce)||(out.ref&&!validRef(out.ref)))throw unreadable()
        app=out
      }else if(out.closed){
        app={connected:false,ref:null}
      }else{
        checkReply(action,data,out,app.ref)
        const next={...app}
        if(out.ref)next.ref=out.ref
        if(planning.has(action)){
          next.resume=out.recovery??null
          next.editable=!next.resume&&(action==='turn'||action==='new'||action.startsWith('location/')||out.adjustment?.action==='resolve')
        }
        if(out.memory)next.memory=out.memory
        if(Object.hasOwn(out,'journey'))next.journey=out.journey
        if(out.invalidated||action==='confirm'){
          next.ref=null
          next.resume=null
          next.editable=false
        }
        app=next
      }
      return out
    }finally{
      pending=false
    }
  }

  const sync=(open=false)=>request(open?'session':'status')
  async function ensure(mode,signal,preview=false){
    if(!['quick','itinerary'].includes(mode))throw issue('MODE','请选择城市探索或智能行程。')
    if(app.ref&&app.ref.mode!==mode)throw issue('MODE','请先结束当前规划，再切换模式。')
    if(!app.ref)await request('new',{mode,op:id(),...(preview?{preview:true}:{})},signal)
    return app.ref
  }
  async function business(action,data={},signal){
    if(!app.ref)throw issue('REF','请先核对当前规划。')
    const {mode,bid,revision}=app.ref
    return request(action,{...data,mode,bid,revision,op:id()},signal)
  }
  async function discard(){return app.ref?business('discard'):null}
  return {
    get app(){return app},
    forgetExpired(){
      if(!app.ref||!(app.ref.expires<=Date.now())||pending)return false
      app={...app,ref:null,resume:null,editable:false}
      return true
    },
    release(){released=true;app={connected:false,ref:null}},
    sync,request,business,ensure,discard,
    plan:(choices,activityChoices={})=>business('plan',{
      choices,...(app.ref?.mode==='itinerary'?{activityChoices}:{}),
    }),
    quickRevise:(route,stops)=>business('route-revision',{routeId:route.id,stops}),
    select:routeId=>business('select',{routeId,confirmActivities:true}),
    confirm:confirmId=>business('confirm',{confirmId,save:true}),
  }
}
