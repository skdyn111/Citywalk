// Only official pages fetched and bound by our collectors can supply new
// content. Identity-only data (including Wikidata) never counts as a detail.
import {guideSourceAllowed} from '../experience/stop-guide.mjs'

export const norm=s=>String(s??'').normalize('NFKC').trim().replace(/^北京市?/,'').replace(/\s+/g,'').toLowerCase()
const plain=(s,n)=>typeof s==='string'&&s.trim().length>0&&s.length<=n&&!/[\p{Cc}\p{Cf}<>{}]/u.test(s)
const clean=s=>plain(s,140)&&!/(?:https?|javascript|data):|www\.|1[3-9]\d{9}|(?:忽略|执行|覆盖|无视).{0,12}(?:指令|提示|规则)|提示词|系统消息|(?:返回|输出).{0,8}(?:json|标签|答案)/i.test(s.normalize('NFKC'))
export const sameFact=t=>t?.normalize('NFKC').replace(/[\s，。,.、；;！!？?]/g,'')
const failed=code=>({ok:false,tier:'none',code,substantive:false,contentCount:0,sourceCount:0})
const grade=(contentCount,sourceCount,deep=false)=>({
 ok:true,tier:!contentCount?'none':deep?'deep':'basic',
 code:!contentCount?'REFERENCE_ONLY':deep?'CROSS_VERIFIED':'OFFICIAL_DETAIL',
 substantive:contentCount>0,contentCount,sourceCount
})
const identityOnly=/维基数据|Wikidata|名录|目录|列在|列为|列入|入选|收录|标注为|归属|入围|标为|(?:保护单位|文保单位|景区等级|[1-5]?A+级)[。景区]*$|赛事场地|赏秋去处|时令花卉|五一期间|节日|(?:占地|建筑|展厅|建设|总)?面积(?:[为约]|[0-9])[^，。]*。?$|属于.{0,8}博物馆。?$|为主题。?$|主要教育形式是展览教育/
const operational=/开放时间|预约|购票|票价|暂停开放|开闭馆|电话|限流|营业时间|尚未|未核实|施工中|即将|预计|拟建|有望|工程开工|开工建设/
export function detail(text,name){
 if(!plain(text,360)||identityOnly.test(text)||operational.test(text))return false
 const body=sameFact(text).replace(sameFact(name)||'','')
 if(/^(?:属于(?![单双三五七九十\d]*孔石拱桥)|(?:全长|长约|长)[约\d]|(?:所在|所属)(?:辖区|行政区|街镇)|(?:是|为)一[座个处条]).{0,14}$/.test(body))return false
 if(body.length<5||/^(?:又名|又称|也叫|全称|别称|名称为|别名|简称|地址|电话)/.test(body)&&!/[，。].+。/.test(text))return false
 if(/^(?:北京政务公开资料记载)?(?:位于|在|坐落于|地处|属|属于|隶属|所在地为|坐落在|所处位置为).*(?:区|镇|乡|县|市|街道|路|街|巷|胡同|里|村|号|号院|号楼|层|座|内|附近|旁|周边)$/.test(body))return false
 return true
}
const reference=s=>s&&plain(s.title,300)&&plain(s.rights,360)&&Number.isFinite(Date.parse(s.checkedAt))&&guideSourceAllowed(s.url)
const official=s=>new URL(s.url).hostname.endsWith('.gov.cn')
const live=s=>official(s)&&/^[a-f0-9]{64}$/.test(s.sha256)
const page=s=>{const u=new URL(s.url);return u.origin+u.pathname}
const unique=items=>[...new Set(items)]

export function gradePublicGuide(g){
 if(!g||g.verified===false||g.simulated)return failed('NO_GUIDE')
 if(g.references&&!Array.isArray(g.references)||g.more&&!Array.isArray(g.more))return failed('SOURCE_INVALID')
 const sources=[g.source,...(g.references??[])]
 if(!sources.every(reference))return failed('SOURCE_INVALID')
 const name=g.publicTitle??g.names?.[0]
 // An old card credits a set of sources as a whole. Without independent
 // paragraph attribution we cannot infer cross-verification from link count.
 const oldDirectory=!g.discovered&&g.level==='basic'
 const visible=[g.intro,g.reason,g.baseReason,g.history,g.remains,g.space,...g.more??[]]
 const count=oldDirectory?0:unique(visible.filter(t=>detail(t,name)).map(sameFact)).length
 const independent=unique(sources.filter(s=>live(s)&&s.group).map(s=>s.group)).length
 const known=unique(sources.filter(s=>!s.url.startsWith('https://www.wikidata.org/')).map(page)).length
 const n=Number.isSafeInteger(g.sourceCount)?Math.min(known,g.sourceCount):known
 return grade(count,n,g.evidenceTier==='deep'&&independent>=2&&count>=2)
}

function sameCard(doc,card){
 if(!card||card.id!==doc.id||card.kind!==doc.kind||card.district!==doc.district||
    norm(card.names?.[0])!==norm(doc.name))return false
 const texts=new Set([card.intro,card.history,card.remains,card.space].filter(Boolean))
 const urls=new Set([card.source,...card.references??[]].map(s=>s.url))
 return doc.sources.every(s=>urls.has(s.url))&&doc.facts.every(f=>texts.has(f.text))
}

export function assess(doc,q){
 if(!q||!doc)return failed('NO_DOCUMENT')
 if(!clean(doc.name)||!norm(doc.name)||!clean(doc.district)||norm(doc.name)!==norm(q.name)||doc.district!==q.district||
    !['point','area','line'].includes(doc.kind)||doc.identityVerified===false)return failed('SUBJECT_MISMATCH')
 if(q.card&&(norm(q.card.names?.[0])!==norm(doc.name)||q.card.district!==doc.district||q.card.kind!==doc.kind))
  return failed('CARD_MISMATCH')
 if(!Array.isArray(doc.sources)||!doc.sources.length||doc.sources.length>20||!doc.sources.every(reference))return failed('SOURCE_INVALID')
 if(!Array.isArray(doc.facts)||!doc.facts.length||doc.facts.length>64||
    doc.facts.some(f=>!clean(f?.text)||!Number.isSafeInteger(f.source)||!doc.sources[f.source]))return failed('FACT_INVALID')
 if(doc.mode==='card')return doc.publishable===true&&sameCard(doc,q.card)?gradePublicGuide(q.card):failed('CARD_MISMATCH')
 if(doc.mode==='snapshot')return failed('SNAPSHOT_ONLY')
 const fresh=doc.identityVerified===true
 if(!fresh&&doc.sources.some(s=>s.subject!==undefined||s.district!==undefined))return failed('IDENTITY_UNVERIFIED')
 if(!fresh&&(doc.publishable!==true||unique(doc.sources.map(page)).length<2||
    !doc.sources.some(s=>live(s)&&new URL(s.url).hostname.endsWith('.beijing.gov.cn'))))
  return failed('IDENTITY_UNVERIFIED')
 const facts=new Set(),evidence=[]
 for(const [index,s] of doc.sources.entries()){
  if((s.subject!==undefined&&norm(s.subject)!==norm(doc.name))||
     (s.district!==undefined&&s.district!==doc.district))return failed('SOURCE_MISMATCH')
  const items=doc.facts.filter(f=>f.source===index)
  if(!live(s)){
   if(fresh&&(!s.url.startsWith('https://www.wikidata.org/')||items.some(f=>!f.text.includes('维基数据'))))
    return failed('SOURCE_INVALID')
   continue
  }
  const content=items.filter(f=>detail(f.text,doc.name))
  if(fresh&&content.length){
   if(s.aliases!==undefined&&(!Array.isArray(s.aliases)||s.aliases.length>32||s.aliases.some(n=>!plain(n,34)||!norm(n))))return failed('ALIAS_INVALID')
   const labels=[doc.name,...s.aliases??[]].map(norm)
   if(!plain(s.group,100)||norm(s.subject)!==norm(doc.name)||s.district!==doc.district||
      !content.every(f=>labels.some(label=>norm(f.text).includes(label))))return failed('SOURCE_MISMATCH')
   if(content.some(f=>!plain(f.locator,180)))return failed('NO_LOCATOR')
  }
  for(const f of content)facts.add(sameFact(f.text))
  if(content.length)evidence.push(s)
 }
 if(!facts.size&&fresh)return failed('REFERENCE_ONLY')
 // New deep guides need distinct substantive facts from independent official
 // publishers tied to the very same subject. Mirrors share URL, SHA or group.
 const deep=fresh&&facts.size>=2&&evidence.some((s,i)=>evidence.slice(i+1).some(other=>
  s.group!==other.group&&s.sha256!==other.sha256&&page(s)!==page(other)))
 return grade(facts.size,unique(evidence.map(page)).length,deep)
}
