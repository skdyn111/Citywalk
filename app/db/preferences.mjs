// Store calls these functions only inside a transaction with a live session.
import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {INTERESTS} from '../planning/interests.mjs'
import {privateTurn} from '../planning/turn-input.mjs'
import {check,id,owns} from './guards.mjs'

const definitions=new Map(INTERESTS.map(item=>[item.key,item]))
const valid=(ok,message='请核对方案、兴趣条件及权重。')=>check(ok,'PREFERENCE',message,422)
function shape(value,fields){
  valid(value&&Object.getPrototypeOf(value)===Object.prototype&&
    Object.keys(value).length===fields.length&&fields.every(k=>Object.hasOwn(value,k)))
}

function validate(input){
  shape(input,['name','pace','novelty','criteria'])
  const {pace,novelty,criteria}=input
  const name=typeof input.name==='string'?input.name.trim():''
  const compact=name.replace(/[ ·()（）-]/g,'')
  valid(/^[\p{Script=Han}A-Za-z0-9 ·()（）-]{1,24}$/u.test(name)&&/[\p{Script=Han}A-Za-z]/u.test(name)
    &&!privateTurn(compact)&&!/B[A-Z0-9]{9,}|定位|经纬度|当前位置|联系方式/i.test(compact),
    '名称限 1 至 24 个字，请勿填写定位、住址或联系方式。')
  valid(['slow','normal','brisk'].includes(pace)&&['interest','balanced','explore'].includes(novelty))
  valid(Array.isArray(criteria)&&criteria.length>=1&&criteria.length<=8,'每份方案请选择 1 至 8 项兴趣。')
  const seen=new Set()
  const items=[]
  for(const item of criteria){
    shape(item,['key','label','weight','confirmed'])
    const {key,label,weight,confirmed}=item,definition=definitions.get(key)
    valid(definition&&definition.label===label&&confirmed===true,'请先核对并确认本地兴趣定义。')
    valid(!seen.has(key),'同一项兴趣只能添加一次。')
    valid(Number.isInteger(weight)&&weight>=1&&weight<=5,'兴趣权重应为 1 至 5 的整数。')
    seen.add(key)
    items.push({...definition,weight})
  }
  return {name,pace,novelty,items}
}

function hydrate(db,row){
  const {id,name,pace,novelty,version}=row
  const criteria=db.prepare(`SELECT interest_key AS key,label,category,keywords,evidence,weight
    FROM preference_criteria WHERE profile_id=? ORDER BY position`).all(id)
    .map(item=>({...item,keywords:JSON.parse(item.keywords),confirmed:true}))
  valid(criteria.length>0)
  return {id,name,pace,novelty,version,criteria}
}

export function list(db,s,data){
  const manage=data?.manage===true
  shape(data,manage?['manage']:[])
  // Explicit DIY choices are independent of permission to reuse past ratings.
  // An old opt-out cleared selected. Keep those profiles off the home screen
  // until their owner opens management and actively chooses one again.
  const saved=db.prepare('SELECT id,name,pace,novelty,version,selected FROM preference_profiles WHERE uid=? ORDER BY rowid').all(s.uid)
  const rows=s.personalize||manage?saved:saved.filter(row=>row.selected)
  return {profiles:rows.map(row=>hydrate(db,row)),selectedId:rows.find(row=>row.selected)?.id??null,
    hasSaved:saved.length>0,enabled:!!s.personalize,version:s.version}
}

function owned(db,s,ref){
  const row=db.prepare('SELECT id,name,pace,novelty,version,selected FROM preference_profiles WHERE uid=? AND id=?').get(s.uid,id(ref.id))
  owns(row)
  check(row.version===ref.version,'VERSION','兴趣方案已更新，请刷新并重新核对。',409)
  return row
}

export function resolve(db,s,ref){
  shape(ref,['id','version'])
  const row=owned(db,s,ref)
  check(s.personalize||row.selected,'PERSONALIZATION','请先在「我的偏好」中选用这份方案。',403)
  return hydrate(db,row)
}

// Even a host-supplied snapshot is rebuilt from the two tables, never from route data.
export function snapshot(db,s,profile){
  if(profile==null)return null
  const {id,version}=profile
  return JSON.stringify(resolve(db,s,{id,version}))
}

// Old v5 snapshots stay byte-for-byte intact. Only project their public fields.
function readProfile(text){
  const {crowd,...profile}=JSON.parse(text)
  return profile
}

export function sameSnapshot(stored,requested){
  return stored===requested||!!stored&&!!requested&&isDeepStrictEqual(readProfile(stored),readProfile(requested))
}

// A saved snapshot is historical evidence, never permission to apply a
// replaced or deleted profile. Signal that a new choice is needed.
export function historical(db,s,text){
  if(!text)return {}
  const preference=readProfile(text)
  const current=db.prepare('SELECT selected FROM preference_profiles WHERE uid=? AND id=? AND version=?')
    .get(s.uid,preference.id,preference.version)
  if(!s.personalize&&!current?.selected)return {preferenceUnavailable:true}
  return current?{preference}:{preference,preferenceUnavailable:true}
}

export function change(db,s,action,data){
  valid(['create','update','select','delete'].includes(action))
  const clear=action==='select'&&data?.id===null
  shape(data,clear?['id']:action==='create'?['profile']:action==='update'?['id','version','profile']:['id','version'])
  const create=action==='create'
  const existing=clear||create?null:owned(db,s,data)
  const key=create?randomUUID():existing?.id
  if(action==='delete'){
    db.prepare('DELETE FROM preference_profiles WHERE uid=? AND id=?').run(s.uid,key)
    return
  }
  if(create||action==='select'){
    db.prepare('UPDATE preference_profiles SET selected=0 WHERE uid=? AND selected=1').run(s.uid)
    if(action==='select'){
      if(!clear)db.prepare('UPDATE preference_profiles SET selected=1 WHERE uid=? AND id=?').run(s.uid,key)
      return
    }
  }
  const {name,pace,novelty,items}=validate(data.profile)
  if(create){
    // v5 requires a value on INSERT. Never read or overwrite it on edit.
    db.prepare(`INSERT INTO preference_profiles(uid,id,name,pace,crowd,novelty,selected)
      VALUES(?,?,?,?,'neutral',?,1)`).run(s.uid,key,name,pace,novelty)
  }else{
    db.prepare(`UPDATE preference_profiles SET name=?,pace=?,novelty=?,version=version+1
      WHERE uid=? AND id=?`).run(name,pace,novelty,s.uid,key)
    db.prepare('DELETE FROM preference_criteria WHERE profile_id=?').run(key)
  }
  const insert=db.prepare(`INSERT INTO preference_criteria
    (profile_id,position,interest_key,label,weight,category,keywords,evidence,confirmed)
    VALUES(?,?,?,?,?,?,?,?,1)`)
  for(const [i,item] of items.entries()){
    insert.run(key,i+1,item.key,item.label,item.weight,item.category,JSON.stringify(item.keywords),item.evidence)
  }
}
