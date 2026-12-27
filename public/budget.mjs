import {AsyncLocalStorage} from 'node:async_hooks'
import {DatabaseSync} from 'node:sqlite'
import {lstatSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {network,restPool} from '../app/ops/network.mjs'
import {auditDatabase} from '../app/db/audit.mjs'
import {pending} from '../release/meter.mjs'
import {requirePolicy as check} from '../release/contract.mjs'
import {validate} from '../release/sender.mjs'
import {sendMap} from '../integration/map-profile.mjs'
import {limits,openUsage} from './usage.mjs'
export {limits,openUsage}

const group=k=>k==='llm'?'llm':k==='map'||k.startsWith('map_')?'map':'rest'
const gaps={rest:1050,llm:1050,map:350}
const day=ms=>Math.floor((ms+28800000)/86400000)

// One authenticated process, separate asynchronous request contexts. A ticket
// can cross awaits but never be claimed by a different user's socket.
export function publicBudget({file,stateDir,credentials,mode,signal,approved,mapOrigin}){
  const meter=openUsage(stateDir,credentials.meterKey,mode)
  const tickets=new Map(),context=new AsyncLocalStorage()
  const cool=new Map(),last=new Map(),waiting=new Map()
  let db,inode,closed=false,blocked=false
  function inspect(restart=false){
    const st=lstatSync(file)
    check(st.isFile()&&st.nlink===1&&
      (process.platform!=='linux'||st.uid===process.getuid()&&!(st.mode&0o077)))
    const identity=st.dev+':'+st.ino
    if(db)check(inode===identity)
    else{
      inode=identity
      // After power loss SQLite may need to undo a hot rollback journal.
      // Only the exclusive startup path can open this short writable handle.
      const journal=restart&&lstatSync(file+'-journal',{throwIfNoEntry:false})
      if(journal){
        check(journal.isFile()&&journal.nlink===1&&journal.uid===st.uid)
        const recovering=new DatabaseSync(file,{allowExtension:false})
        try{recovering.exec('PRAGMA trusted_schema=OFF; SELECT 1 FROM sqlite_schema LIMIT 1')}
        finally{recovering.close()}
      }
      db=new DatabaseSync(file,{readOnly:true,allowExtension:false})
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=1000;')
      check(db.prepare('SELECT env FROM config').get()?.env==='v103_h5')
      const audit=auditDatabase(db)
      check(audit.ok)
      for(const [k,n] of Object.entries(meter.totals()))
        check(audit.project[k]?.cap===limits.project[k]&&audit.project[k].used>=n)
      if(restart)meter.reconcile(audit.project,Date.now())
    }
    return db
  }
  try{
    if(lstatSync(file,{throwIfNoEntry:false}))inspect(true)
    else check(Object.values(meter.totals()).every(n=>n===0))
  }catch(e){db?.close();throw e}
  const pool=restPool()
  const active=()=>!closed&&!signal.aborted&&approved()===true
  const ready=k=>active()&&!blocked&&Date.now()>=(cool.get(group(k))??0)
  const available=k=>{
    try{return ready(k)&&meter.available(k,Date.now())}
    catch{blocked=true;return false}
  }
  const suspend=k=>cool.set(group(k),Date.now()+60000)
  function permit(kind,id,ctx){
    if(kind==='session')return active()
    if(!ctx?.uid||!ctx.sid||!id||tickets.has(id)||tickets.size>=32||!available(kind))return false
    const ticket={id,kind,uid:ctx.uid,sid:ctx.sid,transport:kind==='walk'?ctx.transport??'walk':undefined,at:Date.now()}
    try{
      if(!pending(inspect(),ticket,ticket.at))return false
      meter.charge(kind,ticket.at)
    }catch{blocked=true;return false}
    tickets.set(id,ticket)
    context.enterWith(ticket)
    return true
  }
  // Pace starts, not responses. Queue other users behind the last actual
  // network start and recheck consent, quota reservation and expiry on wake.
  async function pace(lane,signal,checkTicket){
    const prior=waiting.get(lane)??Promise.resolve()
    const next=prior.then(async()=>{
      let delay
      while((delay=(last.get(lane)??0)+gaps[lane]-performance.now())>0)
        await sleep(Math.ceil(delay),null,{signal})
      checkTicket()
      last.set(lane,performance.now())
    })
    waiting.set(lane,next.catch(()=>{}))
    await next
  }
  async function transport(url,opts,requestedMode){
    const ticket=context.getStore()
    check(ticket&&!ticket.sent&&tickets.get(ticket.id)===ticket)
    const {kind,id}=ticket
    ticket.sent=true
    if(kind!=='map_proxy')ticket.maxOutput=validate(ticket,url,opts,credentials,requestedMode)
    await pace(group(kind),opts.signal,()=>{
      check(ready(kind)&&tickets.get(id)===ticket&&!opts.signal.aborted&&
        day(ticket.at)===day(Date.now())&&pending(inspect(),ticket,Date.now()))
    })
    const report=({phases,code,stage,ms})=>{
      if([401,402,403,429].includes(phases.http)||/CERT|SELF_SIGNED|ISSUER|UNABLE_TO_VERIFY|TLS_OR_FAMILY/.test(code))
        suspend(kind)
      // Only aggregate timing and categorical transport diagnostics.
      console.log(JSON.stringify({resource:kind,stage,code,ms,status:phases.http}))
    }
    try{
      return await (kind==='map_proxy'?sendMap(url,opts,credentials,report,mapOrigin):
        network(url,opts,kind,report,kind==='llm'?false:pool))
    }catch(e){
      if(e.http>=400&&e.http<500&&e.http!==408)return new Response(null,{status:e.http})
      throw e
    }
  }
  function measured({input,output,hit}){
    const t=context.getStore()
    check(t?.kind==='llm'&&t.sent&&!t.measured&&tickets.get(t.id)===t&&
      [input,output,hit].every(Number.isSafeInteger)&&input>0&&input<=2000&&
      output>0&&output<=t.maxOutput&&hit>=0&&hit<=input)
    t.measured=true
  }
  const dispatch=Object.freeze({permit,available,suspend,measured,transport,mapTransport:transport,
    finish:id=>tickets.delete(id),
    modelState:()=>available('llm')?'available':ready('llm')?'limit':'disabled'})
  return {limits,dispatch,close(){
    if(closed)return
    closed=true
    tickets.clear()
    context.disable()
    pool.destroy()
    db?.close()
  }}
}
