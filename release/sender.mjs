// Used only below the existing provider and exchange validation. There is no
// default network function here. In particular the unit tests cannot get one.
import {setTimeout as delay} from 'node:timers/promises'
import {requirePolicy as check} from './contract.mjs'
import {directionEndpoint,matchesDirection} from '../app/planning/protocol.mjs'
import {validTransitQuery} from '../app/live/transit.mjs'

const targets=Object.freeze({
  text:'https://restapi.amap.com/v5/place/text',
  around:'https://restapi.amap.com/v5/place/around',
  walk:'https://restapi.amap.com/v5/direction/walking',
  coord_convert:'https://restapi.amap.com/v3/assistant/coordinate/convert',
  llm:'https://api.deepseek.com/chat/completions'
})
export function validate(ticket,url,opts,keys,transport) {
  const {kind}=ticket,endpoint=url.origin+url.pathname
  check(Object.hasOwn(targets,kind) && (kind==='walk'?matchesDirection(ticket.transport,transport,endpoint):endpoint===targets[kind]) &&
    !url.hash && !url.username && !url.password && opts.redirect==='error' &&
    opts.credentials==='omit' && opts.cache==='no-store' && !opts.signal.aborted)
  if(ticket.transport==='transit')check(validTransitQuery(url.searchParams))
  if (kind==='llm') {
    const body=JSON.parse(opts.body)
    check(!url.search && opts.method==='POST' && keys.deepseekKey &&
      opts.headers.Authorization==='Bearer '+keys.deepseekKey && body.model==='deepseek-flash' &&
      body.messages?.length===2 && Buffer.byteLength(JSON.stringify(body.messages))<=1900 &&
      [500,1000].includes(body.max_tokens) && body.stream===false &&
      body.thinking?.type==='disabled' && !body.tools && !body.tool_choice)
    return body.max_tokens
  }
  check(opts.method==='GET' && !opts.body && !opts.headers.Authorization &&
    url.searchParams.getAll('key').length===1 && url.searchParams.get('key')===keys.amapWebKey &&
    url.searchParams.get('output')==='json' && !url.searchParams.has('jscode'))
}

export function sender({grant,credentials,meter,approved,reservations,write,writeMap,signal,halt,
  now=Date.now,monotonic=()=>performance.now(),wait=delay}) {
  let current,last=monotonic()
  const active=()=>!signal.aborted && now()<grant.until && approved()
  const available=kind=>active() && !current && meter.available(kind)
  const modelHeld=()=>meter.held()
  const modelState=()=>!active()?'disabled':modelHeld()?'held':meter.available('llm')?'available':'limit'
  const seen=new Set()
  function permit(kind,id,ctx) {
    if (kind==='session') return active()
    if (!available(kind) || seen.has(id) || !ctx?.uid || !ctx?.sid) return false
    const transport=kind==='walk'?(ctx.transport??'walk'):undefined
    if(kind==='walk'&&(!directionEndpoint(transport)||!(grant.terms.routeModes??['walk']).includes(transport)))return false
    const ticket={kind,id,uid:ctx.uid,sid:ctx.sid,sent:false,transport}
    try {
      const used=reservations(ticket)
      if (!used) return false
      meter.reserve(kind,used,now())
      seen.add(id)
      current=ticket
      return true
    } catch { halt();return false }
  }
  function finish(id,result,code) {
    if (current?.id!==id || !current) return
    // Current belongs only to this server. A reserved call which failed
    // before transport keeps its charge, but cannot have incurred token use.
    const local=result==='failed'&&!current.sent&&!current.measured
    const accounted=current.measured&&(result==='ok'||result==='failed'&&code==='INTENT_INVALID')
    if (current.kind==='llm' && (local||accounted) && active()) {
      try { meter.modelSettled(now()) } catch { halt() }
    }
    current=null
  }
  function measured({model,input,output,hit}) {
    if (!(current?.kind==='llm' && current.sent && !current.measured &&
      ['deepseek-flash','deepseek-v4.1-flash','deepseek-v4.1-flash-1214'].includes(model) &&
      [input,output,hit].every(Number.isSafeInteger) && input>0 && input<=2000 &&
      output>0 && output<=current.maxOutput && hit>=0 && hit<=input)) {
      halt()
      check(false)
    }
    current.measured=true
  }
  async function transport(url,opts,requestedMode) {
    const ticket=current
    check(active() && ticket && !ticket.sent)
    const {kind}=ticket
    ticket.sent=true
    const proxy=kind==='map_proxy'
    // A map ticket can only reach the dedicated, validating SDK writer.
    if(proxy) check(grant.features.map===true && typeof writeMap==='function')
    else ticket.maxOutput=validate(ticket,url,opts,credentials,requestedMode)
    // Includes startup and restart. Do not send on an early timer wake-up.
    const deadline=last+grant.terms.minGapMs
    while (monotonic()<deadline) {
      await wait(Math.max(1,Math.ceil(deadline-monotonic())),null,{signal:opts.signal})
      check(active() && current===ticket && !opts.signal.aborted)
    }
    let allowed
    try { allowed=reservations(ticket) } catch { halt() }
    check(allowed && active() && current===ticket && !opts.signal.aborted)
    last=monotonic()
    try {
      return await (proxy?writeMap:write)(url,opts,kind,({phases,code})=>{
        const status=phases.http
        if ((status>=300 && status<500 && status!==408) ||
          /CERT|SELF_SIGNED|ISSUER|UNABLE_TO_VERIFY|TLS_OR_FAMILY|ERR_TLS|TRANSPORT/.test(code)) halt()
      })
    } catch (e) {
      if (e.http>=400 && e.http<500 && e.http!==408) return new Response(null,{status:e.http})
      throw e
    }
  }
  return Object.freeze({permit,available,finish,measured,modelHeld,modelState,transport})
}
