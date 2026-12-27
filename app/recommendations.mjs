import {normalizeInterest,INTERESTS} from './planning/interests.mjs'
import {check} from './db/guards.mjs'

export function profiles(store,ctx,action,data){
  if(action==='normalize'){
    check(Object.keys(data).length===1&&typeof data.text==='string'&&data.text.trim()&&data.text.length<=80,'INPUT','请输入简短的兴趣名称。')
    return {definition:normalizeInterest(data.text)}
  }
  check(['list','create','select','delete','update'].includes(action),'INPUT','不支持此项偏好操作。')
  if(action!=='list')check(!store.latest(ctx),'ACTIVE','请先结束当前规划，再修改方案。',409)
  return {...store.preferences(ctx,action,data),catalog:INTERESTS}
}
