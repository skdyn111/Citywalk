// Only called by Store inside a checked, synchronous user transaction.
import {randomUUID,randomBytes} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {validQuickMinutes} from '../planning/client.mjs'
import {privateTurn} from '../planning/turn-input.mjs'
import {check,digest,id,owns,stale} from './guards.mjs'
import * as profiles from './preferences.mjs'

const day=86_400_000
const token=()=>randomBytes(32).toString('base64url')
const fields='mode date depart start endMode end minutes theme earliest target latest maxWalk maxSpend avoidPaid avoidPeak avoidCrowd transport reserveMinutes activities durationMinutes orderPolicy latestSource'.split(' ')
const activityFields='id place stay from to visit required type searchScope staySource action activityType'.split(' ')
// Short, local vocabulary only. The model can echo a whole utterance in action.
const goals=[
  '打卤面','炸酱面','牛肉面','刀削面','热干面','重庆小面','阳春面','拉面','拌面','吃面',
  '吃早饭','吃早餐','吃午饭','吃午餐','吃晚饭','吃晚餐','吃饭','用餐','喝咖啡','喝奶茶',
  '买菜','购物','买水果','买水','买药','买书','拍照','摄影','看展','逛胡同','休息',
]
const valid=(ok,message='请核对要保存的出行条件。')=>check(ok,'REQUEST',message,422)
const shape=(v,list)=>valid(v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).every(k=>list.includes(k)))
const clock=(s='',next=true)=>{
  valid(typeof s==='string'&&/^(?:\+1 )?(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)&&(next||s.length===5))
  return s
}
const optional=s=>s==null||s===''?'':clock(s)
function label(value,redact){
  const input=typeof value==='string'?value.trim():''
  const compact=input.replace(/[ \-·()（）]/g,'')
  const safe=input.length>0&&input.length<=60&&/^[\p{Script=Han}A-Za-z0-9·()（） \-]+$/u.test(input)
    &&/[\p{Script=Han}A-Za-z]/u.test(input)&&!privateTurn(compact)
    &&!/B[A-Z0-9]{9,}|定位|我的位置|设备位置|当前位置|我住|单元|手机|经纬度|我要|我想|请帮|(?:今天|明天|后天|今晚|上午|早上|下午|晚上).*(?:从|去|点|出发)/i.test(compact)
  if(!safe&&redact)return ''
  valid(safe,'只能保存公开地名或活动类别。请勿输入定位、住址或联系方式。')
  return input
}

// Reconstruct each value. Never spread a request/model/POI object or serialize client-provided IDs.
export function canonical(d,{redact=false,located=false}={}){
  shape(d,fields)
  valid(['quick','itinerary'].includes(d.mode)&&['free','return','fixed','nearby'].includes(d.endMode))
  const cycling=d.mode==='quick'&&['bike','shared'].includes(d.transport)
  valid(cycling?Number.isInteger(d.reserveMinutes)&&d.reserveMinutes>=0&&d.reserveMinutes<=60&&d.reserveMinutes<d.minutes:
    (d.transport==='walk'||d.mode==='quick'&&d.transport==='transit')&&(d.reserveMinutes===undefined||d.reserveMinutes===0))
  valid(d.endMode!=='nearby'||d.end==='地铁站')
  valid(typeof d.date==='string'&&/^\d{4}-\d\d-\d\d$/.test(d.date)&&Number.isFinite(Date.parse(d.date))
    &&new Date(d.date).toISOString().slice(0,10)===d.date)
  valid(['history','water','quiet','market','craft','garden'].includes(d.theme))
  const quick=d.mode==='quick'
  valid(Array.isArray(d.activities)&&(quick?d.activities.length===0:d.activities.length>=1&&d.activities.length<=4))
  valid(quick?validQuickMinutes(d.minutes):d.minutes==null||Number.isSafeInteger(d.minutes)&&d.minutes>=0&&d.minutes<=1440)
  valid(d.durationMinutes==null||Number.isSafeInteger(d.durationMinutes)&&d.durationMinutes>=1&&d.durationMinutes<=1440)
  valid(d.orderPolicy==null||['fixed','flexible'].includes(d.orderPolicy))
  valid(d.latestSource==null||['derived','user'].includes(d.latestSource))
  const result={
    mode:d.mode,date:d.date,depart:clock(d.depart,false),start:located?'':label(d.start,redact),endMode:d.endMode,
    end:d.endMode==='fixed'?label(d.end,redact):d.endMode==='nearby'?'地铁站':'',theme:d.theme,transport:d.transport,
    ...(cycling?{reserveMinutes:d.reserveMinutes}:{}),
    earliest:optional(d.earliest),target:optional(d.target),latest:optional(d.latest),
  }
  for(const k of ['minutes','durationMinutes','orderPolicy','latestSource'])if(d[k]!=null)result[k]=d[k]
  for(const key of ['maxWalk','maxSpend']){
    valid(d[key]==null||Number.isFinite(d[key])&&d[key]>=0&&d[key]<=1_000_000)
    result[key]=d[key]??null
  }
  // Tolerate boolean switches from an older form without carrying them forward.
  for(const key of ['avoidPaid','avoidPeak','avoidCrowd'])valid(d[key]===undefined||typeof d[key]==='boolean')
  result.avoidPaid=d.avoidPaid===true
  result.activities=d.activities.map((a,i)=>{
    shape(a,activityFields)
    valid(Number.isInteger(a.stay)&&a.stay>=0&&a.stay<=1440&&(a.stay>0||a.visit==='pass')&&typeof a.required==='boolean')
    valid(['inside','outside','pass'].includes(a.visit))
    valid(a.type==null||['named_place','category'].includes(a.type))
    valid(a.searchScope==null||['along_route','near_start','near_end'].includes(a.searchScope))
    valid(a.staySource==null||['user','suggested'].includes(a.staySource))
    const item={id:'a'+(i+1),place:label(a.place,redact),stay:a.stay,from:optional(a.from),to:optional(a.to),visit:a.visit,required:a.required}
    for(const key of ['type','searchScope','staySource'])if(a[key]!=null)item[key]=a[key]
    const goal=typeof a.action==='string'&&goals.find(word=>a.action.includes(word))
    if(goal)item.action=goal
    if(a.activityType!=null){valid(['meal','shopping','rest','culture','observe','other'].includes(a.activityType));item.activityType=a.activityType}
    return item
  })
  return result
}

export function expires(db,s,now){
  return db.prepare('SELECT expires_at FROM guest_credentials WHERE uid=? AND audience=? AND issued_at<=? AND expires_at>? AND revoked_at IS NULL')
    .get(s.uid,s.audience,now,now)?.expires_at??null
}

export function selectRetention(db,s,now,enable){
  if(!enable){
    db.prepare('UPDATE guest_credentials SET token_hash=NULL,revoked_at=? WHERE uid=? AND revoked_at IS NULL').run(now,s.uid)
    return null
  }
  check(expires(db,s,now)===null,'MEMORY_ACTIVE','本设备已开启保留。',409)
  const secret=token(),until=now+30*day
  check(Number.isSafeInteger(until))
  db.prepare('INSERT INTO guest_credentials(uid,token_hash,audience,issued_at,expires_at) VALUES(?,?,?,?,?) '+
    'ON CONFLICT(uid) DO UPDATE SET token_hash=excluded.token_hash,issued_at=excluded.issued_at,expires_at=excluded.expires_at,revoked_at=NULL')
    .run(s.uid,digest(secret),s.audience,now,until)
  return secret
}

export function rotate(db,secret,audience,now){
  if(typeof secret!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(secret))return null
  const replacement=token()
  const row=db.prepare('UPDATE guest_credentials SET token_hash=? WHERE token_hash=? AND audience=? '+
    'AND issued_at<=? AND expires_at>? AND revoked_at IS NULL RETURNING uid,expires_at expiresAt')
    .get(digest(replacement),digest(secret),audience,now,now)
  return row?{...row,secret:replacement}:null
}

const select='SELECT request_id requestId,trip_id linkedTripId,draft,preference,status,version,created_at createdAt,updated_at updatedAt,expires_at expiresAt FROM walk_requests WHERE uid=?'
// Do not run historical trips through the current form validator: redacted
// starts and old optional fields are legitimate archive values.
export function readDraft(text){
  const {avoidPeak,avoidCrowd,...draft}=JSON.parse(text)
  return draft
}

function sameConditions(row,draft,preference){
  if(!profiles.sameSnapshot(row.preference,preference))return false
  try{
    return isDeepStrictEqual(canonical(readDraft(row.draft)),draft)
  }catch(error){
    // An unrecognized historic form cannot bind, but should not block a new save.
    if(error.code==='REQUEST')return false
    throw error
  }
}

const fromDb=(db,s,{draft,preference,...row})=>({...row,draft:readDraft(draft),
  ...profiles.historical(db,s,preference)})
export function state(db,s,now){
  const expiresAt=expires(db,s,now)
  const requests=db.prepare(select+' ORDER BY updated_at DESC,rowid DESC').all(s.uid).map(row=>fromDb(db,s,row))
  return {enabled:expiresAt!==null,expiresAt,requests}
}

function owned(db,s,{requestId,version}){
  const row=db.prepare(select+' AND request_id=?').get(s.uid,id(requestId))
  owns(row)
  stale(row.version===version)
  return row
}

export function change(db,s,now,action,data){
  let key
  if(action==='save'){
    shape(data,['draft','consent','preference'])
    const until=expires(db,s,now)
    check(until!==null&&data.consent===true,'CONSENT','请主动开启本设备保留，并确认要保存的公开出行条件。',403)
    const draft=canonical(data.draft)
    const when=Date.parse(draft.date+'T'+draft.depart+':00+08:00')
    valid(when>now&&when<until,'请选未来且早于本设备保留截止的北京出发时间。')
    const text=JSON.stringify(draft)
    const preference=data.preference==null?null:JSON.stringify(profiles.resolve(db,s,data.preference))
    // A user has at most 20 requests. Compare normalized copies so a legacy
    // encoding of the same conditions cannot consume another slot.
    const prior=db.prepare(select+" AND status IN ('pending','recheck') AND draft=? AND preference IS ?").get(s.uid,text,preference)
      ??db.prepare(select).all(s.uid).find(row=>
        ['pending','recheck'].includes(row.status)&&sameConditions(row,draft,preference))
    if(prior)return {request:fromDb(db,s,prior),memory:state(db,s,now)}
    valid(db.prepare('SELECT count(*) n FROM walk_requests WHERE uid=?').get(s.uid).n<20,'最多保留 20 份出行条件，请先删除不需要的计划。')
    key=randomUUID()
    db.prepare("INSERT INTO walk_requests(request_id,uid,draft,preference,status,created_at,updated_at,expires_at) VALUES(?,?,?,?,'pending',?,?,?)")
      .run(key,s.uid,text,preference,now,now,Math.min(when+day,until))
  }else{
    shape(data,['requestId','version'])
    const row=owned(db,s,data)
    key=row.requestId
    if(action==='delete'){
      db.prepare('DELETE FROM walk_requests WHERE uid=? AND request_id=?').run(s.uid,key)
    }else{
      valid(action==='restore'||action==='cancel')
      check(['pending','recheck'].includes(row.status),'REQUEST_STATE','该计划已执行或取消。',409)
      db.prepare('UPDATE walk_requests SET status=?,version=version+1,updated_at=? WHERE uid=? AND request_id=?')
        .run(action==='restore'?'recheck':'cancelled',now,s.uid,key)
    }
  }
  const memory=state(db,s,now)
  return {request:memory.requests.find(r=>r.requestId===key)??null,memory}
}

// A saved condition is never a planning permission. The host still resolves and verifies every leg.
export function match(db,s,ref,draft,preference){
  const row=owned(db,s,ref)
  check(row.status==='recheck'&&sameConditions(row,canonical(draft),profiles.snapshot(db,s,preference)),'REQUEST_CHANGED',
    '原计划已变化。可重新恢复或作为新需求规划。',409)
  return {requestId:row.requestId,version:row.version}
}

export function attach(db,s,now,ref,tripId,preference){
  const row=owned(db,s,ref)
  stale(row.status==='recheck')
  check(profiles.sameSnapshot(row.preference,preference),'REQUEST_CHANGED','方案已改变，请重新核对出行条件。',409)
  db.prepare("UPDATE walk_requests SET status='in_progress',trip_id=?,updated_at=?,version=version+1 WHERE uid=? AND request_id=?")
    .run(tripId,now,s.uid,row.requestId)
}
