// Only called behind product-scope's single-use authorization and attempt reservation.
// Never serialize a URL, query, header, payload, error message or AbortSignal.reason.
import https from 'node:https'
import {Readable} from 'node:stream'

const beforeWrite=new WeakSet(),ordinary=new WeakSet()
const verified=new WeakMap(),idle=new WeakMap()
const trusted=s=>s?.encrypted===true&&s.authorized===true&&s.remoteFamily==='IPv4'
const disconnected=s=>s.destroyed||s.readableEnded||s.writableEnded
export const transportFault=e=>ordinary.has(e)
export function restPool(){
 const pool=new https.Agent({keepAlive:true,maxSockets:1,maxFreeSockets:1,maxCachedSessions:0,timeout:4000})
 const keep=pool.keepSocketAlive.bind(pool)
 pool.keepSocketAlive=s=>{
  if(!verified.has(s)||!trusted(s)||disconnected(s)||!keep(s))return false
  idle.set(s,performance.now())
  return true
 }
 return pool
}
export function interruptedWalk(error){return beforeWrite.has(error)}
const codes=new Set([
 'ECONNRESET','ECONNREFUSED','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTFOUND','ENETUNREACH',
 'EHOSTUNREACH','EADDRNOTAVAIL','ECONNABORTED','EPROTO','ERR_TLS_CERT_ALTNAME_INVALID',
 'CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','UNABLE_TO_VERIFY_LEAF_SIGNATURE',
 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY','DEPTH_ZERO_SELF_SIGNED_CERT','ABORT_ERR',
 'ERR_STREAM_PREMATURE_CLOSE','HPE_HEADER_OVERFLOW','HPE_INVALID_HEADER_TOKEN'
])
const abortCode=signal=>signal?.reason?.code==='PROVIDER_TIMEOUT'||signal?.reason?.name==='TimeoutError'?
 'TIMEOUT':'CANCELLED'

// "written" is ClientRequest.finish (locally flushed); not proof of vendor receipt.
function failureStage(p){
 if(p.headers!=null)return 'BODY_INTERRUPTED'
 if(p.reused)return p.written==null?'WRITE_INCOMPLETE':'RESPONSE_UNKNOWN'
 if(p.tcp==null)return 'NO_TCP'
 if(p.tls==null)return 'TLS_INCOMPLETE'
 if(p.written==null)return 'WRITE_INCOMPLETE'
 return 'RESPONSE_UNKNOWN'
}

export async function network(url,opts,kind,log,pool=false,bodyInterrupted=()=>{}){
 if(!['text','walk','around','llm','coord_convert','map_proxy'].includes(kind)||url.protocol!=='https:'||opts.redirect!=='error')throw Error('SCOPE')
 const start=performance.now(),phases={}
 const ms=()=>Math.round((performance.now()-start)*100)/100
 return new Promise((resolve,reject)=>{
  let done=false,q,secure=false
  const mark=name=>{if(!done)phases[name]=ms()}
  const finish=(stage,code)=>{
   if(done)return
   done=true
   opts.signal?.removeEventListener('abort',cancel)
   const row={upstream:kind,stage,code,phases:{...phases},ms:ms()}
   try{log(row)}catch{reject(Error('AUDIT'));return}
   if(stage==='HTTP_REJECTED'){
    const error=Object.assign(Error('UPSTREAM'),{code:phases.http===429?'QUOTA_EXCEEDED':'HTTP_ERROR',http:phases.http})
    if([408,500,502,503,504].includes(phases.http))ordinary.add(error)
    reject(error)
   }else if(stage!=='BODY_COMPLETE'){
    const error=Object.assign(Error('UPSTREAM'),{code})
    // No provider payload. Never classify certificate/policy, quota, timeout after write,
    // billing or application failures as a pre-write disconnect.
    if(kind==='walk'&&['TLS_INCOMPLETE','NO_TCP'].includes(stage)&&
       phases.written==null&&phases.tls==null&&!opts.signal?.aborted&&
       ['ECONNRESET','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ETIMEDOUT'].includes(code))beforeWrite.add(error)
    if(['ECONNRESET','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ETIMEDOUT','EPIPE','ENOTFOUND','EAI_AGAIN','ECONNABORTED','TIMEOUT',
     'EADDRNOTAVAIL','ERR_STREAM_PREMATURE_CLOSE'].includes(code))ordinary.add(error)
    if(phases.http===200&&ordinary.has(error))bodyInterrupted()
    reject(error)
   }
  }
  const cancel=()=>finish('LOCAL_ABORT',abortCode(opts.signal))
  const fail=e=>{
   if(opts.signal?.aborted)return cancel()
   finish(failureStage(phases),codes.has(e?.code)?e.code:'TRANSPORT')
  }
  if(opts.signal?.aborted)return cancel()
  opts.signal?.addEventListener('abort',cancel,{once:true})
  try{
   q=https.request(url,{method:opts.method,headers:opts.headers,signal:opts.signal,family:4,
    autoSelectFamily:false,agent:pool,rejectUnauthorized:true,minVersion:'TLSv1.2',maxHeaderSize:16384},r=>{
     if(done){r.destroy();return}
     if(!secure){finish('TLS_INCOMPLETE','TLS_OR_FAMILY');r.destroy();return}
     mark('headers')
     // Categorical only. Do not log raw headers or infer peer idle timeouts.
     phases.serverClose=/(?:^|,)\s*close\s*(?:,|$)/i.test(r.headers.connection||'')
     phases.keepAlive=q.shouldKeepAlive===true
     if(Number.isInteger(r.statusCode)&&r.statusCode>=100&&r.statusCode<=599)phases.http=r.statusCode
     r.once('error',fail)
     if(phases.http!==200){finish('HTTP_REJECTED','HTTP_STATUS');r.destroy();return}
     r.once('end',()=>{
      if(!r.complete)return fail({code:'ERR_STREAM_PREMATURE_CLOSE'})
      mark('body')
      finish('BODY_COMPLETE','OK')
     })
     r.once('close',()=>{if(!done)fail({code:'ERR_STREAM_PREMATURE_CLOSE'})})
     try{resolve(new Response(Readable.toWeb(r),{status:200,headers:r.headers}))}
     catch{finish('LOCAL_EXCEPTION','RESPONSE_INIT');r.destroy()}
    })
   q.once('socket',s=>{
    mark('socket')
    // A queued request can inherit a just-released socket before Node sets reusedSocket.
    if(q.reusedSocket||verified.has(s)){
     phases.reused=true
     const since=idle.get(s)
     idle.delete(s)
     if(since!==undefined)phases.sharedAgeMs=Math.max(0,Math.round(performance.now()-since))
     if(verified.get(s)!==url.origin||s.encrypted!==true||s.authorized!==true){
      finish('TLS_INCOMPLETE','TLS_OR_FAMILY');q.destroy();return
     }
     if(disconnected(s)){finish('WRITE_INCOMPLETE','ECONNRESET');q.destroy();return}
     if(!trusted(s)){finish('TLS_INCOMPLETE','TLS_OR_FAMILY');q.destroy();return}
     secure=true
     return
    }
    s.once('lookup',err=>mark(err?'lookupError':'lookup'))
    s.once('connect',()=>mark('tcp'))
    s.once('secureConnect',()=>{
     if(!trusted(s)){
      finish('TLS_INCOMPLETE','TLS_OR_FAMILY');q.destroy();return
     }
     verified.set(s,url.origin)
     secure=true
     mark('tls')
    })
   })
   q.once('finish',()=>mark('written'))
   q.once('error',fail)
   q.end(opts.body)
  }catch{finish('LOCAL_EXCEPTION','REQUEST_INIT');q?.destroy()}
 })
}
