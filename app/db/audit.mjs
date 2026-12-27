// Call with a local read-only DatabaseSync. A single read snapshot, no Store startup,
// expiry sweep, recovery or provider calls. Only aggregate results leave this module.
export function auditDatabase(db){
  const ownsTransaction=!db.isTransaction
  if(ownsTransaction)db.exec('BEGIN')
  try{
    const get=sql=>db.prepare(sql).get()
    const count=query=>get('SELECT count(*) n FROM '+query).n
    const tables=count("sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    const integrity=get('PRAGMA integrity_check').integrity_check==='ok'?'ok':'failed'
    const foreignKeyErrors=count('pragma_foreign_key_check')
    const project=Object.fromEntries(db.prepare(`
      SELECT q.resource,q.cap,count(r.dispatch_id) used,
        count(*) FILTER (WHERE r.state='pending') pending,count(*) FILTER (WHERE r.state='ok') ok,
        count(*) FILTER (WHERE r.state='failed') failed,count(*) FILTER (WHERE r.state='unknown') unknown
      FROM quota_scopes q LEFT JOIN quota_reservations r ON q.scope_id=r.scope_id
      WHERE q.level='project' GROUP BY q.scope_id ORDER BY q.resource`).all()
      .map(({resource,...stats})=>[resource,stats]))
    const {reservations,dispatches,pending}=get(`
      SELECT count(*) reservations,count(DISTINCT dispatch_id) dispatches,
        count(DISTINCT dispatch_id) FILTER (WHERE state='pending') pending
      FROM quota_reservations`)
    const overCap=count(`(SELECT q.scope_id FROM quota_scopes q
      JOIN quota_reservations r ON q.scope_id=r.scope_id GROUP BY q.scope_id HAVING count(*)>q.cap)`)
    const invalidDispatches=count(`(SELECT r.dispatch_id FROM quota_reservations r
      JOIN quota_scopes q ON q.scope_id=r.scope_id LEFT JOIN budgets b ON r.bid=b.id
      LEFT JOIN users u ON b.uid=u.uid GROUP BY r.dispatch_id
      HAVING count(*)<>4 OR count(DISTINCT q.level)<>4 OR count(DISTINCT q.resource)<>1
        OR count(DISTINCT r.sid)<>1 OR count(DISTINCT r.bid)<>1 OR count(DISTINCT r.state)<>1
        OR count(DISTINCT r.reserved_at)<>1 OR count(DISTINCT r.settled_at)>1
        OR count(DISTINCT coalesce(r.attempt_id,''))<>1
        OR max(q.level='business' AND q.subject_ref<>r.bid)
        OR max(q.level='session' AND q.subject_ref<>r.sid)
        OR max(q.level='user' AND u.uid IS NOT NULL AND q.subject_ref<>u.quota_alias))`)
    const invalidAttempts=count(`(SELECT a.attempt_id FROM attempts a
      LEFT JOIN quota_reservations r ON a.attempt_id=r.attempt_id
      LEFT JOIN quota_scopes q ON q.scope_id=r.scope_id GROUP BY a.attempt_id
      HAVING count(DISTINCT r.dispatch_id)<>1 OR max(r.state<>a.status OR r.bid<>a.bid OR q.resource<>a.kind))`)
    const invalidReceipts=count(`trips t LEFT JOIN plan_checks p ON p.bid=t.bid
      LEFT JOIN budgets b ON b.id=t.bid LEFT JOIN route_feedback f ON f.trip_id=t.id
      WHERE p.state IS NOT 'CONFIRMED' OR b.uid IS NOT t.uid
        OR (f.trip_id IS NOT NULL AND t.walk_state NOT IN ('FINISHED','ENDED_EARLY'))`)
    const version=get('PRAGMA user_version').user_version
    const schemaOK=version===2&&tables===14||version===3&&tables===16||
      version===4&&tables===17&&count('trip_snapshots')===count('trips')||
      [5,6].includes(version)&&tables===19&&count('trip_snapshots')===count('trips')&&
      // Only v6 separates active DIY profiles from permission for historical learning.
      (version===6||count('preference_profiles p JOIN users u ON u.uid=p.uid WHERE u.personalize=0 AND p.selected=1')===0)&&
      count(`preference_profiles p WHERE NOT EXISTS (SELECT 1 FROM preference_criteria c WHERE c.profile_id=p.id)`)===0&&
      count(`(SELECT uid FROM preference_profiles WHERE selected=1 GROUP BY uid HAVING count(*)>1)`)===0&&
      count(`user_preferences x JOIN users u ON x.uid=u.uid WHERE u.personalize=0`)===0
    const ok=schemaOK&&integrity==='ok'&&foreignKeyErrors===0&&overCap===0&&invalidDispatches===0
      &&invalidAttempts===0&&invalidReceipts===0&&reservations===dispatches*4
      &&Object.values(project).reduce((total,row)=>total+row.used,0)===dispatches
    return {ok,integrity,tables,foreignKeyErrors,project,reservations,dispatches,pending,
      attempts:count('attempts'),receipts:count('trips'),routeRatings:count('route_feedback WHERE withdrawn=0'),
      overCap,invalidDispatches,invalidAttempts,invalidReceipts}
  } finally {
    if(ownsTransaction&&db.isTransaction)db.exec('ROLLBACK')
  }
}
