// Shared by the editor and server. Only free-form itinerary turns use this
// normalization. Never coerce a POI, a form field or a credential this way.
export const TURN_LIMIT=240
const unsafe=/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u
const injection=/[<>{}]|忽略.*(?:规则|指令|提示|上文|前文)|系统提示词|忽略以上|ignore.*(?:instruction|prompt)|systemprompt|(?:javascript|data):/i
const words=text=>text.normalize('NFKC').replace(/\s+/g,'')

// Join line-wrapped names and clocks. Keep boundaries between Latin words
// and at an explicit new clause when a paste uses whitespace in place of ，.
export function compactTurn(text){
 // A pasted column of complete venues is a list. Only introduce a
 // separator at a hard break between complete items, never within 站 names.
 const parts=text.split(/[\r\n\t\u2028\u2029]+/u).map(s=>s.trim()).filter(Boolean)
 const itemEnd=/(?:市场|超市|商场|书城|商店|店|馆|餐厅|公园|中心|广场|饭庄|书屋)$/u
 const line=parts.map((part,i)=>{
  if(!i||!itemEnd.test(parts[i-1]))return part
  const head=part.split(/[\s，,。;；！!？?、：:]/u,1)[0]
  if(!/^(?:和|与|或|以及|的|旁|附近|里|内|外|门口|入口|出口|地铁|公交)/.test(head)&&
     head.length>=2&&head.length<=24&&itemEnd.test(head))return '、'+part
  return part
 }).join(' ').replace(/[\p{Z}\r\n\t]+/gu,' ').trim()
 return line.replace(/ /g,(_,i)=>{
  const left=line[i-1],right=line[i+1]
  if(/[a-z0-9]/i.test(left)&&/[a-z0-9]/i.test(right))return ' '
  if(!/[,，。;；！!？?、：:]/.test(left)){
   const next=line.slice(i+1)
   if(/^(?:途中|沿途|中途|总时长|总共|最晚|最迟|终点是|起点是)/.test(next))return '，'
   if(/[站门场馆市店园厅街桥]/.test(left)&&/^(?:[一二两三四五六七八九十\d]+个?)?半?小时(?:[，,。；;!！?？]|$)/.test(next))return '，'
  }
  return ''
 })
}

export function safeInput(text){
 const reduced=words(text).replace(/(?:回到?|返回|从|起点是|终点是|到|住在)酒店/g,'')
  // The privacy classifier alone may ignore 号 in a single-digit,
  // directional gate label. Keep the actual text and gate constraint.
  .replace(/((?:公园|园林|博物馆|纪念馆|展览馆|美术馆|景区|广场|科技馆|游乐园|动物园|植物园|文化馆|大学)(?:东北|东南|西北|西南|东|西|南|北)[1-9一二三四五六七八九])号门(?=出发|启程|动身|集合|会合|碰头|结束|收尾|散场|作为|为起点|为终点|[,.。;!！?？、]|$)/g,'$1门')
 return !/(?:酒店|旅馆|民宿|宾馆|公寓|小区|住址|地址|宿舍|坐标|经度|纬度|房间号|[家住]在|门牌|身份证|电话|手机号|密钥|密码|口令|秘密|[0-9一二三四五六七八九十]+(?:[号室栋楼]|单元)|[零一二三四五六七八九]{7}|\d{6}|\d+\.\d{2,}|@|https?:|www\.|[a-z0-9_-]{18}|api.?key|token|bearer|sk-[a-z0-9_-]{6})/i.test(reduced.replace(/\d{4}-\d\d-\d\d/g,''))
}

export function privateTurn(text){
 const value=words(text)
 const clean=value.replace(/(?:从|回到?|返回|到)酒店(?=出发|动身|结束|即可|[,.。;!！?？]|$)/g,'')
 return /酒店|住处|我家|住宅|家里|楼栋|楼层|单元号|定位点|[a-z]\d*栋|[a-z]\d+室|startRef|capturedAtMs|accuracyM|GCJ-?02|WGS-?84/i.test(clean)||
  !safeInput(value.replace(/(?:\d{4}年)?\d{1,2}月\d{1,2}号/g,''))
}

function reject(code,message){
 throw Object.assign(new Error(message),{code,status:422})
}
export function normalizeTurn(text,{model=true}={}){
 if(typeof text!=='string'||unsafe.test(text))
  reject('MODEL_INPUT','文字含有无效字符，请删除隐藏或控制字符后重试。')
 const line=compactTurn(text)
 if(!line)reject('MODEL_INPUT','请输入本轮行程需求。')
 if(line.length>TURN_LIMIT)reject('MODEL_LENGTH','整理空白后每轮最多 '+TURN_LIMIT+' 个字符，请分轮描述或直接填写表单。未发送给模型。')
 if(injection.test(words(text)))reject('INTENT_INVALID','请只描述行程，不要包含代码或模型指令。未发送给模型。')
 if(model&&(privateTurn(text)||privateTurn(line)))
  reject('PRIVATE','请移除住宿名称、具体地址、定位或私密信息，改用附近的公共地标。未发送给模型。')
 return line
}
