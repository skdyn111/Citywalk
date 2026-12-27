import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Store} from '../app/db/store.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {change} from '../app/db/preferences.mjs'
import {auditDatabase} from '../app/db/audit.mjs'
import {profiles} from '../app/recommendations.mjs'
import {draftFor} from '../app/planning/client.mjs'

// Exercise the actual owner-scoped store. No place, route, map, LLM or location request.
function open(t){
 const db=new Store(':memory:')
 t.after(()=>db.close())
 const visitor=()=>db.createSession('live')
 const owner=visitor()
 const use=(who,action,data={})=>profiles(db,who,action,data)
 const profile=name=>{
  const {key,label}=use(owner,'list').catalog[0]
  return {name,pace:'normal',novelty:'balanced',criteria:[{key,label,weight:5,confirmed:true}]}
 }
 const create=name=>use(owner,'create',{profile:profile(name)}).profiles.find(v=>v.name===name)
 return {db,visitor,owner,use,profile,create}
}
const ref=({id,version})=>({id,version})

test('旧 v5 库仍拒绝个性化关闭时有已选方案，仅 v6 允许主动 DIY',t=>{
 const {profile}=open(t)
 for(const version of [5,6]){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(readFileSync(new URL(version===5?'../app/db/schema-v5.sql':'../app/db/schema.sql',import.meta.url),'utf8'))
  assert.equal(db.prepare('PRAGMA user_version').get().user_version,version)
  const uid=randomUUID()
  db.prepare('INSERT INTO users(uid,quota_alias,created) VALUES (?,?,?)').run(uid,randomUUID(),Date.now())
  assert.equal(auditDatabase(db).ok,true)
  db.exec('BEGIN')
  change(db,{uid,personalize:0},'create',{profile:profile('街区')})
  db.exec('COMMIT')
  assert.equal(auditDatabase(db).ok,version===6)
  db.prepare('UPDATE users SET personalize=1 WHERE uid=?').run(uid)
  assert.equal(auditDatabase(db).ok,true)
 }
})

test('临时访客能直接保存并使用 DIY，不会开启历史学习或设备记忆',t=>{
 const {db,owner,use,create,visitor}=open(t)
 const a=create('街区漫游')
 assert.equal(use(owner,'list').selectedId,a.id)
 assert.deepEqual(db.preference(owner,ref(a)),a)
 assert.equal(db.profile(owner).enabled,false)
 assert.deepEqual(db.profile(owner).weights,{})
 assert.equal(db.memory(owner).enabled,false)
 const other=visitor()
 assert.deepEqual(use(other,'list',{manage:true}).profiles,[])
 assert.throws(()=>db.preference(other,ref(a)),{code:'OWNER'})
 assert.throws(()=>use(other,'delete',ref(a)),{code:'OWNER'})
 assert.throws(()=>use(owner,'list',{manage:false}),{code:'PREFERENCE'})
 assert.throws(()=>use(owner,'list',{manage:true,uid:other.uid}),{code:'PREFERENCE'})
 db.logout(owner)
 assert.throws(()=>use(owner,'list'),{code:'SESSION'})
 assert.deepEqual(use(visitor(),'list',{manage:true}).profiles,[])
})

test('主动启用记忆后原有和新建方案均可跨会话恢复，撤销与清除生效',t=>{
 const {db,owner,use,create}=open(t)
 const one=create('摄影')
 assert.throws(()=>db.retention(owner,true,{consent:false}),{code:'CONSENT'})
 const {secret}=db.retention(owner,true,{consent:true})
 const two=create('书店')
 db.logout(owner)
 const restored=db.restoreSession(secret,'live')
 assert.equal(db.restoreSession(secret,'live'),null)
 assert.equal(use(restored.ctx,'list').selectedId,two.id)
 assert.deepEqual(use(restored.ctx,'list',{manage:true}).profiles.map(x=>x.name),[one.name,two.name])
 assert.equal(db.profile(restored.ctx).enabled,false)
 assert.equal(use(restored.ctx,'select',ref(one)).selectedId,one.id)
 use(restored.ctx,'delete',ref(two))
 assert.deepEqual(use(restored.ctx,'list',{manage:true}).profiles,[one])
 db.retention(restored.ctx,false,{consent:true})
 assert.equal(db.restoreSession(restored.secret,'live'),null)
 assert.equal(use(restored.ctx,'list').selectedId,one.id)
 const again=db.retention(restored.ctx,true,{consent:true})
 db.erase(restored.ctx)
 assert.equal(db.restoreSession(again.secret,'live'),null)
 assert.throws(()=>use(restored.ctx,'list'),{code:'SESSION'})
})

test('手动方案可保存为待出行，停用选择后隐藏快照，版本变化不能复用',t=>{
 const {db,owner,use,profile,create}=open(t)
 db.retention(owner,true,{consent:true})
 const saved=create('历史建筑')
 const date=new Date(Date.now()+32*3600000).toISOString().slice(0,10)
 const draft={...draftFor('quick'),date,start:'什刹海地铁站'}
 const {request}=db.requests(owner,'save',{consent:true,draft,preference:ref(saved)})
 assert.deepEqual(request.preference,saved)
 use(owner,'select',{id:null})
 const hidden=db.memory(owner).requests[0]
 assert.equal(hidden.preferenceUnavailable,true)
 assert.equal(hidden.preference,undefined)
 use(owner,'select',ref(saved))
 assert.deepEqual(db.memory(owner).requests[0].preference,saved)
 use(owner,'update',{...ref(saved),profile:profile('胡同')})
 assert.equal(db.memory(owner).requests[0].preferenceUnavailable,true)
 assert.equal(db.profile(owner).enabled,false)
})

test('明确停用历史推荐后不恢复旧方案，主动管理可另选，仍保护版本',t=>{
 const {db,owner,use,profile,create}=open(t)
 db.preferences(owner,{version:db.profile(owner).version,enabled:true})
 const one=create('园林')
 db.preferences(owner,{version:db.profile(owner).version,enabled:false})
 const initial=use(owner,'list')
 assert.equal(initial.selectedId,null)
 assert.deepEqual(initial.profiles,[])
 assert.equal(initial.hasSaved,true)
 assert.throws(()=>db.preference(owner,ref(one)),{code:'PERSONALIZATION'})
 const two=create('咖啡')
 assert.equal(use(owner,'list').selectedId,two.id)
 assert.deepEqual(use(owner,'list').profiles,[two])
 assert.deepEqual(use(owner,'list',{manage:true}).profiles,[one,two])
 assert.equal(use(owner,'select',ref(one)).selectedId,one.id)
 use(owner,'update',{...ref(one),profile:profile('花园')})
 assert.throws(()=>use(owner,'select',ref(one)),{code:'VERSION'})
 assert.equal(db.profile(owner).enabled,false)
 assert.equal(use(owner,'list').profiles[0].name,'花园')
})

