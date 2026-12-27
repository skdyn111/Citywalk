import {QUICK_WALK_LIMIT} from '../planning/walk-budget.mjs'
import { randomUUID as uuid } from 'node:crypto'
import { check, digest, fresh, id, owns, stale } from './guards.mjs'

const user = Object.freeze({
  text:100, around:30, walk:250, llm:30, location:30, coord_convert:30,
  map_init:10, map_direct:1500, map_proxy:150,
})
const common = {location:1, coord_convert:1, map_init:1, map_direct:150, map_proxy:15}
export const DEFAULT_LIMITS = Object.freeze({
  project:Object.freeze({
    text:1000, around:500, walk:2000, llm:500, location:500, coord_convert:500,
    map_init:200, map_direct:3000, map_proxy:300,
  }),
  user, session:Object.freeze({...user}),
  business:Object.freeze({
    quick:Object.freeze({...common, text:1, around:3, walk:QUICK_WALK_LIMIT, llm:0}),
    itinerary:Object.freeze({...common, text:5, around:4, walk:10, llm:5}),
  }),
})
const resources = Object.keys(user)
const projects = {v103_synthetic:'v103-test',v103_auto:'v103-auto',v103_personal:'v103-personal',v103_h5:'v103-h5'}
const project = db => projects[db.prepare('SELECT env FROM config').get().env]

function caps(input) {
  check(input && Object.keys(input).every(k => resources.includes(k)), 'POLICY', '额度类别无效')
  return Object.fromEntries(resources.map(k => {
    const cap = Object.hasOwn(input,k) ? input[k] : 0
    check(Number.isSafeInteger(cap) && cap >= 0, 'POLICY', '额度应为非负整数')
    return [k,cap]
  }))
}

// Run within the Store's write transaction. Scope creation never updates existing caps.
export function createScope(db, level, subject, limits) {
  const add = db.prepare('INSERT INTO quota_scopes VALUES(?,?,?,?,?)')
  for (const [kind,cap] of Object.entries(limits)) add.run(uuid(),level,subject,kind,cap)
}

export function initPolicy(db, input=DEFAULT_LIMITS) {
  const limits = {
    project:caps(input.project), user:caps(input.user), session:caps(input.session),
    business:{quick:caps(input.business?.quick), itinerary:caps(input.business?.itinerary)},
  }
  const hash = digest(JSON.stringify(limits))
  const {env,policy_hash:prior} = db.prepare('SELECT env,policy_hash FROM config').get()
  if (prior === null) {
    createScope(db,'project',project(db),limits.project)
    db.prepare('UPDATE config SET policy_hash=?').run(hash)
  } else {
    // A resumed Batch1.1 owner DB still pins the original profile. Accept
    // exactly the 9 -> 20 change for new quick bids. Never rewrite config,
    // authenticated history, old bid scopes, or cumulative reservations.
    const ownerUpgrade = env==='v103_personal' && input.business===DEFAULT_LIMITS.business &&
      limits.business.quick.walk===20 && prior===digest(JSON.stringify({...limits,business:{
        ...limits.business,quick:{...limits.business.quick,walk:9}
      }}))
    check(prior === hash || ownerUpgrade, 'POLICY', '库内额度策略不一致，禁止重置', 409)
  }
  return limits
}

function subjects(db, session, bid) {
  const levels = {project:project(db), user:session.quota_alias, session:session.sid}
  if (bid) levels.business = bid
  return levels
}

export function usage(db, session, bid) {
  const result = {}
  const select = db.prepare(`
    SELECT q.resource,q.cap,count(r.dispatch_id) n FROM quota_scopes q
    LEFT JOIN quota_reservations r ON r.scope_id=q.scope_id
    WHERE q.level=? AND q.subject_ref=? GROUP BY q.scope_id`)
  for (const [level,subject] of Object.entries(subjects(db,session,bid))) {
    const rows = select.all(level,subject)
    check(rows.length === resources.length, 'POLICY', '额度范围缺失', 409)
    const used = {}, limits = {}
    for (const {resource,cap,n} of rows) {
      used[resource] = n
      limits[resource] = cap
    }
    result[level] = {used,limits}
  }
  return result
}

export function reserve(db, session, plan, {op,kind,index=1,verifyPlan=false}, now, guiding=false) {
  const {bid,state,revision} = plan
  check(resources.includes(kind) && Number.isSafeInteger(index) && index>=1, 'RESOURCE', '调用类别或序号无效')
  const map = kind.startsWith('map_')
  if(guiding)check(state==='CONFIRMED'&&session.audience==='live'&&['location','coord_convert','walk'].includes(kind),'GUIDE','引导操作无效',403)
  const action = db.prepare('SELECT * FROM operations WHERE bid=? AND op=?').get(bid,id(op))
  stale(action?.revision===revision && (map || guiding ? action.purpose==='map' : action.purpose==='plan' && op===plan.current_op))
  fresh(index > action.last_index)
  const draft = state==='DRAFT' && (kind!=='walk' || plan.mode==='quick' || (verifyPlan===true&&plan.mode==='itinerary'))
  check(guiding || map || draft || (state==='CHECKING' && kind==='walk'), 'LOCKED', '当前状态不能发起该调用', 409)
  const find = db.prepare(`
    SELECT q.scope_id,q.cap,(SELECT count(*) FROM quota_reservations r WHERE r.scope_id=q.scope_id) n
    FROM quota_scopes q WHERE level=? AND subject_ref=? AND resource=?`)
  const scopes = Object.entries(subjects(db,session,bid)).map(([level,subject]) => {
    const row = find.get(level,subject,kind)
    check(row && row.n < row.cap, 'LIMIT', '本次调用的额度已用尽', 429)
    return row.scope_id
  })
  db.prepare('UPDATE operations SET last_index=? WHERE op=?').run(index,op)
  const dispatch = uuid()
  const attempt = map || kind==='location' ? null : uuid()
  if (attempt) {
    const seq = db.prepare('SELECT coalesce(max(seq),0)+1 n FROM attempts WHERE bid=?').get(bid).n
    db.prepare("INSERT INTO attempts VALUES(?,?,?,?,?,'pending')").run(bid,op+'-'+index,attempt,seq,kind)
  }
  const add = db.prepare(`INSERT INTO quota_reservations
    (scope_id,dispatch_id,sid,bid,attempt_id,state,reserved_at) VALUES(?,?,?,?,?,'pending',?)`)
  for (const scope of scopes) add.run(scope,dispatch,session.sid,bid,attempt,now)
  return dispatch
}

export function settle(db, session, dispatch, status, {rejected=false}, now) {
  check(['ok','failed','unknown'].includes(status) && typeof rejected==='boolean')
  const row = db.prepare(`SELECT r.bid,r.attempt_id,a.op,a.kind
    FROM quota_reservations r LEFT JOIN attempts a ON a.attempt_id=r.attempt_id
    JOIN budgets b ON b.id=r.bid AND b.sid=r.sid
    WHERE r.sid=? AND b.uid=? AND r.dispatch_id=?`).get(session.sid,session.uid,id(dispatch))
  owns(row)
  check(!rejected || (status==='failed' && row.kind==='walk'), 'REJECTION', '只登记已确认拒绝的步行请求')
  const update = db.prepare(`UPDATE quota_reservations SET state=?,settled_at=?
    WHERE sid=? AND dispatch_id=? AND state='pending'`).run(status,now,session.sid,dispatch)
  fresh(update.changes===4)
  if (row.attempt_id) {
    const result = db.prepare("UPDATE attempts SET status=? WHERE attempt_id=? AND status='pending'").run(status,row.attempt_id)
    fresh(result.changes===1)
    if (rejected) db.prepare('INSERT INTO rejected_walks VALUES(?,?)').run(row.bid,row.op)
  }
}

export function interrupt(db, bid, now) {
  db.prepare("UPDATE attempts SET status='unknown' WHERE bid=? AND status='pending'").run(bid)
  db.prepare(`UPDATE quota_reservations SET state='unknown',settled_at=max(?,reserved_at)
    WHERE bid=? AND state='pending'`).run(now,bid)
}
