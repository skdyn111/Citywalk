// R3 ipv4.mjs extended to ALL upstream requests, including the one allowed tile POST.
// Fresh per-run HTTPS agents. No proxy agent, retries, redirects, Cookie or auth headers.
import {request,Agent} from 'node:https'
import {Readable, Transform} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {createGunzip,createBrotliDecompress,createInflate} from 'node:zlib'
import {check} from './map-gate.mjs'
const codecs=new Map([['gzip',createGunzip],['br',createBrotliDecompress],['deflate',createInflate]])
export async function decode(input,encoding,signal,max=8*1024*1024){
 const limit=()=>{
  let size=0
  return new Transform({transform(chunk,_,cb){
   size+=chunk.length
   if(size>max)return cb(Object.assign(Error('SIZE'),{tag:'SIZE'}))
   cb(null,chunk)
  }})
 }
 const codec=codecs.get(encoding)
 check(codec||encoding==='identity','ENCODING')
 const chunks=[]
 await pipeline(input,limit(),...(codec?[codec()]:[]),limit(),async source=>{
  for await(const bytes of source)chunks.push(bytes)
 },{signal})
 return Buffer.concat(chunks)
}
export const retained=['content-type','access-control-allow-origin','access-control-allow-credentials','cross-origin-resource-policy','content-range']
// The pool only shares already verified TCP/TLS connections, never cached responses
// or TLS session tickets. Native https.request has no retry loop on a stale socket.
export class Pool {
 #agents=new Map()
 #verified=new WeakMap()
 #idle=new WeakMap()
 #ids=new WeakMap()
 #next=0
 #closed=false
 idleAge(socket){
  const since=this.#idle.get(socket)
  return since===undefined?undefined:Math.max(0,Date.now()-since)
 }
 id(socket){
  if(!this.#ids.has(socket))this.#ids.set(socket,++this.#next)
  return this.#ids.get(socket)
 }
 disconnected(socket,origin){
  // A previously verified peer can send FIN while its idle socket is being reassigned.
  // In that case remoteFamily may already be gone. Never use this as authorization.
  return this.#verified.get(socket)===origin&&socket.encrypted===true&&socket.authorized===true&&
   (socket.destroyed||socket.readableEnded||socket.writableEnded)
 }
 valid(socket,origin){
  return socket?.encrypted===true&&socket.authorized===true&&socket.remoteFamily==='IPv4'&&
   this.#verified.get(socket)===origin&&!this.disconnected(socket,origin)
 }
 verify(socket,origin){
  check(socket?.encrypted===true&&socket.authorized===true&&socket.remoteFamily==='IPv4'&&
   (!this.#verified.has(socket)||this.#verified.get(socket)===origin),'TLS_OR_FAMILY')
  this.#verified.set(socket,origin)
 }
 agent(origin){
  check(!this.#closed,'CLOSED')
  if(!this.#agents.has(origin)){
   const a=new Agent({keepAlive:true,maxCachedSessions:0,maxFreeSockets:2,scheduling:'lifo'})
   const keep=a.keepSocketAlive.bind(a)
   // End long-idle tunnels before the next viewport. No reconnect or request replay.
   // Agent only keeps a free socket while it remains usable; clear the idle timeout on reuse.
   a.keepSocketAlive=socket=>{
    if(!this.valid(socket,origin)||!keep(socket))return false
    this.#idle.set(socket,Date.now())
    socket.setTimeout(Math.min(socket.timeout||5000,5000))
    return true
   }
   this.#agents.set(origin,a)
  }
  return this.#agents.get(origin)
 }
 close(){
  this.#closed=true
  for(const a of this.#agents.values())a.destroy()
  this.#agents.clear()
 }
}
export async function ipv4(pool,url,opt,mark){
 check(url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&opt.redirect==='error','TLS_SCOPE')
 opt.signal?.throwIfAborted()
 const response=await new Promise((resolve,reject)=>{
  const req=request(url,{
   family:4,agent:pool.agent(url.origin),autoSelectFamily:false,method:opt.method||'GET',
   headers:{...opt.headers,'accept-encoding':'identity',...(opt.body?{'content-length':String(opt.body.length)}:{})},
   servername:url.hostname,ALPNProtocols:['http/1.1'],rejectUnauthorized:true,signal:opt.signal
  },resolve)
  req.once('error',reject)
  req.once('socket',socket=>{
   mark('socket',{socketId:pool.id(socket),reusedSocket:req.reusedSocket===true,sharedAgeMs:pool.idleAge(socket)})
   if(req.reusedSocket){
    if(pool.disconnected(socket,url.origin)){
     req.destroy(Object.assign(Error('ECONNRESET'),{code:'ECONNRESET'}));return
    }
    if(!pool.valid(socket,url.origin)){
     req.destroy(Object.assign(Error('TLS_SCOPE'),{tag:'TLS_SCOPE'}));return
    }
    socket.setTimeout(0)
    mark('tlsReused',{authorized:true,v4:true,alpn:socket.alpnProtocol==='http/1.1'?'http/1.1':'none'})
    return
   }
   socket.once('lookup',(error,_,family)=>mark(error?'lookupError':'lookup',{v4:!error&&family===4}))
   socket.once('connect',()=>mark('tcp'))
   socket.once('secureConnect',()=>{
    try{pool.verify(socket,url.origin)}
    catch(e){req.destroy(e);return}
    mark('tls',{authorized:true,v4:true,alpn:socket.alpnProtocol==='http/1.1'?'http/1.1':'none'})
   })
  })
  // Local write completion is not evidence the provider accepted a request.
  req.once('finish',()=>mark('requestWritten'))
  req.end(opt.body)
 })
 try{
  const enc=(response.headers['content-encoding']||'identity').toLowerCase().trim()
  mark('headers',{http:response.statusCode,encoding:codecs.has(enc)||enc==='identity'?enc:'unsupported'})
  pool.verify(response.socket,url.origin)
  const headers=new Headers()
  for(const h of retained)if(response.headers[h])headers.set(h,response.headers[h])
  check(response.statusCode!==429,'HTTP_429')
  check(response.statusCode<300||response.statusCode>=400,'REDIRECT_DENIED')
  check(response.statusCode===200||response.statusCode===206,
   [401,402,403,407,451].includes(response.statusCode)?'DENIED_HTTP':'HTTP_ERROR')
  response.once('aborted',()=>mark('responseAborted'))
  mark('decodeStart')
  const bytes=await decode(response,enc,opt.signal)
  mark('decoded',{byteCount:bytes.length})
  return new Response(Readable.toWeb(Readable.from([bytes])),{status:response.statusCode,headers})
 }catch(e){response.destroy();throw e}
}
