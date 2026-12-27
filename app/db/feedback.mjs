import { check, id, owns } from './guards.mjs'
import {requireEnded} from './execution.mjs'

const tags = ['history','water','quiet','market','craft','garden']
const dict = obj => obj && Object.getPrototypeOf(obj)===Object.prototype
const current = (provided,actual) => check(provided===actual,'VERSION','评价或设置已更改，请刷新',409)
const likes = {like:1,neutral:0,dislike:-1}

function trip(db,s,tripId) {
  const row = db.prepare('SELECT * FROM trips WHERE uid=? AND id=?').get(s.uid,id(tripId))
  owns(row)
  return row
}

export function profile(db,s) {
  const settings = {}, weights = {}
  if (s.personalize) {
    const items = db.prepare('SELECT pref_key,value FROM user_preferences WHERE uid=?').all(s.uid)
    for (const item of items) settings[item.pref_key] = item.value
    const rows = db.prepare(`SELECT ratings FROM trips WHERE uid=? AND version>0 AND withdrawn=0
      ORDER BY first_feedback`).all(s.uid)
    for (const row of rows) {
      for (const [tag,score] of Object.entries(JSON.parse(row.ratings))) {
        weights[tag] = Number((0.8*(weights[tag]??0)+0.2*score).toFixed(12))
      }
    }
    for (const tag of tags) {
      if (Object.hasOwn(settings,tag)) weights[tag] = likes[settings[tag]]
    }
  }
  return {version:s.version,enabled:!!s.personalize,settings,weights}
}

export function preferences(db,s,{version,enabled,settings={}}) {
  current(version,s.version)
  check(typeof enabled==='boolean' && dict(settings) && (enabled || !Object.keys(settings).length))
  db.prepare('UPDATE users SET personalize=? WHERE uid=?').run(+enabled,s.uid)
  db.prepare('DELETE FROM user_preferences WHERE uid=?').run(s.uid)
  if(!enabled)db.prepare('UPDATE preference_profiles SET selected=0 WHERE uid=? AND selected=1').run(s.uid)
  const add = db.prepare('INSERT INTO user_preferences VALUES(?,?,?)')
  for (const [key,value] of Object.entries(settings)) {
    check(tags.includes(key) && typeof value==='string' && Object.hasOwn(likes,value)
      || key==='pace' && ['brisk','standard','leisurely'].includes(value)
      || key==='avoid_backtrack' && ['yes','no'].includes(value), 'PREFERENCE','偏好选项无效')
    add.run(s.uid,key,value)
  }
  return {version:version+1}
}

// Stay feedback follows the recorded sequence of arrivals, never the current
// target index (which can still be en route when the user ends early).
function arrivedActivities(db,row) {
  const {arrived}=db.prepare("SELECT count(*) arrived FROM operations WHERE bid=? AND walk_action='arrive'").get(row.bid)
  const endMode=db.prepare("SELECT json_extract(draft,'$.endMode') AS mode FROM trip_snapshots WHERE trip_id=?").get(row.id)?.mode
  // Unknown old receipts cannot prove whether the final station was an activity.
  const limit=Math.min(arrived,row.stop_count-(endMode==='free'?0:1))
  return Array.from({length:Math.max(0,limit)},(_,i)=>i+1)
}

function stayFeedback(input,allowed) {
  const valid=(ok,why)=>check(ok,'RATING',why)
  valid(dict(input)&&Object.keys(input).every(k=>['fit','stations'].includes(k))&&
    ['short','right','long'].includes(input.fit)&&Array.isArray(input.stations)&&
    input.stations.length<=allowed.length&&allowed.length>0&&
    (input.fit==='short'||!input.stations.length),'请核对停留时间选项。')
  const used=new Set()
  const stations=input.stations.map(value=>{
    valid(dict(value)&&Object.keys(value).every(k=>['station','minutes'].includes(k))&&
      allowed.includes(value.station)&&!used.has(value.station),'请选择已到达的活动站，同一站只能选一次。')
    used.add(value.station)
    const result={station:value.station}
    if(Object.hasOwn(value,'minutes')){
      valid(Number.isInteger(value.minutes)&&value.minutes>=1&&value.minutes<=1440,'建议停留总时长请填 1 到 1440 的整数分钟，也可以留空。')
      result.minutes=value.minutes
    }
    return result
  }).sort((a,b)=>a.station-b.station)
  return {fit:input.fit,stations}
}

export function feedbackState(db,s,tripId) {
  const row = trip(db,s,tripId)
  const route = db.prepare(`SELECT revision,stars,pace_feel paceFeel,too_much_backtrack tooMuchBacktrack,withdrawn,stay_feedback stay
    FROM route_feedback WHERE trip_id=?`).get(tripId)
  const stayStations=arrivedActivities(db,row)
  return {
    version:row.version,ratings:JSON.parse(row.ratings),withdrawn:!!row.withdrawn,stayStations,
    route:route ? {...route,withdrawn:!!route.withdrawn,stay:route.stay===null?null:stayFeedback(JSON.parse(route.stay),stayStations),
      tooMuchBacktrack:route.tooMuchBacktrack===null ? null : !!route.tooMuchBacktrack} : {revision:0},
  }
}

export function feedback(db,s,{tripId,version,ratings={},withdraw=false}) {
  requireEnded(db,s,tripId)
  const row = trip(db,s,tripId)
  current(version,row.version)
  check(typeof withdraw==='boolean' && dict(ratings))
  const entries = Object.entries(ratings)
  // Omitted tags keep their last confirmed value. Explicit null removes one tag.
  const next = withdraw ? {} : JSON.parse(row.ratings)
  check(withdraw ? version>0 && !row.withdrawn && !entries.length : entries.length>0,
    'RATING','请选择有效的标签评价')
  for (const [tag,value] of entries) {
    check(tags.includes(tag) && (value===null ? Object.hasOwn(next,tag) : [-1,0,1].includes(value)),
      'RATING','请选择有效的标签评价')
    if (value===null) delete next[tag]
    else next[tag] = value
  }
  check(withdraw || Object.keys(next).length>0,'RATING','请使用撤回清空全部主题评价')
  db.prepare(`UPDATE trips SET version=version+1,ratings=?,withdrawn=?,first_feedback=coalesce(first_feedback,?)
    WHERE id=? AND uid=?`).run(JSON.stringify(next),+withdraw,s.version+1,tripId,s.uid)
  db.prepare('INSERT INTO events VALUES(?,?,?)').run(tripId,version+1,+withdraw)
  return {version:version+1}
}

export function routeFeedback(db,s,{tripId,revision,stars,paceFeel,tooMuchBacktrack,stay,withdraw=false}) {
  requireEnded(db,s,tripId)
  const {route,stayStations} = feedbackState(db,s,tripId)
  current(revision,route.revision)
  check(typeof withdraw==='boolean')
  if (withdraw) {
    check(revision>0 && !route.withdrawn && stars==null && paceFeel==null && tooMuchBacktrack==null && stay==null)
    stars=paceFeel=tooMuchBacktrack=stay=null
  } else {
    check([stars,paceFeel,tooMuchBacktrack,stay].some(v=>v!==undefined),'RATING','请选择路线体验')
    if (stars===undefined) stars=route.stars??null
    if (paceFeel===undefined) paceFeel=route.paceFeel??null
    if (tooMuchBacktrack===undefined) tooMuchBacktrack=route.tooMuchBacktrack??null
    if (stay===undefined) stay=route.stay??null
    else if(stay!==null)stay=stayFeedback(stay,stayStations)
    check((stars!==null || paceFeel!==null || tooMuchBacktrack!==null || stay!==null)
      && (stars===null || Number.isInteger(stars) && stars>=1 && stars<=5)
      && [null,'fast','right','slow'].includes(paceFeel)
      && (tooMuchBacktrack===null || typeof tooMuchBacktrack==='boolean'), 'RATING','请核对路线体验选项')
  }
  db.prepare(`INSERT INTO route_feedback(trip_id,revision,stars,pace_feel,too_much_backtrack,withdrawn,stay_feedback) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(trip_id) DO UPDATE SET revision=excluded.revision,stars=excluded.stars,
      pace_feel=excluded.pace_feel,too_much_backtrack=excluded.too_much_backtrack,withdrawn=excluded.withdrawn,
      stay_feedback=excluded.stay_feedback`)
    .run(tripId,revision+1,stars,paceFeel,tooMuchBacktrack===null ? null : +tooMuchBacktrack,+withdraw,stay===null?null:JSON.stringify(stay))
  return {revision:revision+1}
}

export function forget(db,s,tripId) {
  const row = trip(db,s,tripId)
  db.prepare('DELETE FROM trips WHERE id=? AND uid=?').run(tripId,s.uid)
  return row.version>0 && !row.withdrawn
}
