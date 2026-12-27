import {createHmac} from 'node:crypto'
import {closeSync,existsSync,fsyncSync,lstatSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {freeze,requirePolicy as check} from '../release/contract.mjs'

// All limits count attempts, including failures and requests with unknown results.
// map_direct is an SDK bootstrap permission, not a browser tile counter.
const row=(text,around,walk,llm,fix,boots,proxy)=>({
  text,around,walk,llm,location:fix,coord_convert:fix,map_init:boots,map_direct:boots,map_proxy:proxy
})
// The RC4 format check used a separately recorded proxy call. Keep one
// call outside the server's allocation in each period, even after restart.
const proxyReserve=1
export const caps=freeze({
  trial:row(80,65,220,30,30,60,600-proxyReserve),
  day:row(200,200,600,80,100,200,2000-proxyReserve),
  month:row(2100,1900,18000,1000,3000,6000,60000-proxyReserve)
})
// The original four SQLite scopes remain cumulative and cannot be reset on
// restart, new device cookies or moving from trial to public.
export const limits=freeze({
  project:Object.fromEntries(Object.keys(caps.day).map(k=>[k,1_000_000_000])),
  user:row(1200,1000,4800,300,300,900,9000),
  session:row(60,50,180,15,16,40,400),
  business:{quick:row(3,3,20,0,4,20,200),itinerary:row(12,8,20,5,4,20,200)}
})
const zero=()=>row(0,0,0,0,0,0,0)
const stamp=at=>new Date(at+8*3600000).toISOString().slice(0,10)
function signed(data,key){
  check(typeof key==='string'&&/^[0-9a-f]{64}$/.test(key))
  const mac=createHmac('sha256',key).update(JSON.stringify(data)).digest('hex')
  return JSON.stringify({data,mac})
}
export function initialUsage(key){
  return signed({version:1,at:0,trialUsed:zero(),dayUsed:zero(),monthUsed:zero(),total:zero()},key)
}
function syncDir(dir){
  if(process.platform!=='linux')return
  const fd=openSync(dir,'r')
  try{fsyncSync(fd)}finally{closeSync(fd)}
}
export function openUsage(dir,key,mode){
  check(mode==='public'||mode==='trial')
  const file=join(dir,'usage.json'),next=file+'.next'
  function read(){
    const st=lstatSync(file)
    check(st.isFile()&&st.nlink===1&&st.size<8192&&!existsSync(next)&&
      (process.platform!=='linux'||st.uid===process.getuid()&&(st.mode&0o7777)===0o600))
    return readFileSync(file,'utf8')
  }
  let bytes=read(),{data}=JSON.parse(bytes)
  check(data?.version===1&&Number.isSafeInteger(data.at)&&data.at>=0&&signed(data,key)===bytes)
  for(const [field,bound] of Object.entries({dayUsed:caps.day,monthUsed:caps.month,trialUsed:caps.trial,total:limits.project})){
    for(const [k,v] of Object.entries(bound)){
      const n=data[field][k]
      check(Number.isSafeInteger(n)&&n>=0&&n<=v&&n<=data.total[k])
    }
  }
  function window(at){
    check(Number.isSafeInteger(at)&&at>=data.at)
    const current=stamp(at),last=stamp(data.at)
    return {...data,at,dayUsed:current===last?data.dayUsed:zero(),
      monthUsed:current.slice(0,7)===last.slice(0,7)?data.monthUsed:zero()}
  }
  const allowed=(s,k)=>Object.hasOwn(caps.day,k)&&s.dayUsed[k]<caps.day[k]&&s.monthUsed[k]<caps.month[k]&&
    (mode!=='trial'||s.trialUsed[k]<caps.trial[k])&&s.total[k]<limits.project[k]
  function persist(s){
    check(read()===bytes)
    const updated=signed(s,key)
    writeFileSync(next,updated,{flag:'wx',mode:0o600,flush:true})
    renameSync(next,file)
    syncDir(dir)
    bytes=updated
    data=s
    return true
  }
  return {
    totals:()=>({...data.total}),
    // An interrupted reservation or a stale signed file must not return
    // credit. Assign every missing attempt to the current windows, up to cap.
    reconcile(project,at){
      const s=window(at)
      let changed=false
      for(const k of Object.keys(data.total)){
        const n=project[k].used
        check(Number.isSafeInteger(n)&&n>=data.total[k]&&n<=limits.project[k])
        const delta=n-data.total[k]
        if(!delta)continue
        changed=true
        s.total={...s.total,[k]:n}
        for(const [part,bound] of Object.entries(caps)){
          const field=part+'Used'
          s[field]={...s[field],[k]:Math.min(bound[k],s[field][k]+delta)}
        }
      }
      if(changed)persist(s)
    },
    available:(k,at)=>allowed(window(at),k),
    charge(k,at){
      const s=window(at)
      check(allowed(s,k))
      for(const field of ['dayUsed','monthUsed','total',...(mode==='trial'?['trialUsed']:[])])
        s[field]={...s[field],[k]:s[field][k]+1}
      return persist(s)
    }
  }
}
