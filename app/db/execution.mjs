import {check, fresh, id, owns} from './guards.mjs'

// Called only in a Store transaction. No request timestamps, points, routes or labels.
const fields = `SELECT t.id tripId,t.bid,t.saved_at,t.walk_state state,t.walk_version version,
  t.stop_count stopCount,t.stop_index idx,t.walk_expires expiresAt,
  t.started_at startedAt,t.ended_at endedAt
  FROM trips t JOIN budgets b ON t.bid=b.id WHERE t.uid=? AND b.uid=t.uid AND b.sid=?`

export const canRate = state => state==='FINISHED' || state==='ENDED_EARLY'
const output = ({bid,saved_at,idx,...row}) => ({...row,index:idx,canRate:canRate(row.state)})
function find(db,s,tripId) {
  const row = db.prepare(fields+' AND t.id=?').get(s.uid,s.sid,id(tripId))
  owns(row)
  return row
}

export function read(db,s,tripId) { return output(find(db,s,tripId)) }
export function latest(db,s) {
  const row = db.prepare(fields+' ORDER BY t.saved_at DESC,t.rowid DESC LIMIT 1').get(s.uid,s.sid)
  return row ? output(row) : null
}
export function requireEnded(db,s,tripId) {
  // A completed receipt belongs to the guest. Advancing a walk still requires the original session.
  const row = db.prepare('SELECT walk_state FROM trips WHERE uid=? AND id=?').get(s.uid,id(tripId))
  owns(row)
  check(canRate(row.walk_state),'NOT_ENDED','行程完成或提前结束后才可评价。',409)
}

export function save(db,s,tripId,bid,now,walk) {
  check(!db.prepare('SELECT 1 FROM trips WHERE uid=? AND ended_at IS NULL').get(s.uid),
    'WALK_ACTIVE','请先继续、结束或取消当前行程。',409)
  // Legacy callers can keep their minimal receipt. No inferred itinerary or feedback right.
  if (walk!==undefined) {
    check(walk && Object.getPrototypeOf(walk)===Object.prototype &&
      Object.keys(walk).every(k=>['stopCount','expiresAt'].includes(k)) &&
      Number.isInteger(walk.stopCount) && walk.stopCount>=1 && walk.stopCount<=9 &&
      Number.isSafeInteger(walk.expiresAt) && walk.expiresAt>now && walk.expiresAt<=s.expires_at,
      'EXECUTION','请检查本次行程的站点数量与有效期。')
  }
  db.prepare(`INSERT INTO trips(id,uid,bid,saved_at,walk_state,stop_count,walk_expires,ended_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(tripId,s.uid,bid,now,walk?'CONFIRMED':'EXPIRED',
      walk?.stopCount??0,walk?.expiresAt??now,walk?null:now)
}

export function expire(db,now,all=false) {
  db.prepare(`UPDATE trips SET walk_state='EXPIRED',walk_version=walk_version+1,
    ended_at=max(?,coalesce(started_at,saved_at))
    WHERE ended_at IS NULL AND (walk_expires<=? OR ?=1)`).run(now,now,+all)
}

export function advance(db,s,now,data) {
  check(data && Object.getPrototypeOf(data)===Object.prototype &&
    Object.keys(data).every(k=>['tripId','op','version','action'].includes(k)))
  const {tripId,op,version,action} = data
  const row = find(db,s,tripId)
  check(typeof action==='string' && Number.isSafeInteger(version) && version>=0)
  const prior = db.prepare('SELECT bid,walk_action,walk_version FROM operations WHERE op=?').get(id(op))
  if (prior) {
    fresh(prior.bid===row.bid && prior.walk_action===action && prior.walk_version===version)
    return output(row)
  }
  check(row.state!=='EXPIRED','EXPIRED','本次执行已过期。',410)
  check(version===row.version,'VERSION','执行进度已更新，请刷新。',409)
  check(row.endedAt===null,'LOCKED','本次行程已经结束。',409)
  check(now>=(row.startedAt??row.saved_at),'CLOCK','时间异常，暂停处理。',409)
  const walking = row.state==='WALKING', arrived = row.state==='ARRIVED'
  const last = row.idx===row.stopCount
  let next, index = row.idx, started = row.startedAt
  if (action==='start' && row.state==='CONFIRMED') {
    next='WALKING'
    index=1
    started=now
  } else if (action==='arrive' && walking) next='ARRIVED'
  else if (action==='next' && arrived && !last) {
    next='WALKING'
    index++
  } else if (action==='finish' && arrived && last) next='FINISHED'
  else if (action==='early' && (walking || arrived)) next='ENDED_EARLY'
  else if (action==='cancel') next='CANCELLED'
  else check(false,'STEP','操作与当前行程进度不一致。',409)

  const recorded = db.prepare(`INSERT INTO operations(bid,op,revision,purpose,walk_version,walk_action)
    SELECT bid,?,revision,'execution',?,? FROM plan_checks WHERE bid=? AND state='CONFIRMED'`)
    .run(op,version,action,row.bid)
  fresh(recorded.changes===1)
  const ended = next==='CANCELLED' || canRate(next) ? now : null
  const updated = db.prepare(`UPDATE trips SET walk_state=?,walk_version=walk_version+1,stop_index=?,
    started_at=?,ended_at=? WHERE id=? AND walk_version=? AND ended_at IS NULL`)
    .run(next,index,started,ended,tripId,version)
  fresh(updated.changes===1)
  return read(db,s,tripId)
}
