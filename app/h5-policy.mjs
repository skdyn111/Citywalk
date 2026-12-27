// Server-owned policy behind a dedicated HTTPS edge. Live routes require the sealed release profile.
// No command line, environment, forwarding header or browser parameter grants live access.
import {createServer} from 'node:net'
import {createHash} from 'node:crypto'
import {mkdirSync,realpathSync,lstatSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const origin='https://walk.example.test', mapOrigin='https://map.example.test'
const actions=new Set([
  'status','session','new','turn','resolve','plan','select','replace','route-revision','confirm','discard',
  'location/reserve','location/resolve','location/renew','walk/current','walk/start','walk/arrive',
  'walk/next','walk/finish','walk/early','walk/cancel','preferences','preferences/normalize','preferences/list','preferences/create','preferences/select','preferences/delete','preferences/update','receipt','feedback-state',
  'feedback','route-feedback','memory/enable','memory/disable','requests/save','requests/restore',
  'trips/list','trips/delete','requests/cancel','requests/delete','erase','logout'
])
const liveActions=new Set(['guide/status','guide/convert','guide/stop','guide/reroute','map/issue','map/redeem','map/renew','map/revoke'])
const handsetAssets=['main.mjs','ui.mjs','api.mjs','diy.mjs','smart.mjs','street.mjs','state.mjs','base.css','smart.css','street.css','batch2.css','real-map.css','handset-map.mjs'].map(n=>'/r1/'+n)
const staticPaths=new Set([
  ...handsetAssets,'/r1/consent.mjs',
  '/guide/control.css','/guide/control.mjs','/guide/tracker.mjs','/guide/geometry.mjs','/experience/stop-guide.mjs','/experience/stop-guide.css','/experience/recap-map.css','/experience/recap-map.mjs','/r1/street.mjs','/r1/street.css','/experience/walk-map.mjs','/experience/','/experience/index.html','/experience/index.mjs',
  '/experience/index.css','/experience/lakeside.svg','/experience/navigation.mjs',
  '/experience/replace-place.mjs','/experience/replace-place.css','/experience/place-repair.mjs','/experience/instant-feedback.mjs','/experience/instant-feedback.css','/experience/my-trips.mjs','/experience/recap-share.mjs','/experience/recap-share.css','/experience/departure.mjs','/planning/client.mjs','/planning/turn-input.mjs','/planning/spatial-intent.mjs','/geo/location.mjs',
  '/geo/browser-adapter.mjs','/live/frame-client.mjs'])
const unavailable=()=>Object.assign(Error('手机预演入口未开放该操作。'),{status:403,code:'H5_BOUNDARY'})
const single=['host','origin','x-forwarded-proto','sec-fetch-site','cookie','x-citywalk','x-cw-nonce','content-type']
const strip=['forwarded','x-forwarded-host','x-forwarded-for','x-real-ip','x-cw-desktop',
  'authorization','proxy-authorization','x-map-ticket','transfer-encoding','upgrade']
export function assertGateway(req,production){
  const {headers:h,headersDistinct:d,url,method}=req
  if(req.socket.remoteAddress!=='127.0.0.1'||h.host!==(production?new URL(production.origin).host:'walk.example.test')||h['x-forwarded-proto']!=='https'||
    single.some(k=>d[k]?.length>1)||strip.some(k=>h[k]!==undefined))throw unavailable()
  if(method==='GET'&&(url==='/'||url==='/experience'||staticPaths.has(url))&&(!h['content-length']||h['content-length']==='0'))return
  if(method==='POST'&&url.startsWith('/product/')&&(actions.has(url.slice(9))||production&&liveActions.has(url.slice(9))))return
  throw unavailable()
}
export function h5Assets(files,production=false){
  const allowed=new Map([...files].filter(([path])=>staticPaths.has(path)))
  if(production){
    allowed.set('/experience/','r1/index.html')
    for(const path of handsetAssets)allowed.set(path,path.slice(1))
  }
  return allowed
}
export const h5Cookies=Object.freeze({name:'__Host-cwH5',attrs:'; Path=/; Secure; HttpOnly; SameSite=Strict'})

// Lock per canonical synthetic DB before opening either listener or recovering stale work.
// Named pipes and abstract sockets are released on process death. No stale lock-file deletion.
export async function acquirePreview({label='preview',mapPort=0}={}){
  if(!['win32','linux'].includes(process.platform)||!Number.isInteger(mapPort)||mapPort<0||mapPort>65535||
     typeof label!=='string'||!/^[a-z][a-z0-9-]{0,39}$/.test(label))throw unavailable()
  const root=fileURLToPath(new URL('./.qa',import.meta.url))
  if(!lstatSync(root,{throwIfNoEntry:false}))mkdirSync(root,{recursive:true})
  if(realpathSync.native(root)!==root)throw unavailable()
  const file=join(root,'h5-'+label+'.sqlite')
  const suffix=createHash('sha256').update(process.platform==='win32'?file.toLowerCase():file).digest('hex')
  const path=(process.platform==='win32'?'\\\\.\\pipe\\':'\0')+'cw-h5-'+suffix
  const lock=createServer(socket=>socket.destroy())
  await new Promise((ok,bad)=>{
    lock.once('error',err=>bad(err.code==='EADDRINUSE'?Object.assign(Error('同库预演已在运行。'),{code:'H5_BUSY'}):err))
    lock.listen({path,exclusive:true},ok)
  })
  return {origin,mapOrigin,file,mapPort,release:()=>new Promise(ok=>lock.close(ok))}
}
