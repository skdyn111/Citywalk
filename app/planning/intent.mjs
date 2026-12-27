import {readFileSync} from 'node:fs'
import {normalizeDraft} from './validate.mjs'
import {normalizeTurn} from './turn-input.mjs'
export {safeInput} from './turn-input.mjs'
const prompt = readFileSync(new URL('./intent.v1.txt', import.meta.url),'utf8').trim()
const validId = /^[a-zA-Z][a-zA-Z0-9_-]{0,23}$/
const isString = s => typeof s === 'string' && s.trim().length>0 && s.length<=80 && !/[\x00-\x1f]/.test(s)
function check(ok, message='意图格式或依据无效，本次未写入。请用表单核对。',reason='GROUNDING',field='$'){
  if(!ok) throw Object.assign(new Error(message),{code:'INTENT_INVALID',reason,field})
}
function keys(obj,expected,at='$'){
  check(obj&&typeof obj==='object'&&!Array.isArray(obj),undefined,'TYPE',at)
  for(const key of expected)check(Object.hasOwn(obj,key),undefined,'MISSING',at+'.'+key)
  check(Object.keys(obj).length===expected.length,undefined,'EXTRA',at+'.<unexpected>')
}

// JSON.parse accepts duplicate keys. Inspect decoded property names before using values.
export function decode(raw,{allowOperations=false}={}){
  check(typeof raw==='string' && Buffer.byteLength(raw)<=8192 && raw.isWellFormed())
  let data
  try{ data=JSON.parse(raw) }catch{ check(false,undefined,'JSON') }
  if(allowOperations&&Array.isArray(data?.operations)){
    for(const op of data.operations){
      if(!op?.value||typeof op.value!=='object')continue
      check(['add_activity','replace_activity'].includes(op.op)&&!Array.isArray(op.value))
    }
  }
  const frames=[]
  for(const [token] of raw.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}[\]]/gs)){
    if(token==='{'||token==='['){
      // Only these specific paths may add a container. Place arrays
      // contain primitives only. Duplicate keys are checked at every depth.
      const nested=allowOperations&&(data?.version==='intent.v2'||data?.version===1&&Array.isArray(data.places))&&frames.length===3&&
        frames[1].token==='['&&frames[2].token==='{'&&(
          frames[0].key==='operations'&&(['activity','value'].includes(frames[2].key)&&token==='{'||frames[2].key==='order'&&token==='[')||
          frames[0].key==='places'&&token==='['&&['possible','queries','possible_types','search_hints'].includes(frames[2].key))
      check(frames.length<3||nested)
      frames.push({token,keys:new Set()})
    }else if(token==='}'||token===']')frames.pop()
    else if(token.endsWith(':')){
      const key=JSON.parse(token.slice(0,-1))
      check(frames.length && !frames.at(-1).keys.has(key),undefined,'DUP_KEY')
      frames.at(-1).keys.add(key)
      frames.at(-1).key=key
    }
  }
  return data
}
const fields = {
  date:'text',start:'text',end:'text',end_mode:['return','free','fixed'],
  depart_at:'clock',return_earliest:'clock',return_target:'clock',return_latest:'clock',latest_finish:'clock',
  duration_min:'int',theme:['history','market','water','quiet','craft','garden'],walk_m:'int',leg_m:'int',
  rest_min:'int',effort:'text',transport:['walk','transit','car'],spend_fen:'int',spend_basis:'text',
  no_paid_entry:'bool',quiet:'bool'
}
const activityFields={
  activity:'text',visit_mode:['outside','inside','pass','unknown'],stay_min:'int',required:'bool',
  order_locked:'bool',after:'text',window_start:'clock',window_end:'clock',appointment:'clock',last_entry:'clock'
}
// Validate old v1 replies without surfacing the retired trip constraints.
const retired=item=>item.target==='trip'&&['avoid_peak','avoid_crowd'].includes(item.field)
export function inspect(raw,text,revision,existing,available){
  const data=decode(raw)
  keys(data,['version','base_revision','changes','unknown'])
  check(data.version==='intent.v1',undefined,'ENUM','$.version')
  check(data.base_revision===revision,undefined,'REVISION','$.base_revision')
  check(Array.isArray(data.unknown) && data.unknown.length<=16 && data.unknown.every(isString),undefined,'TYPE','$.unknown')
  check(Array.isArray(data.changes) && data.changes.length<=48,undefined,'TYPE','$.changes')
  const ids=new Set(existing), changed=new Set()
  for(const [i,item] of data.changes.entries()){
    const at='$.changes['+i+']'
    keys(item,['op','target','field','value','strength','quote'],at)
    const {op,target,field,value,strength,quote}=item
    check(['add','suggest','change','remove'].includes(op),undefined,'ENUM',at+'.op')
    check(['hard','soft','unknown'].includes(strength),undefined,'ENUM',at+'.strength')
    check(isString(quote) && text.includes(quote),undefined,'QUOTE',at+'.quote')
    check(isString(target)&&validId.test(target),undefined,'TYPE',at+'.target')
    const catalog=target==='trip'?fields:activityFields
    check(typeof field==='string' && (Object.hasOwn(catalog,field)||retired(item)),undefined,'FIELD',at+'.field')
    if(field==='activity' && op==='add' && available.includes(target) && isString(value))ids.add(target)
    check(target==='trip'||ids.has(target),undefined,'TARGET',at+'.target')
    check(!changed.has(target+'.'+field),undefined,'DUPLICATE',at+'.field')
    changed.add(target+'.'+field)
    if(value===null){check(strength==='unknown'||op==='remove',undefined,'TYPE',at+'.value'); continue}
    const type=retired(item)?'bool':catalog[field]
    if(Array.isArray(type))check(type.includes(value),undefined,'ENUM',at+'.value')
    if(type==='bool')check(typeof value==='boolean',undefined,'TYPE',at+'.value')
    if(type==='text')check(isString(value) && quote.includes(value),undefined,'QUOTE_OR_TYPE',at+'.value')
    if(type==='int')check(Number.isSafeInteger(value) && value>=0 && value<=100000000,undefined,'TYPE',at+'.value')
    if(type==='clock')check(isString(value) && /^(?:\+1 )?(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) && clock(quote)===value,undefined,'CLOCK',at+'.value')
    if(field==='after')check(ids.has(value)&&target!==value,undefined,'ORDER',at+'.value')
  }
  return {...data,changes:data.changes.filter(item=>!retired(item))}
}

// intent.v1 constrained profile. No tools, instructions from the user are treated as data.
const compact='只取本轮行程增量。仅输出JSON：{"version":"intent.v1","base_revision":0,"changes":[{"op":"add","target":"a1","field":"activity","value":"午饭","strength":"hard","quote":"午饭"}],"unknown":[]}。照抄base_revision。每项六键，quote为原文连续短语。按顺序给每项活动用available中新编号，activity值只写原文地点或餐名。活动属性另用同编号，visit_mode=outside或inside，stay_min为整数。起终点不列活动，target=trip，field限start、end、end_mode(return或fixed)、depart_at、return_latest、walk_m。时刻HH:MM，米为整数。op用add或change。unknown为字符串数组。未知不猜，不生成路线。'
async function extract(text,draft,revision,generate,controlled){
  if(controlled)check(draft.activities.every((a,i)=>a.id==='a'+(i+1)&&['午饭','雍和宫','国子监','羊蝎子'][i]===a.place),'仅允许已审核的公开案例。')
  const existing=draft.activities.map(a=>a.id)
  const available=Array.from({length:12},(_,i)=>'a'+(i+1)).filter(id=>!existing.includes(id)).slice(0,4)
  const messages=[{role:'system',content:controlled?compact:prompt},{role:'user',content:JSON.stringify({
    base_revision:revision,mode:draft.mode,existing,available,text,...(controlled?{known:draft.activities.map(x=>[x.id,x.place])}:{})
  })}]
  if(Buffer.byteLength(JSON.stringify(messages))>1760)
    throw Object.assign(Error('本轮消息超过模型字节上限，请分轮说明或用表单填写。未发送给模型。'),{code:'MODEL_BUDGET',status:422})
  return inspect(await generate(messages),text,revision,existing,available)
}

const digits='零一二三四五六七八九'
function number(s){
  if(!s)return 0
  if(/^\d+$/.test(s))return Number(s)
  const [t,u]=s.replaceAll('两','二').split('十')
  return u==null?digits.indexOf(t):(t?digits.indexOf(t):1)*10+digits.indexOf(u||'零')
}
function clock(s){
  const parts=s.match(/(?:(上午|早上|中午|下午|晚上|傍晚|凌晨)\s*)?([0-9零一二两三四五六七八九十]{1,3})\s*(?:[:：](\d{2})|[点时](?:(半)|([0-9一二三四五六七八九十]{1,3})分?)?)/)
  if(!parts)return null
  let hour=number(parts[2]),minute=parts[4]?30:number(parts[3]||parts[5])
  if(hour<0||hour>23||minute<0||minute>59)return null
  if(/下午|晚上|傍晚/.test(parts[1]) && hour<12)hour+=12
  if((parts[1]==='凌晨'||parts[1]==='上午')&&hour===12)hour=0
  const pad=n=>String(n).padStart(2,'0')
  return (/次日|第二天|\+1 /.test(s)?'+1 ':'')+pad(hour)+':'+pad(minute)
}
function tripDate(text){
  const relative=text.match(/今天|明天|后天/)
  if(relative)return new Date(Date.now()+28800000+['今天','明天','后天'].indexOf(relative[0])*86400000).toISOString().slice(0,10)
  const d=text.match(/\d{4}-\d\d-\d\d/)?.[0]
  if(d && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d)return d
}
const themes={
  history:/古建|传统建筑|历史|文化古迹|文物/,market:/市井|烟火气|街边小店/,
  craft:/手作|手工|非遗/,garden:/园林|公园/,quiet:/安静|清静|清幽/,water:/河边|滨水|水边|沿河|湖边/
}
const names={午餐:'午饭',中饭:'午饭',午饭:'午饭',晚餐:'晚饭',国子监街:'国子监',五道营胡同:'五道营'}
const canonical=s=>Object.hasOwn(names,s)?names[s]:s
const stopRE=/羊蝎子|午饭|午餐|中饭|雍和宫|国子监街?|五道营(?:胡同)?|方家胡同|箭厂胡同/g
const negated=/不(?:要|想)?(?:去|从|回|到|返回)|取消|删掉|删除|去掉|移除|别去|不去|跳过|不吃|换掉|改去/
const activityWindow=/(\d{1,2}[:：]\d\d)\s*(?:到|至|[-—~～])\s*((?:次日\s*)?\d{1,2}[:：]\d\d)/
const timeKeys=[[/最早|不早于|之后回|以后回/,'earliest'],[/最晚|最迟|不晚于|[以之]?前(?:回|返回|结束|抵达|到达)/,'latest'],[/出发|动身|启程/,'depart'],[/希望|最好|想在|目标/,'target']]
const titles={date:'日期',depart:'出发',start:'起点',endMode:'结束方式',end:'终点',theme:'兴趣',minutes:'漫步时长',earliest:'最早返回',target:'希望返回',latest:'最晚返回',maxWalk:'步行上限',maxSpend:'消费上限',avoidPaid:'避开收费',transport:'交通'}
const labels={history:'历史',water:'滨水',market:'市井',craft:'手作',garden:'园林',quiet:'安静',free:'自由结束',fixed:'指定地点',return:'回起点',walk:'步行',car:'驾车',transit:'公共交通',true:'是',false:'否'}

export async function interpret({text,draft,generate=null,points=[],revision=0,integrated=false,controlled=false}){
  draft=normalizeDraft(draft)
  text=normalizeTurn(text,{model:!!generate})
  check(draft && ['quick','itinerary'].includes(draft.mode) && Array.isArray(draft.activities))
  check(draft.activities.length<=12 && draft.activities.every(a=>a && isString(a.id) && validId.test(a.id) && a.id!=='trip' && typeof a.place==='string'))
  check(Number.isSafeInteger(revision) && revision>=0)
  const delta=generate?await extract(text,draft,revision,generate,controlled):null
  const d=structuredClone(draft),questions=new Set(),changes=[],seen=new Map()
  const ask=q=>questions.add(q)
  const pointName=id=>canonical(points.find(p=>p.id===id)?.name??id)
  const display=v=>Object.hasOwn(labels,v)?labels[v]:v
  const quick=d.mode==='quick'
  const conflicts=new Set()
  function set(key,value){
    if(conflicts.has(key)||seen.has(key)&&seen.get(key)!==value){
      conflicts.add(key)
      ask(titles[key]+'有多个说法，请在表单确认。')
      d[key]=draft[key]
      return
    }
    seen.set(key,value)
    d[key]=value
  }
  function setEnd(value){
    if(/^(?:原地|起点|出发地|原点|出发点|原起点)$/.test(value)||value===d.start){
      set('endMode','return')
      set('end','')
    }else{
      set('endMode','fixed')
      set('end',value)
    }
  }
  const proposed=[]
  const replacements=[]
  function propose(name,clause,position){
    if(!name || name.length>60 || negated.test(clause))return
    proposed.push({name:canonical(name),clause,position})
  }
  if(tripDate(text))set('date',tripDate(text))
  if(/不(?:想)?(?:进(?:入)?|去)?收费|避开收费|只看免费|只去免费/.test(text))set('avoidPaid',true)
  if(d.avoidPaid && /收费也可以|能接受收费/.test(text))ask('已保留不进收费场馆的限制，请本人在表单取消。')
  const positive=text.split(/[，,。；;！!？?\n]/).filter(c=>!negated.test(c)&&!/不(?:要|想)?(?:乘|坐|开车|驾车|打车|喜欢)/.test(c)).join('，')
  for(const [theme,re] of Object.entries(themes))if(re.test(positive)){set('theme',theme);break}
  if(/公交|地铁出行|乘地铁|坐地铁/.test(positive))set('transport','transit')
  else if(/驾车|开车|打车/.test(positive))set('transport','car')
  else if(/全程步行|只走路|只步行/.test(positive))set('transport','walk')
  for(const walk of text.matchAll(/(?:走|步行|距离)[^\d，。]{0,8}(\d+(?:\.\d+)?)\s*(公里|千米|米|km|m)/gi)){
    set('maxWalk',Math.round(Number(walk[1])*(/^(米|m)$/i.test(walk[2])?1:1000)))
  }
  const cost=text.match(/(?:预算|消费|费用|餐费|花费|总共花|总价)[^\d，。]{0,8}(\d+(?:\.\d{1,2})?)\s*(?:块|元)/)
  if(cost)set('maxSpend',Number(cost[1]))
  if(quick){
    const duration=text.replace(/(?:停留|逛|待|游览)\s*[0-9一二三四五六七八九十]+\s*分钟/g,'').match(/(?<!\d)([0-9一二三四五六七八九十]{1,3})\s*分钟/)
    if(duration){
      const n=number(duration[1])
      if([30,45,60,90].includes(n))set('minutes',n)
      else ask(n+' 分钟不在城市探索档位内，请手动选择，不会自动取整。')
    }
  }

  const parts=text.split(/[，,。；;！!？?\n]|然后|接着|再(?=[去到回])|(?=最后)|(?=最早|最晚|最好|希望)|(?<=出发|动身|启程)(?=(?:先)?[去到逛])/)
  let offset=0
  for(const raw of parts){
    const part=raw.trim()
    if(!part)continue
    const pos=text.indexOf(part,offset)
    offset=pos+part.length
    const replace=integrated&&!controlled&&!quick&&part.match(/^(?:请|想|把|请把)?(.*?)(?:改去|改为去|换成|换去|改成去)\s*(.+)$/)
    if(replace&&!/(?:起点|终点|时间|停留|交通|返回|结束|步行|不去|取消|删掉|不要)/.test(replace[1])){
      replacements.push(part)
      const label=replace[1].trim().replace(/^把/,'')
      const index=label.match(/^第([一二三四1-4])(?:站|个地点|个活动|项)$/)
      const selected=index?[d.activities[number(index[1])-1]].filter(Boolean):
        !label?d.activities:d.activities.filter(a=>canonical(label)===pointName(a.place))
      const clause=replace[2]
      const name=clause.split(/(?:外观|入内|参观|停留|拍照|打卡|路过|逛逛|外面|里面|游览|[0-9一二两三四五六七八九十半]+(?:分钟|小时))/)[0].trim()
      const current=selected[0]
      if(selected.length!==1||!name||name.length>60||!/\p{L}/u.test(name)||/(?:园|馆|寺|宫)和.+|[、]|^(?:第.站|地铁|公交|打车)$/.test(name)||
         d.activities.some(a=>a!==current&&pointName(a.place)===canonical(name))){
        ask('请注明要替换的活动序号或原名，并填写一个新地点。原清单已保留。')
        continue
      }
      changes.push('更换地点 '+current.place+' → '+name)
      current.place=name
      propose(name,clause,pos+part.indexOf(name))
      continue
    }
    if(/自由结束|(?:不用|无需|不想|不要|不必|不)(?:返回|回到?)(?:起点|原地|出发地|出发点|$)/.test(part)){
      set('endMode','free');set('end','');continue
    }
    if(negated.test(part)){ask('已保留原活动，请本人在表单确认删除或调整。');continue}
    const t=clock(part)
    if(t && /入场|入园|入馆|闭园|闭馆|开门|关门|开馆|入内/.test(part)){
      ask('最晚入场与返程是不同限制，请依据场馆当日公告核对活动时窗。')
    }else if(t && !activityWindow.test(part)){
      const key=timeKeys.find(([re])=>re.test(part))?.[1]
      if(key && !(key==='depart' && t.startsWith('+1')))set(key,t)
      else ask('请注明 '+t+' 是出发、活动时段、希望还是最晚返回。')
    }
    let start=part.match(/从\s*([^，]{1,60}?)\s*(?:出发|动身|启程|开始|到|去|$)/)?.[1]?.trim()
      ??part.match(/起点(?:是|为|设为|改为|改成|换成|改到|换到|[:：])\s*(.+)/)?.[1]?.trim()
      ??part.match(/^起点\s*([^，]+)$/)?.[1]?.trim()
    if(start){
      start=start.replace(/(?:上午|下午|晚上|中午|早上)?\s*(?:\d{1,2}[:：]\d{2}|[0-9零一二两三四五六七八九十]+[点时](?:半|\d+分)?)\s*$/,'').trim()
      if(!start){ask('请手动选择出发地点。');continue}
      set('start',start)
      if(!/从.+[去到]/.test(part))continue
    }
    // A separate return instruction must not swallow a same-clause stop and its stay.
    const beforeReturn=integrated&&!quick&&part.match(/^(?:在|去|到)([^，,。！？]{1,40}?)(?:外观|停留|入内|参观)\s*\d{1,3}\s*分钟后(?:返回|回到)(?:起点|出发地|原地)$/)
    if(beforeReturn&&!/时间|出发|终点|起点/.test(beforeReturn[1])){
      propose(beforeReturn[1].trim(),part,pos+1)
      setEnd('起点')
      continue
    }
    const lastVisit=/^最后(?:去|到|在)/.test(part)&&!part.endsWith('结束')&&
      (/停留|参观|入内|外观|路过|分钟|小时/.test(part)||/(?:返回|回到?)(?:起点|出发地|原地)|终点|自由结束/.test(text.slice(offset)))
    const end=!lastVisit&&part.match(/(?:返回到?|回到?|最后(?:去|到|抵达|在)|终点(?:为|是|设为|改为|改成|换成|改到|换到|[:：])?)\s*([^\s]+?)\s*(?:结束|即可|$)/)?.[1]
    if(end && !clock(end) && !/(改为|改成|酒店时间|几点|最早|最晚)/.test(end)){
      setEnd(end)
      continue
    }
    const ordinal=part.match(/第([一二三四1-4])(?:站|个地点|个活动|项)/)
    if(ordinal){
      const selected=draft.activities[number(ordinal[1])-1]
      if(selected&&selected.place)propose(pointName(selected.place),part,pos)
      else ask('请核对'+ordinal[0]+'对应的活动。')
      continue
    }
    const other=part.match(/(?:途经|途径|路过|经过|必经|顺路去|(?:^|先|想|再|最后)(?:去|到|逛|参观))\s*([^，]{1,40}?)(?:参观|打卡|停留|转一圈|外面|里面|外观|入内|游览|拍(?:拍)?照|散散?步|看一?看|逛一?逛|只路过|待\s*\d|[0-9一二两三四五六七八九十半]+(?:分钟|小时)|$)/)?.[1]?.trim()
    if(other && !/^(?:餐厅|吃|看看|散步|走走|逛逛|游玩)|点|分钟|历史|古建|收费|安静|人群|[，,]/u.test(other)){
      const names=other.split(/、|(?<=公园|广场|地铁站|博物馆|街|巷|胡同|楼|桥|寺|故居|宫|园|海|湖|馆|院)(?:和|以及|与)/).map(s=>s.trim()).filter(Boolean)
      for(const name of names)propose(name,names.length===1||part.includes('各')?part:name,pos+part.indexOf(name))
      if(names.length>1&&!part.includes('各')&&/分钟|小时/.test(part))ask('多处活动的停留时间，请逐项确认。')
      continue
    }
    const known=[...part.matchAll(stopRE)]
    if(known.length){
      for(let i=0;i<known.length;i++){
        const m=known[i]
        const local=known.length===1?part:part.slice(m.index,known[i+1]?.index)
        propose(m[0],local,pos+m.index)
      }
      continue
    }
    const prior=d.activities.find(a=>a.place && part.includes(pointName(a.place)))
    if(prior){propose(pointName(prior.place),part,pos);continue}
    if(/晚饭|晚餐/.test(part))propose('晚饭',part,pos)
    else if(proposed.length&&/^(?:只)?(?:停留|入内|外观|参观|路过|逛|拍照)/.test(part))proposed.at(-1).clause+='，'+part
  }
  // LLM suggestions are only allowed to add verbatim place mentions. Numeric and
  // safety fields always need independent evidence from the local parser.
  const pendingCorrections=[]
  if(delta){
    const mapped={date:'date',depart_at:'depart',end_mode:'endMode',return_earliest:'earliest',
      return_target:'target',return_latest:'latest',duration_min:'minutes',theme:'theme',walk_m:'maxWalk',
      transport:'transport',spend_fen:'maxSpend',no_paid_entry:'avoidPaid'}
    for(const {op,target,field,value,strength,quote} of delta.changes){
      if(integrated&&op==='change'&&strength==='hard'&&value!==null&&!negated.test(quote)){
        if(target==='trip'&&['start','end'].includes(field)&&seen.get(field)===value)continue
        if(target!=='trip'&&['visit_mode','stay_min'].includes(field)){
          pendingCorrections.push({target,field,value,quote})
          continue
        }
      }
      if(integrated&&op==='change'&&mapped[field]&&target==='trip'&&d[mapped[field]]===value)continue
      if(negated.test(text)||op!=='add'||strength==='unknown'||value===null||negated.test(quote)){
        ask('保留原有条件，请在表单确认模型建议的变更。')
        continue
      }
      if(field==='activity'){
        if(replacements.some(part=>part.includes(value)))continue
        const old=d.activities.find(a=>a.id===target)
        if(old && pointName(old.place)!==canonical(value)){
          ask('同一活动有不同名称，请确认是否换地点。')
        }else if(!proposed.some(p=>p.name===canonical(value)||text.split(value).length===2&&p.name.includes(value))){
          propose(value,quote,text.indexOf(quote)+quote.indexOf(value))
        }
      }else if(field==='start' || field==='end'){
        if(!seen.has(field)){
          if(field==='start')set('start',value)
          else setEnd(value)
        }
      }else{
        const normalized=field==='spend_fen'?value/100:field==='date'?tripDate(value):value
        if(!mapped[field] || d[mapped[field]]!==normalized)ask('请核对表单中的时间、活动和限制，未确认的模型建议未写入。')
      }
    }
    if(delta.unknown.length)ask('模型仍有未识别的信息，请核对本轮原话和草案。')
  }
  if(conflicts.has('end')||conflicts.has('endMode')){
    d.end=draft.end
    d.endMode=draft.endMode
  }
  const mentioned=[]
  for(const {name,clause} of proposed.sort((a,b)=>a.position-b.position)){
    let a=d.activities.find(x=>pointName(x.place)===name)
    if(!a){
      let i=1
      while(d.activities.some(x=>x.id==='a'+i))i++
      a={id:'a'+i,place:name,required:!/(?:可选|有空再去|顺路才去)/.test(clause),visit:'unknown',from:'',to:'',stay:null}
      d.activities.push(a)
      changes.push('加入 '+name)
    }
    mentioned.push(a)
    const window=clause.match(activityWindow)
    if(window){
      const from=clock(window[1]),to=clock(window[2])
      if(from&&to&&(to.startsWith('+1')||to>from)){
        a.from=from
        a.to=to
        changes.push(name+' 活动时间 '+from+'–'+to)
      }else ask('请确认 '+name+' 的起止时刻，跨午夜请注明次日。')
    }
    const duration=clause.match(/(?:待|停留|逛|游览|参观|吃饭|留出|改成了?|改为|改到|外观|入内|外面|里面|拍照|打卡|散步|看)\s*(?:为|约)?\s*([0-9零一二两三四五六七八九十]{1,3}|半)\s*(分钟|个?半?小时)/)
    const visit=/外观|外面|门口|不入内|不进|外部|院外/.test(clause)?'outside':
      /入内|进去|进馆|进园|里面|午饭|午餐|羊蝎子|晚餐|晚饭|参观/.test(clause)?'inside':
      /路过|经过|不停留/.test(clause)?'pass':null
    if(visit && a.visit!==visit){
      if(visit==='pass'&&!duration)a.stay=0
      else if(a.visit==='pass'&&a.stay===0)a.stay=null
      a.visit=visit
      changes.push(name+' '+({inside:'入内',outside:'外观',pass:'路过'})[visit])
    }
    if(duration){
      const minutes=duration[1]==='半'?30:duration[2]==='分钟'?number(duration[1]):
        number(duration[1])*60+(duration[2].includes('半')?30:0)
      if(minutes>0 && minutes<=720){
        if(a.stay!==minutes)changes.push(name+' 停留 '+minutes+' 分钟')
        a.stay=minutes
      }else ask('请确认 '+name+' 的停留时间。')
    }
    if(/必须|必经|一定要/.test(clause))a.required=true
  }
  if(mentioned.some((a,i)=>i&&d.activities.indexOf(a)<d.activities.indexOf(mentioned[i-1]))){
    if(/先(?:去|到|逛|参观).*(?:再|然后|接着)/s.test(text)&&new Set(mentioned).size===mentioned.length&&mentioned.length===d.activities.length&&!negated.test(text)){
      d.activities=mentioned
      changes.push('调整顺序 '+mentioned.map(a=>a.place).join(' → '))
    }else ask('原有活动顺序与新描述不同，请手动确认顺序。')
  }
  // Activity corrections can only be judged after the text parser has applied the current clause.
  for(const {target,field,value,quote} of pendingCorrections){
    const activity=d.activities.find(a=>a.id===target)
    if(!activity||!quote.includes(pointName(activity.place))||activity[field==='visit_mode'?'visit':'stay']!==value)
      ask('到访方式或停留时间与原文不一致，请在表单核对。')
  }
  for(const [key,title] of Object.entries(titles)){
    if(d[key]!==draft[key])changes.push(title+' '+(draft[key]?display(draft[key])+' → ':'')+(display(d[key])||'未指定'))
  }
  if(!d.date)ask('哪天出行？')
  if(!d.start||!d.depart)ask([!d.start?'从哪里':'',!d.depart?'几点':''].filter(Boolean).join('，')+'出发？')
  if(d.endMode==='fixed' && (!d.end || (d.end==='酒店'&&pointName(d.start)!=='酒店')))ask('请确认终点，酒店是否与起点相同？')
  if(!quick){
    if(proposed.length>=3 && draft.activities.length && d.start && d.depart && d.earliest && d.latest && !seen.has('depart') && !seen.has('latest')){
      ask('请核对表单中预填的出发点和时刻、最早和最晚返回时间，以及场馆是否入内。')
    }
    const missing=['earliest','target','latest'].filter(k=>!d[k]).map(k=>titles[k])
    if(!integrated&&d.endMode!=='free' && missing.length)ask('请补充'+missing.join('、')+'时间，无限制可留空。')
    if(integrated&&d.endMode!=='free'&&!d.latest)ask('有最晚返回时间吗？没有限制可留空。')
    if(!d.activities.length)ask('有哪些必经活动？')
    const unknown=d.activities.filter(a=>a.visit==='unknown').map(a=>pointName(a.place))
    if(unknown.length)ask(unknown.join('、')+' 是否入内？请核对预约及最晚入场。')
    if(integrated){
      const empty=d.activities.filter(a=>a.stay==null).map(a=>a.place)
      if(empty.length)ask(empty.join('、')+' 各停留几分钟？')
      for(const a of d.activities){
        if(['午饭','羊蝎子','晚饭'].includes(a.place))ask(a.place+' 还需确认具体分店。')
        if(/午饭|羊蝎子|晚饭/.test(a.place)&&!a.from)ask(a.place+' 最早几点开始用餐？')
      }
    }else{
      if(d.activities.some(a=>a.stay==null))ask('请填写各项活动的停留分钟数。')
      if(!d.transport||d.maxSpend==null)ask('请核对交通和消费偏好。')
    }
  }
  if(d.activities.length>4)ask('首轮最多四项活动，已保留原清单，请手动调整。')
  if(!changes.length)ask('本轮没有改动，请核对现有填写内容或手动调整。')
  return {draft:d,questions:[...questions],changes,source:generate?'qwen-plus':'local_rules'}
}
