import {el,button,row,field,picks,section,note,modal,close,notice,icon} from './ui.mjs'
import {walkRule} from './state.mjs'

const pace={slow:'慢慢逛',normal:'常规节奏',brisk:'紧凑一些'}
const novelty={interest:'兴趣优先',balanced:'两者平衡',explore:'多些新鲜感'}
const idOf=p=>p?{id:p.id,version:p.version}:null
const chip=(box,label,key,on,fn)=>{
 const x=button(box,label,key,fn,'diy-chip'+(on?' selected':''))
 x.setAttribute('aria-pressed',on)
 return x
}
function error(p,msg){
 const v=p.querySelector('.diy-alert')||el(p,'div','diy-alert')
 v.setAttribute('role','alert');v.textContent=msg;v.scrollIntoView({block:'nearest'})
}
const summary=p=>p.criteria.map(x=>x.label+' '+x.weight).join(' · ')
function showRule(box,criteria,keys){
 const {required,minimum,pending}=walkRule(criteria,keys)
 const count=required.length
 box.replaceChildren()
 if(!count){
   el(box,'b','','最高分的兴趣必选，并列时都要安排')
   el(box,'small','',criteria.length>=3?'至少覆盖 2 项兴趣，安排 2 个以上独立看点。':'每条路线至少安排 2 个独立看点。')
   return
 }
 const all=count===criteria.length&&count>1
 const title=(pending?'暂定':'')+(!keys&&count>1?'并列最高 · ':'')+
   (all?'本次'+'〇一两三四五六七八'[count]+'项都要':'必选')
 const line=el(box,'b','',title+' · ')
 required.forEach((name,i)=>el(line,'span','diy-required-name',name+(i<count-1?'、':'')))
 const extra=minimum>count?'另需 1 项兴趣 · ':''
 el(box,'small','',pending?'还有 '+pending+' 项未评分，填完后确定必选项。':extra+'至少 2 个独立看点')
}
export function preferences({api,run,render,reset,previewOnly=()=>false}){
 let data,chosen=null,applied=false,once
 const endpoint=(key,body={})=>api.request('preferences/'+key,body)
 function use(p){
   if(!p||chosen?.id!==p.id||chosen?.version!==p.version)once=undefined
   chosen=p??null;applied=true
 }
 function payload(quick){
   if(!chosen)return {}
   return {preference:idOf(chosen),...(quick&&once?{requiredKeys:[...once]}:{})}
 }
 function sync(info,force=false){
   if(!info)return
   if(data?.enabled&&!info.enabled)force=true
   data=info
   const saved=data.profiles.find(p=>p.id===data.selectedId)
   if(force||!applied)use(saved)
   else if(chosen)use(data.profiles.find(p=>p.id===chosen.id))
 }
 function restore(choice,info){
   // A fixed theme must not silently inherit the current default profile.
   use(null)
   if(choice===null)return true
   const profile=choice&&info?.profiles.find(p=>p.id===choice.id&&p.version===choice.version)
   if(!profile)return false
   const keys=choice.requiredKeys
   if(keys!==undefined&&(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length||
     !keys.every(k=>profile.criteria.some(c=>c.key===k))))return false
   use(profile)
   once=keys&&[...keys]
   return true
 }
 function guard(fn){
   if(!api.app.ref)return fn()
   if(previewOnly())return run(async()=>{await reset();close();render();fn()})
   modal('更改探索偏好？',p=>{
     el(p,'p','','这会结束当前未确认规划，保留表单里的出发和时间条件。')
     button(p,'继续更改','diy-reset',()=>run(async()=>{await reset();close();fn()}),'primary full')
   })
 }
 function call(p,fn){return ()=>run(async()=>{
   try{await fn()}catch(e){
     error(p,e.message||'保存失败，请核对网络。')
     if(['VERSION','OWNER','STALE'].includes(e.code)&&!p.querySelector('[data-testid=diy-refresh]'))
       button(p,'查看最新方案','diy-refresh',()=>run(async()=>{sync(await endpoint('list'),true);render();manage()}),'link')
   }
 },'正在保存偏好…')}
 async function pick(profile){
   const out=await endpoint('select',idOf(profile)??{id:null})
   sync(out,true);close();render()
 }
 const managed=()=>endpoint('list',{manage:true})
 function manage(){
   modal('我的偏好',async p=>{
     const message=el(p,'p','diy-copy','正在读取方案…')
     let saved
     try{saved=await managed()}catch(e){
       if(p.isConnected){message.textContent=e.message||'读取失败。';button(p,'重新查看','diy-refresh',manage,'link')}
       return
     }
     if(!p.isConnected)return
     message.textContent='点方案名即可使用。'+(saved.enabled?'已开启历史评价推荐。':'只按你主动选择的偏好推荐，不使用历史评价。')
     for(const [i,item] of saved.profiles.entries()){
       const card=el(p,'div','diy-saved'+(chosen?.id===item.id?' picked':''))
       const head=button(card,item.name,'diy-use-'+i,call(p,()=>pick(item)),'diy-name')
       if(chosen?.id===item.id)head.append(icon('check',18))
       el(card,'small','',summary(item))
       el(card,'small','',pace[item.pace]+' · '+novelty[item.novelty])
       const actions=el(card,'div','diy-actions')
       button(actions,'编辑','diy-edit-'+i,()=>wizard(item),'link')
       button(actions,'复制','diy-copy-'+i,()=>wizard(item,true),'link')
       button(actions,'删除','diy-delete-'+i,()=>modal('删除「'+item.name+'」？',box=>{
         el(box,'p','','这份偏好将从我的方案中移除。删除后不能撤销。')
         const bar=el(box,'div','sheetbar')
         button(bar,'取消','diy-cancel',manage)
         button(bar,'确认删除','diy-delete-yes',call(box,async()=>{
           sync(await endpoint('delete',idOf(item)),true);render();manage()
         }),'textdanger')
       }),'textdanger')
     }
     if(!saved.profiles.length)el(p,'p','diy-empty','还没有方案。把感兴趣的事情组合成自己的探索路线。')
     if(saved.selectedId)button(p,'取消默认选择','diy-unselect',call(p,()=>pick(null)),'link')
     button(p,'＋ 新建探索偏好','diy-new',()=>wizard(),'primary full')
   })
 }
 function wizard(original,copy=false){
   const editing=!!original&&!copy
   const value=original?{name:(original.name+(copy?' 副本':'')).slice(0,24),pace:original.pace,novelty:original.novelty}:{name:''}
   const criteria=new Map((original?.criteria||[]).map(c=>[c.key,{key:c.key,label:c.label,weight:c.weight,confirmed:true}]))
   let index=0,custom=''
   const steps=['你想探索什么？','哪些兴趣更重要？','想用什么节奏？','熟悉的兴趣，还是新发现？']
   const choices=[null,null,['pace',pace,'慢慢逛会为停留留出更多时间，实际路上用时按所选出行方式核验。'],['novelty',novelty,'兴趣优先会更看重高分兴趣，多些新鲜感会鼓励遇见不同类型的地点。']]
   function screen(){
     modal(editing?'编辑偏好':'创建探索偏好',p=>{
       p.classList.add('diy-form')
       const rail=el(p,'div','diy-rail')
       for(let n=0;n<steps.length;n++)el(rail,'i',n<=index?'done':'')
       el(p,'small','diy-num','第 '+(index+1)+' / '+steps.length+' 步 · 必答')
       el(p,'h2','diy-question',steps[index])
       const clear=()=>p.querySelector('.diy-alert')?.remove()
       if(index===0){
         el(p,'p','diy-copy','可多选，最多 8 项。也可以输入一个具体兴趣。')
         const list=el(p,'div','diy-interests')
         const selected=x=>{
           if(!criteria.has(x.key)&&criteria.size>=8)return error(p,'最多选择 8 项兴趣。')
           if(criteria.has(x.key))criteria.delete(x.key)
           else criteria.set(x.key,{key:x.key,label:x.label,weight:null,confirmed:true})
           screen()
         }
         for(const x of data.catalog)
           chip(list,x.label,'interest-'+x.key,criteria.has(x.key),()=>selected(x))
         el(p,'small','diy-caption','逛商业街区或商圈可选商业购物。想找某家店或买指定物品，请在智能行程中说明。')
         const input=field(p,'其他兴趣','diy-custom',custom);input.maxLength=80;input.placeholder='输入兴趣名称，核对后添加'
         const check=el(p,'div','diy-definition');check.hidden=true
         input.oninput=()=>{custom=input.value;check.hidden=true;check.replaceChildren();clear()}
         const parse=button(p,'核对检索方式','diy-normalize',call(p,async()=>{
           const text=input.value.trim()
           if(!text)return error(p,'请先填写一个兴趣名称。')
           const {definition:x}=await endpoint('normalize',{text})
           if(text!==input.value.trim())return
           clear();check.hidden=false;check.replaceChildren()
           if(!x){
             el(check,'b','','还不能可靠识别这项兴趣')
             el(check,'p','','请换成具体地点类型或从上方选择。未确认的文字不会保存。')
           }else{
             el(check,'b','',x.label+' · '+x.category)
             el(check,'p','','按这个类别查找，参考线索有 '+x.keywords.join('、'))
             el(check,'small','',x.evidence)
             button(check,criteria.has(x.key)?'已选择，保留此项':'确认并加入','diy-accept',()=>{
               custom=''
               if(criteria.has(x.key))screen();else selected(x)
             },'sub full')
           }
           check.scrollIntoView({block:'nearest'})
         }),'link')
         p.insertBefore(parse,check)
         input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)parse.click()}
       }else if(index===1){
         el(p,'p','diy-copy','每项选 1–5 分，分越高越优先。城市探索会安排所有最高分兴趣，每次出发前都能单独调整必选项。')
         const live=el(p,'div','diy-rule diy-rule-live')
         live.dataset.testid='diy-rule';live.setAttribute('role','status')
         const update=()=>showRule(live,[...criteria.values()])
         update()
         for(const x of criteria.values()){
           const block=el(p,'div','diy-weight')
           const info=data.catalog.find(c=>c.key===x.key)
           el(block,'b','',x.label)
           el(block,'small','',info?.category+' · '+info?.keywords.slice(0,3).join('、'))
           const scores=picks(block,{1:'1',2:'2',3:'3',4:'4',5:'5'},x.weight,'weight-'+x.key,n=>{clear();x.weight=+n;update()})
           scores.setAttribute('role','group');scores.setAttribute('aria-label',x.label+'的权重')
         }
       }else{
         const [key,options,hint]=choices[index]
         el(p,'p','diy-copy',hint)
         const list=el(p,'div','diy-options')
         for(const [k,label] of Object.entries(options)){
           chip(list,label,'diy-'+key+'-'+k,value[key]===k,()=>{value[key]=k;screen()})
         }
         if(index===steps.length-1){
           const title=field(p,'给方案取个名字','diy-title',value.name);title.maxLength=24;title.placeholder='如巷子里的慢周末'
           title.oninput=()=>{value.name=title.value;clear()}
           el(p,'small','diy-review',[...criteria.values()].map(x=>x.label+' '+x.weight).join(' · ')+' / '+pace[value.pace]+(novelty[value.novelty]?' / '+novelty[value.novelty]:''))
           showRule(el(p,'div','diy-rule'),[...criteria.values()])
           el(p,'small','',retained()?'保存后可在本设备恢复。':'本次会话内保留。想在下次使用，可在设置里开启设备记忆。')
         }
       }
       const footer=el(p,'div','sheetbar diy-nav')
       button(footer,index?'上一步':'取消','diy-prev',()=>{if(index){index--;screen()}else close()})
       button(footer,index===steps.length-1?'保存并使用':'下一步','diy-next',call(p,async()=>{
         if(!index&&custom.trim())return error(p,'请先核对并确认输入的兴趣，或清空输入框。')
         if(!index&&!criteria.size)return error(p,'请至少选一项探索内容。')
         if(index===1&&[...criteria.values()].some(c=>!c.weight))return error(p,'请为每项兴趣选择 1–5 分。')
         if(index>=2&&!value[choices[index][0]])return error(p,'请主动选择一项。')
         if(index!==steps.length-1){index++;screen();return}
         if(!value.name.trim())return error(p,'请填写方案名。')
         const profile={...value,name:value.name.trim(),criteria:[...criteria.values()]}
         const result=await endpoint(editing?'update':'create',{...(editing?idOf(original):{}),profile})
         if(editing&&result.selectedId!==original.id){
           const edited=result.profiles.find(x=>x.id===original.id)||(await managed()).profiles.find(x=>x.id===original.id)
           if(edited?.version!==original.version+1)return error(p,'方案已再次变动，请在管理中核对。')
           await pick(edited)
         }
         else{sync(result,true);close();render()}
         notice('已保存并选用「'+profile.name+'」'+(retained()?'':' · 仅本次会话'))
       }),'primary')
     })
   }
   screen()
 }
 function adjust(){
   if(!chosen)return
   const items=chosen.criteria,defaults=walkRule(items).requiredKeys
   let selected=new Set(once||defaults)
   modal('调整本次必选',p=>{
     el(p,'p','diy-copy','至少保留 1 项，不改原方案和权重。再次找路线时先用原候选，地点不够时在剩余额度内自动补查。')
     const list=el(p,'div','diy-required-list')
     const choices=items.map(({key,label,weight})=>{
       const choice=chip(list,'','diy-required-'+key,selected.has(key),()=>{
         if(selected.has(key)&&selected.size===1){
           feedback.textContent=items.length===1?'这份方案只有 1 项，不能取消。可在「管理」中添加其他兴趣。':'请先选中另一项，至少保留 1 项必选。'
           return
         }
         if(selected.has(key))selected.delete(key)
         else selected.add(key)
         refresh()
       })
       choice.append(icon('check',16))
       el(choice,'span','',label)
       el(choice,'small','',weight+' 分')
       return choice
     })
     const feedback=el(p,'small','diy-missing')
     feedback.setAttribute('role','alert')
     const rule=el(p,'div','diy-rule')
     rule.setAttribute('role','status')
     const sameDefault=()=>selected.size===defaults.length&&defaults.every(k=>selected.has(k))
     function refresh(){
       feedback.textContent=''
       choices.forEach((choice,i)=>{
         const on=selected.has(items[i].key)
         choice.classList.toggle('selected',on)
         choice.setAttribute('aria-pressed',on)
       })
       showRule(rule,items,sameDefault()?undefined:[...selected])
     }
     refresh()
     const bar=el(p,'div','sheetbar diy-nav')
     button(bar,'恢复默认','diy-required-reset',()=>{selected=new Set(defaults);refresh()})
     button(bar,'仅本次使用','diy-required-apply',()=>{
       once=sameDefault()?undefined:walkRule(items,[...selected]).requiredKeys
       close();render()
       const summary=document.querySelector('.diy-required-summary')
       summary?.querySelector('button')?.focus({preventScroll:true})
       summary?.scrollIntoView({block:'nearest'})
     },'primary')
   })
 }
 const retained=()=>api.app.memory?.enabled&&!api.app.memory.persistFailed
 // Only a dismissal flag is kept in the current tab. Retention itself must be
 // explicitly granted through the server, never inferred from browser storage.
 const choiceKey='cw-diy-device-notice'
 let dismissed=false
 try{dismissed=sessionStorage.getItem(choiceKey)==='seen'}catch{}
 function dismiss(){
   dismissed=true
   try{sessionStorage.setItem(choiceKey,'seen')}catch{}
 }
 function remember(parent){
   const m=api.app.memory
   if(!m||api.app.ref&&!previewOnly()||m.unavailable)return
   if(m.enabled){
     if(!dismissed)dismiss()
     if(m.persistFailed)note(parent,'本设备恢复凭据写入失败，关闭后可能无法恢复。',true)
     return
   }
   if(dismissed)return
   const box=el(parent,'section','diy-device')
   el(box,'b','','下次还想用这些偏好吗？')
   el(box,'small','','同意后，本设备可恢复 DIY、出行条件、行程与评价，最长 30 天，受服务期限限制。历史评价推荐另行开启。可在设置中关闭或清除。')
   const choices=el(box,'div','diy-device-actions')
   const skip=button(choices,'仅本次','diy-session',()=>{dismiss();box.remove()})
   const save=button(choices,'同意并记住','diy-remember',()=>run(async()=>{
     save.disabled=skip.disabled=true
     try{
       const {memory}=await api.request('memory/enable',{consent:true})
       if(!memory?.enabled)throw Error('未能启用设备记忆。')
       dismiss();box.remove()
       notice(memory.persistFailed?'恢复凭据写入失败，关闭后可能无法恢复。':'本设备已开启记忆，可在设置中关闭。')
     }catch(e){
       skip.disabled=false
       error(box,(e.message||'未能确认记忆状态。')+' 可先继续使用，在设置中核对。')
     }
   },'正在启用设备记忆…'),'primary')
 }
 function home(parent,smart=false){
   if(!data)return
   const group=el(parent,'div','diy-zone')
   const head=section(group,smart?'偏好辅助':'想看什么？','＋ DIY 偏好','diy',()=>guard(()=>wizard()))
   if(data.hasSaved||data.profiles.length)button(head,'管理','diy-manage',()=>guard(manage),'link')
   if(data.profiles.length){
     const list=el(group,'div','diy-list')
     for(const [i,p] of data.profiles.entries()){
       const selected=chosen?.id===p.id
       chip(list,p.name,'diy-profile-'+i,selected,()=>{use(selected?null:p);render()})
     }
     if(chosen)el(group,'small','diy-caption',smart?'仅用于可选地点，保留明确地点和顺序。':summary(chosen))
     if(chosen&&!smart){
       const area=el(group,'div','diy-rule diy-required-summary')
       area.dataset.testid='diy-required-summary'
       const copy=el(area,'div','grow')
       showRule(copy,chosen.criteria,once)
       if(once)el(copy,'small','diy-temporary','仅本次调整，原方案保留')
       button(area,'调整必选','diy-required',adjust,'link').append(icon('chev',15))
     }
   }
 }
 return {home,remember,sync,restore,manage:()=>guard(manage),active:()=>chosen,ref:()=>idOf(chosen),fixed:()=>use(null),
   payload,adjust,edit:()=>guard(()=>wizard(chosen)),clearRequired:()=>{once=undefined}}
}

export function spaceName(s){return ({line:'街段',area:'探索区',point:'地点'})[s.space?.kind]||'地点'}
export function repairPreferences(parent,issue,{start,adjust,edit,origin,restart}){
 el(parent,'h2','','暂时没有符合偏好的路线')
 note(parent,issue.message+(issue.canRestart&&restart?'要补查新地点，请选「保留条件另开规划」。':''),true)
 const list=el(parent,'div','rows')
 const first=row(list,'更改本次必选','保留原方案、出发地点和时间条件','diy-repair',adjust,'sliders')
 row(list,'编辑原方案','更改已保存的兴趣和权重','diy-edit-profile',edit,'edit')
 row(list,'更换出发地点',start,'repair-start',origin)
 if(issue.canRestart&&restart)row(list,'保留条件另开规划','重新检索地点，计入剩余额度','diy-restart',restart,'repeat')
 first.focus({preventScroll:true})
}
const points=n=>Number(n.toFixed(2))
export function reasoning(card,item,routeReading,alternative){
 const places=item.stops||[]
 const diy=item.diy
 const scored=Number.isFinite(diy?.score)&&Array.isArray(diy.coverageByStop)
 if(scored){
  const match=el(card,'span','diy-match')
  el(match,'span','diy-score','兴趣覆盖 '+points(diy.score)+' 分')
  el(match,'span','diy-minimum','至少 '+diy.minimum+' 项 · 必选 '+diy.required.join('、'))
 }
 const reading=routeReading?.(card,item,alternative)
 const reasons=reading?.reasons??el(card,'span','stop-reasons'),seen=new Set()
 for(const [index,stop] of places.entries()){
  const description=stop.recommendation||(stop.guide?.verified&&stop.guide.reason)||stop.space?.evidence
  const hit=scored&&diy.coverageByStop[index]
  if(!description&&!hit&&!reading)continue
  const row=el(reasons,reading?'div':'span','stop-reason')
  el(row,'b','',String(index+1)+' · '+spaceName(stop)+' · '+stop.name)
  if(reading)reading.render(row,index,description)
  else if(description)el(row,'span','',description)
  if(hit?.matched?.length){
    const added=hit.matched.filter(name=>!seen.has(name))
    const line=el(row,'span','diy-contribution',hit.matched.join('、')+' · 本站 '+points(hit.score)+' 分 · ')
    el(line,'span','diy-gain','新增 '+points(hit.gain)+' 分')
    if(hit.gain===0)el(line,'span','diy-gain','（前站已覆盖）')
    else if(added.length<hit.matched.length)el(line,'span','','（'+added.join('、')+'）')
    for(const name of added)seen.add(name)
  }
 }
 if(item.diy){
  const {matched,missing,unknown,reason}=item.diy
  if(matched?.length)el(card,'span','diy-good','符合 · '+matched.join('、'))
  if(missing?.length)el(card,'span','diy-missing','未安排 · '+missing.join('、'))
  if(unknown?.length)el(card,'span','diy-missing','待核实 · '+unknown.join('、'))
  if(!reasons.childElementCount&&!matched?.length&&reason&&reason!==item.reason)el(card,'span','route-reason',reason)
 }
}
