import {themes} from '../planning/client.mjs'
import {canonical,readDraft} from './memory.mjs'
import {canRate} from './execution.mjs'
import * as profiles from './preferences.mjs'

// Only the host's pre-search form may enter this function. An unknown shape
// still gets a receipt, but contributes no form fields. Never accept a route.
function conditions(mode,snapshot){
  if(!snapshot || snapshot.draft?.mode!==mode)return null
  try{
    const draft=canonical(snapshot.draft,{redact:true,located:!!snapshot.located})
    const text=JSON.stringify(draft)
    return text.length<=4096?text:null
  }catch(error){
    if(error.code==='REQUEST')return null
    throw error
  }
}

export function save(db,s,tripId,mode,snapshot){
  const preference=profiles.snapshot(db,s,snapshot?.preference)
  db.prepare('INSERT INTO trip_snapshots(trip_id,draft,preference) VALUES(?,?,?)')
    .run(tripId,conditions(mode,snapshot),preference)
  return preference
}

// Stop index denotes the current target, not an arrival. Count acknowledged
// arrivals, including those before an early stop or interruption.
export function list(db,s){
  const rows=db.prepare(`
    SELECT t.id tripId,t.bid,b.mode,t.walk_state state,t.saved_at savedAt,
      t.started_at startedAt,t.ended_at endedAt,t.stop_count stopCount,
      (SELECT count(*) FROM operations o WHERE o.bid=t.bid AND o.walk_action='arrive') arrivedCount,
      ((t.version>0 AND t.withdrawn=0) OR f.withdrawn IS 0) hasFeedback,
      a.draft,a.preference
    FROM trips t
    JOIN budgets b ON b.uid=t.uid AND b.id=t.bid
    LEFT JOIN trip_snapshots a ON a.trip_id=t.id
    LEFT JOIN route_feedback f ON f.trip_id=t.id
    WHERE t.uid=? ORDER BY t.saved_at DESC,t.rowid DESC`).all(s.uid)
  return rows.map(({preference,...row})=>{
    const draft=row.draft?readDraft(row.draft):null
    const theme=draft?.theme??null
    const prefix=theme==='quiet'?'安静':themes[theme]??''
    const subject=row.mode==='quick'?prefix+'漫步':draft?.activities?.find(a=>a.type==='named_place'&&a.place)?.place||'智能行程'
    const title=subject+' · '+row.tripId.slice(0,8)
    return {...row,draft,theme,title,...profiles.historical(db,s,preference),
      hasFeedback:!!row.hasFeedback,canRate:canRate(row.state)}
  })
}
