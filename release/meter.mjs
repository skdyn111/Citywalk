// SQLite is the authority for calls. This high-water mark is outside the project
// tree so that rolling back a database alone cannot restore an old allowance.
import {createHmac} from 'node:crypto'
import {cost,canonical,requirePolicy as check} from './contract.mjs'

function envelope(data,key) {
  return {data,mac:createHmac('sha256',key).update(JSON.stringify(data)).digest('hex')}
}
function checkTotals(terms,used,floor) {
  const caps=terms.limits.project
  check(Object.keys(used).length===Object.keys(caps).length)
  for (const [k,cap] of Object.entries(caps))
    check(Number.isSafeInteger(used[k]) && used[k]>=(floor?floor[k]:0) && used[k]<=cap)
  check(cost(used)<=terms.maxMicro && used.llm*2000<=terms.inputTokens && used.llm*1000<=terms.outputTokens)
}
export function openMeter({bytes,key,grant,terms,now,dbUsage,save}) {
  const prior=canonical(bytes)
  const zero=Object.fromEntries(Object.keys(terms.limits.project).map(k=>[k,0]))
  let state
  if (!dbUsage) {
    // Provisioned once by the operator. Absence is never interpreted as zero.
    check(JSON.stringify(prior)===JSON.stringify({initial:grant}))
    state={grant,used:zero,at:now,held:false,stopped:false}
  } else {
    const {data,mac}=prior
    check(data.grant===grant && mac===envelope(data,key).mac && data.stopped===false &&
      Number.isSafeInteger(data.at) && data.at<=now && typeof data.held==='boolean')
    checkTotals(terms,data.used)
    checkTotals(terms,dbUsage,data.used)
    state={...data,used:dbUsage,held:data.held||dbUsage.llm>data.used.llm}
  }
  function update(at,patch) {
    check(Number.isSafeInteger(at) && at>=state.at && !state.stopped)
    state={...state,...patch,at}
    save(Buffer.from(JSON.stringify(envelope(state,key))))
  }
  update(now,{})
  // The single-owner profile adds capped, free-only SDK reservations.
  const available=kind=>Object.hasOwn(terms.unit,kind) && !state.stopped && !(kind==='llm' && state.held) &&
    state.used[kind]<terms.limits.project[kind] && cost(state.used)+terms.unit[kind]<=terms.maxMicro
  return Object.freeze({
    available, held:()=>state.held, at:()=>state.at,
    reserve(kind,used,at) {
      check(available(kind))
      checkTotals(terms,used,state.used)
      check(used[kind]>state.used[kind])
      // A pending model call stays held on restart or uncertain completion.
      update(at,{used,held:state.held||used.llm>state.used.llm})
    },
    modelSettled(at) { check(state.held);update(at,{held:false}) },
    stop(at) { if (!state.stopped) update(Math.max(state.at,at),{stopped:true}) }
  })
}

export function readTotals(db,terms) {
  check(db.prepare('SELECT env FROM config').get().env==='v103_h5')
  const rows=db.prepare(`SELECT q.resource AS kind,q.cap,count(r.dispatch_id) AS n
    FROM quota_scopes q LEFT JOIN quota_reservations r ON q.scope_id=r.scope_id
    WHERE q.level='project' GROUP BY q.scope_id`).all()
  const caps=terms.limits.project
  check(rows.length===Object.keys(caps).length && rows.every(r=>caps[r.kind]===r.cap))
  const used=Object.fromEntries(rows.map(r=>[r.kind,r.n]))
  checkTotals(terms,used)
  return used
}

// Require the four committed rows behind this exact dispatch, also after QPS waiting.
export function pending(db,{id,kind,uid,sid},now) {
  const row=db.prepare(`SELECT count(*) n,count(DISTINCT q.level) levels
    FROM quota_reservations r JOIN quota_scopes q ON q.scope_id=r.scope_id
    JOIN sessions s ON s.sid=r.sid JOIN users u ON u.uid=s.uid
    JOIN budgets b ON b.id=r.bid AND b.sid=s.sid AND b.uid=s.uid
    WHERE r.dispatch_id=? AND r.sid=? AND s.uid=? AND q.resource=?
    AND r.state='pending' AND r.reserved_at<=? AND s.state='open' AND s.expires_at>? AND s.audience='live'
    AND (q.level='project' OR q.level='business' AND q.subject_ref=r.bid
      OR q.level='session' AND q.subject_ref=r.sid OR q.level='user' AND q.subject_ref=u.quota_alias)`)
    .get(id,sid,uid,kind,now,now)
  return row.n===4 && row.levels===4
}
