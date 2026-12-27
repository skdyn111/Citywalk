import { randomBytes, randomUUID as uuid } from 'node:crypto'
import { openDatabase, transaction } from './migrate.mjs'
import { check, digest, fresh, id, owns, stale } from './guards.mjs'
import * as ledger from './ledger.mjs'
import * as ratings from './feedback.mjs'
import * as profiles from './preferences.mjs'
import * as execution from './execution.mjs'
import * as memory from './memory.mjs'
import * as snapshots from './snapshots.mjs'
export { DEFAULT_LIMITS } from './ledger.mjs'

const next = {
  DRAFT:['DRAFT','READY','FAILED','REVOKED'],
  READY:['READY','DRAFT','CHECKING','FAILED','REVOKED'],
  CHECKING:['CHECKING','GRANTED','FAILED','REVOKED'],
  GRANTED:['FAILED','REVOKED'],
}
const active = "('DRAFT','READY','CHECKING','GRANTED')"
const authCheck = ok => check(ok,'SESSION','会话无效或已过期',401)
const projectRef = ({bid,mode,state,revision,expires,profile_version:profileVersion}) =>
  ({bid,mode,state,revision,expires,profileVersion})
const receipts = (progress=false) => `SELECT t.id tripId,t.bid,b.mode${progress?',t.walk_state state':''} FROM trips t JOIN budgets b ON b.id=t.bid
  WHERE b.uid=? AND t.uid=b.uid`

export class Store {
  #db
  #clock
  #limits
  #sessionMs
  #sessionUntil
  #planMs
  #audiences
  #allowMemory
  #publicService
  #contexts = new WeakSet()

  constructor(file,{clock=Date.now,limits,sessionMs=7_200_000,sessionUntil=Infinity,planMs=600_000,authorized=false,audience,publicService=false}={}) {
    check(typeof clock==='function' && [sessionMs,planMs].every(ms=>Number.isSafeInteger(ms) && ms>0))
    this.#clock = clock
    check(sessionUntil===Infinity||Number.isSafeInteger(sessionUntil))
    this.#sessionUntil = sessionUntil
    this.#sessionMs = sessionMs
    this.#planMs = planMs
    if (authorized===true && ['auto','personal','h5'].includes(audience)) {
      check(limits && typeof limits==='object','POLICY','真实库必须明确指定专场额度')
    }
    this.#db = openDatabase(file,{authorized,audience,publicService})
    this.#publicService=publicService
    this.#allowMemory = !authorized||audience==='personal'||audience==='auto'||audience==='h5'
    this.#audiences = authorized ? ['live'] : file===':memory:' ? ['tech','demo','live'] : ['tech','demo']
    try {
      this.#limits = transaction(this.#db, () => ledger.initPolicy(this.#db,limits))
    } catch (error) {
      this.close()
      throw error
    }
  }

  close() { this.#db.close() }
  #q(sql) { return this.#db.prepare(sql) }

  // Commit expiry cleanup even when the requested action can no longer proceed.
  #run(fn) {
    const result = transaction(this.#db, () => {
      const now = this.#clock()
      check(Number.isSafeInteger(now) && now>=0 && Number.isSafeInteger(now+Math.max(this.#sessionMs,this.#planMs)))
      this.#sweep(now)
      this.#db.exec('SAVEPOINT action')
      try {
        const value = fn(now)
        this.#db.exec('RELEASE action')
        return {value}
      } catch (error) {
        this.#db.exec('ROLLBACK TO action; RELEASE action')
        return {error}
      }
    })
    if (result.error) throw result.error
    return result.value
  }

  #context(fields) {
    this.#contexts.add(fields)
    return Object.freeze(fields)
  }

  #open(uid,audience,now,until=Infinity) {
    const token = randomBytes(32).toString('base64url')
    const sid = uuid(), expiresAt = Math.min(now+this.#sessionMs,this.#sessionUntil,until)
    authCheck(expiresAt>now)
    this.#q("INSERT INTO sessions VALUES(?,?,?,?,?,'open',?)").run(sid,uid,digest(token),now,expiresAt,audience)
    ledger.createScope(this.#db,'session',sid,this.#limits.session)
    return this.#context({uid,sid,expiresAt,token,audience})
  }

  createSession(audience='tech') {
    authCheck(this.#audiences.includes(audience))
    return this.#run(now => {
      const uid = uuid(), alias = uuid()
      this.#q('INSERT INTO users(uid,quota_alias,created) VALUES(?,?,?)').run(uid,alias,now)
      ledger.createScope(this.#db,'user',alias,this.#limits.user)
      return this.#open(uid,audience,now)
    })
  }

  #memoryCheck(audience) {
    check(this.#allowMemory && audience!=='tech' && this.#audiences.includes(audience),
      'FEATURE','该入口未启用设备保留。',403)
  }

  restoreSession(secret,audience) {
    this.#memoryCheck(audience)
    return this.#run(now=>{
      const rotated=memory.rotate(this.#db,secret,audience,now)
      if(!rotated)return null
      const {uid,expiresAt}=rotated
      const prior=this.#q("SELECT sid FROM sessions WHERE uid=? AND state='open'").get(uid)
      if(prior)this.#end(uid,'closed',now)
      const ctx=this.#open(uid,audience,now,expiresAt)
      return {ctx,priorSid:prior?.sid,secret:rotated.secret,expiresAt}
    })
  }

  memory(ctx) {
    return this.#as(ctx,(s,now)=>memory.state(this.#db,s,now))
  }

  retention(ctx,enable,data) {
    this.#memoryCheck(ctx.audience)
    check(typeof enable==='boolean'&&data?.consent===true&&Object.keys(data).length===1,
      'CONSENT','请确认是否在本设备保留。',403)
    return this.#as(ctx,(s,now)=>{
      const secret=memory.selectRetention(this.#db,s,now,enable)
      return {secret,memory:memory.state(this.#db,s,now)}
    })
  }

  requests(ctx,action,data) {
    this.#memoryCheck(ctx.audience)
    return this.#as(ctx,(s,now)=>memory.change(this.#db,s,now,action,data))
  }

  matchRequest(ctx,ref,draft,preference=null) {
    this.#memoryCheck(ctx.audience)
    return this.#as(ctx,s=>memory.match(this.#db,s,ref,draft,preference))
  }

  auth(token,audience='tech',{renew=false}={}) {
    authCheck(this.#audiences.includes(audience))
    authCheck(typeof token==='string' && /^[A-Za-z0-9_-]{43}$/.test(token))
    return this.#run(now => {
      const row = this.#q(`SELECT uid,sid,expires_at expiresAt,audience FROM sessions
        WHERE state='open' AND token_hash=? AND opened_at<=? AND expires_at>? AND audience=?`).get(digest(token),now,now,audience)
      authCheck(row)
      if(renew&&row.expiresAt-now<=this.#sessionMs/2){
        const deadline=memory.expires(this.#db,row,now)??Infinity
        const next=Math.min(now+this.#sessionMs,this.#sessionUntil,deadline)
        if(next>row.expiresAt){
          this.#q("UPDATE sessions SET expires_at=? WHERE sid=? AND state='open'").run(next,row.sid)
          row.expiresAt=next
        }
      }
      return this.#context({...row})
    })
  }

  #as(ctx,fn) {
    authCheck(this.#contexts.has(ctx))
    return this.#run(now => {
      const session = this.#q(`SELECT s.*,u.quota_alias,u.version,u.personalize FROM sessions s JOIN users u ON u.uid=s.uid
        WHERE s.state='open' AND s.uid=? AND s.sid=? AND s.opened_at<=? AND s.expires_at>?`).get(ctx.uid,ctx.sid,now,now)
      authCheck(session && session.audience===ctx.audience)
      return fn(session,now)
    })
  }

  #end(uid,reason,now) {
    this.#q("UPDATE sessions SET state=?,token_hash=NULL WHERE uid=? AND state='open'").run(reason,uid)
    if(reason!=='revoked' && this.#q('SELECT 1 FROM guest_credentials WHERE uid=? AND revoked_at IS NULL AND expires_at>?').get(uid,now)){
      for(const {bid} of this.#q("SELECT bid FROM trips WHERE uid=? AND ended_at IS NULL").all(uid))ledger.interrupt(this.#db,bid,now)
      // Close every live capability. Keep only user-owned history and cumulative user/project scopes.
      for(const {bid} of this.#q(`SELECT p.bid FROM plan_checks p JOIN budgets b ON p.bid=b.id
        WHERE b.uid=? AND p.state IN ${active}`).all(uid))this.#stop(bid,'REVOKED',now)
      this.#q("UPDATE trips SET walk_state='EXPIRED',walk_version=walk_version+1,ended_at=max(?,coalesce(started_at,saved_at)) WHERE uid=? AND ended_at IS NULL")
        .run(now,uid)
      return
    }
    for (const {id:bid} of this.#q('SELECT id FROM budgets WHERE uid=?').all(uid)) {
      ledger.interrupt(this.#db,bid,now)
      this.#q('DELETE FROM plan_checks WHERE bid=?').run(bid)
      this.#q('DELETE FROM operations WHERE bid=?').run(bid)
      // The composite child key in rejected_walks follows the update.
      this.#q("UPDATE attempts SET op='audit-'||attempt_id WHERE bid=?").run(bid)
    }
    // Visitors who opened a page without consuming any resource leave no
    // accounting history. Reclaim their empty scopes without touching a
    // single pending, settled or uncertain reservation.
    if(this.#publicService&&!this.#q(`SELECT 1 FROM sessions s JOIN quota_reservations r ON r.sid=s.sid
      WHERE s.uid=? LIMIT 1`).get(uid)){
      this.#q("DELETE FROM quota_scopes WHERE level='business' AND subject_ref IN (SELECT id FROM budgets WHERE uid=?)").run(uid)
      this.#q("DELETE FROM quota_scopes WHERE level='session' AND subject_ref IN (SELECT sid FROM sessions WHERE uid=?)").run(uid)
      this.#q("DELETE FROM quota_scopes WHERE level='user' AND subject_ref=(SELECT quota_alias FROM users WHERE uid=?)").run(uid)
      this.#q('DELETE FROM budgets WHERE uid=?').run(uid)
      this.#q('DELETE FROM sessions WHERE uid=?').run(uid)
    }
    this.#q('DELETE FROM users WHERE uid=?').run(uid)
  }

  erase(ctx) { this.#as(ctx,(s,now)=>this.#end(s.uid,'revoked',now)) }
  logout(ctx) { this.#as(ctx,(s,now)=>this.#end(s.uid,'closed',now)) }

  #stop(bid,state,now) {
    ledger.interrupt(this.#db,bid,now)
    this.#q(`UPDATE plan_checks SET state=?,confirm_hash=NULL WHERE bid=? AND state IN ${active}`).run(state,bid)
  }

  #sweep(now) {
    execution.expire(this.#db,now)
    this.#q('DELETE FROM walk_requests WHERE expires_at<=?').run(now)
    for(const {uid} of this.#q('SELECT uid FROM guest_credentials WHERE expires_at<=?').all(now))this.#end(uid,'expired',now)
    for (const {uid} of this.#q("SELECT uid FROM sessions WHERE state='open' AND expires_at<=?").all(now)) {
      this.#end(uid,'expired',now)
    }
    for (const {bid} of this.#q(`SELECT bid FROM plan_checks WHERE state IN ${active} AND expires<=?`).all(now)) {
      this.#stop(bid,'REVOKED',now)
    }
  }

  cleanup() { this.#run(()=>{}) }

  recoverExclusive({preserveProgress=false}={}) {
    return this.#run(now => {
      for(const {bid} of this.#q("SELECT DISTINCT bid FROM quota_reservations WHERE state='pending'").all())ledger.interrupt(this.#db,bid,now)
      // A public walk can still be closed by its original session. Coordinates,
      // provider routes and permissions are never reconstructed from progress.
      execution.expire(this.#db,now,!preserveProgress)
      const plans = this.#q(`SELECT bid FROM plan_checks WHERE state IN ${active}`).all()
      for (const {bid} of plans) this.#stop(bid,'INTERRUPTED',now)
      return plans.length
    })
  }

  #row(s,bid,now) {
    const row = this.#q(`SELECT p.*,b.mode,b.opened FROM plan_checks p JOIN budgets b ON p.bid=b.id
      WHERE b.uid=? AND b.sid=? AND b.id=?`).get(s.uid,s.sid,id(bid))
    owns(row)
    check(row.opened<=now, 'CLOCK','时间异常，暂停处理',409)
    return row
  }

  #match(s,{bid,revision},now) {
    const row = this.#row(s,bid,now)
    stale(row.revision===revision)
    check(row.expires>now, 'EXPIRED','本单已过期',410)
    check(Object.hasOwn(next,row.state) && row.profile_version===s.version,'LOCKED','本单已结束或偏好已变更',409)
    return row
  }

  #latest(s) {
    const row = this.#q(`SELECT p.*,b.mode FROM plan_checks p JOIN budgets b ON p.bid=b.id
      WHERE b.uid=? AND b.sid=? AND p.state IN ${active}`).get(s.uid,s.sid)
    return row ? projectRef(row) : null
  }

  latest(ctx) { return this.#as(ctx,s=>this.#latest(s)) }
  current(ctx,bid) { return this.#as(ctx,(s,now)=>projectRef(this.#row(s,bid,now))) }

  // Confirmed plans are immutable. Execution can spend its original four quotas only.
  #walking(s,now,bid,tripId) {
    authCheck(s.audience==='live')
    const p=this.#row(s,bid,now)
    const t=this.#q('SELECT id,walk_state,walk_expires,walk_version,stop_index FROM trips WHERE uid=? AND bid=? AND id=? AND ended_at IS NULL')
      .get(s.uid,p.bid,id(tripId))
    check(p.state==='CONFIRMED'&&t&&t.walk_expires>now,'EXPIRED','引导已结束或过期。',410)
    return {p,t}
  }
  walkMapRef(ctx,bid,tripId) {
    return this.#as(ctx,(s,now)=>{
      const {p,t}=this.#walking(s,now,bid,tripId)
      return {...projectRef(p),expires:t.walk_expires,version:t.walk_version,station:t.stop_index,walkState:t.walk_state}
    })
  }
  walkMapOp(ctx,{bid,revision,tripId,op,kind}) {
    return this.#as(ctx,(s,now)=>{
      const {p}=this.#walking(s,now,bid,tripId)
      stale(p.revision===revision)
      if(!kind)return this.#action(p.bid,op,p.revision,'map')
      check(['map_init','map_direct','map_proxy'].includes(kind))
      return ledger.reserve(this.#db,s,p,{op,kind},now)
    })
  }
  reserveReroute(ctx,{bid,tripId,op,version,station}) {
    return this.#as(ctx,(s,now)=>{
      const {p,t}=this.#walking(s,now,bid,tripId)
      stale(t.walk_version===version&&t.stop_index===station&&t.walk_state==='WALKING')
      this.#action(p.bid,op,p.revision,'map')
      return ledger.reserve(this.#db,s,p,{op,kind:'walk'},now,true)
    })
  }
  reserveFix(ctx,{bid,tripId,op,version,station},kind) {
    return this.#as(ctx,(s,now)=>{
      const {p,t}=this.#walking(s,now,bid,tripId)
      stale(t.walk_version===version&&t.stop_index===station&&t.walk_state==='WALKING')
      const latest=this.#q(`SELECT max(r.reserved_at) at_ms FROM quota_reservations r JOIN quota_scopes q USING(scope_id)
        WHERE r.sid=? AND q.level='session' AND q.resource='coord_convert'`).get(s.sid)
      check(latest.at_ms===null||now-latest.at_ms>=15000,'GUIDE_RATE','定位间隔过短，请稍后再试。',429)
      if(kind==='location'){
        const usage=ledger.usage(this.#db,s,p.bid)
        check(Object.values(usage).every(v=>v.used.coord_convert<v.limits.coord_convert),'LIMIT','转换次数不足。',429)
        this.#action(p.bid,op,p.revision,'map')
        return ledger.reserve(this.#db,s,p,{op,kind},now,true)
      }
      check(kind==='coord_convert'&&this.#q("SELECT 1 FROM operations WHERE bid=? AND op=? AND purpose='map' AND last_index=1").get(p.bid,id(op)))
      return ledger.reserve(this.#db,s,p,{op,kind,index:2},now,true)
    })
  }

  #action(bid,op,revision,purpose) {
    const insert = this.#q('INSERT INTO operations(bid,op,revision,purpose) VALUES(?,?,?,?) ON CONFLICT(op) DO NOTHING')
    fresh(insert.run(bid,id(op),revision,purpose).changes===1)
  }

  begin(ctx,{mode,op}) {
    check(['quick','itinerary'].includes(mode), 'MODE','规划模式无效')
    return this.#as(ctx,(s,now) => this.#begin(s,now,mode,op))
  }

  #begin(s,now,mode,op,until=Infinity,limits=this.#limits.business[mode]) {
    const bid = uuid(), revision = uuid(), expires = Math.min(now+this.#planMs,s.expires_at,until)
    this.#q('INSERT INTO budgets VALUES(?,?,?,?,?)').run(bid,s.uid,s.sid,mode,now)
    this.#action(bid,op,revision,'plan')
    check(!this.#latest(s),'ACTIVE','请先结束当前单据',409)
    this.#q(`INSERT INTO plan_checks(bid,revision,profile_version,expires,state,current_op)
      VALUES(?,?,?,?,'DRAFT',?)`).run(bid,revision,s.version,expires,op)
    ledger.createScope(this.#db,'business',bid,limits)
    return projectRef(this.#row(s,bid,now))
  }

  renew(ctx,ref) {
    return this.#as(ctx,(s,now)=>{
      const old = this.#match(s,ref,now)
      check(old.state==='DRAFT','LOCKED','只能更换尚未规划的草稿。',409)
      this.#idle(old.bid)
      const {used} = ledger.usage(this.#db,s,old.bid).business
      check(used.location || used.coord_convert,'LOCATION','当前草稿尚未使用定位。',409)
      this.#stop(old.bid,'REVOKED',now)
      return this.#begin(s,now,old.mode,ref.op)
    })
  }

  // Server-only handoff after the planner has exhausted an unchanged pool.
  // Newly created, tighter business caps leave all prior scopes and the
  // persisted project policy intact. A child cannot issue another child.
  supplementDiy(ctx,ref) {
    return this.#as(ctx,(s,now)=>{
      const old=this.#match(s,ref,now)
      check(old.mode==='quick'&&old.state==='DRAFT','LOCKED','只能补查未确认的城市探索。',409)
      this.#idle(old.bid)
      const quota=ledger.usage(this.#db,s,old.bid)
      const {used,limits}=quota.business
      check(!used.location&&!used.coord_convert,'LOCATION','定位规划不可转移。',409)
      check(limits.around===3&&used.around===3&&['session','project','user'].every(k=>
        quota[k].used.around<quota[k].limits.around),'LIMIT','本次不能再补查周边。',429)
      this.#stop(old.bid,'REVOKED',now)
      return this.#begin(s,now,'quick',ref.op,old.expires,{
        ...this.#limits.business.quick,around:2,text:0,location:0,coord_convert:0,
        walk:limits.walk-used.walk
      })
    })
  }

  #idle(bid) {
    check(!this.#q("SELECT 1 FROM quota_reservations WHERE bid=? AND state='pending'").get(bid),
      'BUSY','仍有待结算的请求',409)
  }

  transition(ctx,ref,state,multi=false) {
    return this.#as(ctx,(s,now) => {
      const row = this.#match(s,ref,now)
      const revise=row.mode==='itinerary'&&(row.state==='GRANTED'&&['CHECKING','DRAFT'].includes(state)||row.state==='CHECKING'&&state==='DRAFT')
      const reselect=multi===true&&(row.state==='GRANTED'&&state==='READY'||
        row.mode==='quick'&&(row.state==='GRANTED'&&['CHECKING','DRAFT'].includes(state)||row.state==='CHECKING'&&state==='READY'))
      check(next[row.state].includes(state)||revise||reselect,'LOCKED','不允许切换至该状态',409)
      const {bid,op} = ref, revision = uuid()
      this.#action(bid,op,revision,'plan')
      if (['REVOKED','FAILED'].includes(state)) ledger.interrupt(this.#db,bid,now)
      else this.#idle(bid)
      const grant = state==='GRANTED'
      if (grant) {
        check(this.#q("SELECT 1 FROM attempts WHERE bid=? AND kind='walk' AND status='ok'").get(bid),
          'INCOMPLETE','本单缺少成功的步行核验',409)
      }
      const token = grant ? uuid() : null
      this.#q('UPDATE plan_checks SET state=?,revision=?,current_op=?,confirm_hash=? WHERE bid=?')
        .run(state,revision,op,grant ? digest(token) : null,bid)
      const result = projectRef(this.#row(s,bid,now))
      if (token) result.confirmId = token
      return result
    })
  }

  register(ctx,ref) {
    this.#as(ctx,(s,now) => {
      const row = this.#match(s,ref,now)
      check(row.state!=='CHECKING','LOCKED','核验中不能发起地图操作',409)
      this.#action(row.bid,ref.op,row.revision,'map')
    })
  }

  reserve(ctx,ref) {
    return this.#as(ctx,(s,now)=>{
      const plan = this.#match(s,ref,now)
      this.#idle(plan.bid)
      return ledger.reserve(this.#db,s,plan,ref,now)
    })
  }

  settle(ctx,dispatch,status,options={}) {
    this.#as(ctx,(s,now)=>ledger.settle(this.#db,s,dispatch,status,options,now))
  }

  usage(ctx,bid) {
    return this.#as(ctx,(s,now) => {
      if (bid!==undefined) this.#row(s,bid,now)
      return ledger.usage(this.#db,s,bid)
    })
  }

  #receipt(s,bid) {
    const row = this.#q(receipts()+' AND t.bid=?').get(s.uid,bid)
    return row ? {...row} : null
  }

  receipt(ctx,bid) {
    return this.#as(ctx,(s,now) => {
      const receipt=this.#receipt(s,id(bid))
      if(!receipt)this.#row(s,bid,now)
      return receipt
    })
  }

  history(ctx,{progress=false}={}) {
    // Read all states at one instant; no per-trip cleanup transaction or supplier request.
    return this.#as(ctx,s=>this.#q(receipts(progress)+' ORDER BY t.saved_at DESC,t.rowid DESC')
      .all(s.uid).map(row=>progress ? {...row,canRate:execution.canRate(row.state)} : {...row}))
  }

  myTrips(ctx) { return this.#as(ctx,s=>snapshots.list(this.#db,s)) }

  execution(ctx,tripId) { return this.#as(ctx,s=>execution.read(this.#db,s,tripId)) }
  latestExecution(ctx) { return this.#as(ctx,s=>execution.latest(this.#db,s)) }
  advance(ctx,data) { return this.#as(ctx,(s,now)=>execution.advance(this.#db,s,now,data)) }

  #updated(s,now) {
    this.#q('UPDATE users SET version=version+1 WHERE uid=?').run(s.uid)
    const plan = this.#latest(s)
    if (plan) this.#stop(plan.bid,'REVOKED',now)
  }

  profile(ctx) { return this.#as(ctx,s=>ratings.profile(this.#db,s)) }
  feedbackState(ctx,tripId) { return this.#as(ctx,s=>ratings.feedbackState(this.#db,s,tripId)) }
  routeFeedback(ctx,data) { return this.#as(ctx,s=>ratings.routeFeedback(this.#db,s,data)) }

  preference(ctx,ref) { return this.#as(ctx,s=>profiles.resolve(this.#db,s,ref)) }

  preferences(ctx,action,data={}) {
    return this.#as(ctx,(s,now)=>{
      if(typeof action==='string'){
        if(action==='list')return profiles.list(this.#db,s,data)
        profiles.change(this.#db,s,action,data)
        this.#updated(s,now)
        return profiles.list(this.#db,{...s,version:s.version+1},{})
      }
      check(action&&Object.getPrototypeOf(action)===Object.prototype)
      const result = ratings.preferences(this.#db,s,action)
      this.#updated(s,now)
      return result
    })
  }

  feedback(ctx,data) {
    return this.#as(ctx,(s,now)=>{
      const result = ratings.feedback(this.#db,s,data)
      this.#updated(s,now)
      return result
    })
  }

  forget(ctx,tripId) {
    this.#as(ctx,(s,now)=>{
      check(!this.#q('SELECT 1 FROM trips WHERE uid=? AND id=? AND ended_at IS NULL').get(s.uid,id(tripId)),
        'WALK_ACTIVE','请先结束或取消本次行程，再删除记录。',409)
      if (ratings.forget(this.#db,s,tripId)) this.#updated(s,now)
    })
  }

  confirm(ctx,ref) {
    const {bid,op,confirmId,save} = ref
    check(save===true,'CONSENT','请先选择保存回执')
    return this.#as(ctx,(s,now) => {
      const p = this.#row(s,bid,now)
      id(op)
      stale(p.revision===ref.revision)
      if (p.state!=='CONFIRMED') this.#match(s,ref,now)
      check(digest(id(confirmId))===p.confirm_hash,'TOKEN','确认凭证无效',409)
      if (p.state==='CONFIRMED') {
        const receipt = this.#receipt(s,bid)
        check(receipt,'NO_RECEIPT','该回执已删除',409)
        return receipt
      }
      check(p.state==='GRANTED','LOCKED','请先完成核验',409)
      this.#idle(bid)
      this.#action(bid,op,p.revision,'save')
      const tripId=uuid()
      execution.save(this.#db,s,tripId,bid,now,ref.walk)
      const preference=snapshots.save(this.#db,s,tripId,p.mode,ref.snapshot)
      if(ref.request)memory.attach(this.#db,s,now,ref.request,tripId,preference)
      this.#q("UPDATE plan_checks SET state='CONFIRMED' WHERE bid=?").run(bid)
      return this.#receipt(s,bid)
    })
  }
}
