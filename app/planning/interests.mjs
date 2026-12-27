// A local, reviewable vocabulary. Public definitions are also the persistence allow-list.
// Input synonyms are separate from words that provide evidence in a place listing.
const aliases = new Map()
export const themeKey=theme=>theme==='history'?'historic':theme==='craft'?'art':theme
// An art angle can cover a gallery or sculpture. It is not proof of handcraft.
export const craftEvidence=/手作|手工艺|手工制作|传统工艺|工艺美术|非遗工坊|手工坊|陶艺|剪纸|刺绣|木工坊|扎染|皮具工坊/
export const guideThemeKey=(theme,guide)=>theme==='craft'&&!craftEvidence.test(guide?.angles?.art??'')?null:themeKey(theme)
function define(key, label, category, words, evidence, synonyms) {
  const definition = Object.freeze({key, label, category, keywords:Object.freeze(words.split(' ')), evidence})
  for (const term of [key, label, ...synonyms.split(' ')]) aliases.set(term, definition)
  return definition
}

export const INTERESTS = Object.freeze([
  define('historic','历史建筑','古迹与历史场馆','古建 故居 会馆 古迹 寺庙 牌楼 城楼 王府 书院 历史建筑 纪念馆',
    '核对地点名称或细分类中的古建、故居等线索，年代需另查。','历史 古建 古建筑 传统建筑 人文历史 历史文化 古迹 文化古迹 老建筑'),
  define('modern','现代建筑','城市建筑与地标','现代建筑 摩天楼 摩天大楼 塔楼 大厦 电视塔 体育场 大剧院',
    '核对建筑名称及地标类型，建筑年代和风格尚需核实。','当代建筑 现代地标 城市天际线 摩天楼'),
  define('street','街巷','街区与步行街','胡同 老街 里弄 街巷 巷弄 小巷 步行街 历史街区 斜街 大街',
    '核对街巷名称或街区类型，通行条件以现场为准。','街区 街道 老街 街巷漫步 胡同 小巷 里弄'),
  define('garden','自然园林','公园与园林','公园 园林 花园 游园 绿地 植物园',
    '核对公园、园林名称或类型，花期和入园条件未知。','园林 公园 自然 公园绿地 公园园林 花园 自然风光'),
  define('water','滨水','河湖与岸线','水岸 滨水 亲水 滨河 沿河 河畔 湖畔 湖滨 江畔 滨江 滨湖 河岸 湖岸 湿地 码头 水榭 运河 什刹海 后海 护城河',
    '核对河岸、湖畔等名称或类型，临水通行和视野未知。','水岸 水景 亲水 河边 湖边 滨水风光 河湖'),
  define('market','市井','市集与街市','市集 集市 早市 夜市 菜市 菜场 农贸市场 民俗街 小吃街 美食街',
    '核对地点是否标明街市或市场，当天开市情况未知。','市集 市场 烟火气 市井生活 菜市场 夜市'),
  define('food','咖啡餐饮','餐饮与小吃','小吃 餐厅 饭馆 酒楼 咖啡 面馆 茶馆 美食 糕点 甜品 烘焙',
    '核对餐饮名称或类型，口味、营业和消费待核实。','美食 小吃 餐饮 地方美食 特色美食 美食小吃 咖啡'),
  define('photo','摄影','观景与摄影点','观景台 观景点 摄影点 取景地 摄影基地 观景平台 观景塔',
    '核对地点是否标明观景或摄影点，光线和拍摄许可未知。','拍照 摄影打卡 拍照打卡 观景 取景'),
  define('art','手作艺术','艺术空间与工坊','美术馆 艺术馆 艺术区 艺术中心 艺术空间 画廊 雕塑 艺术园 手作 手工艺 手工坊 陶艺',
    '核对艺术场馆或工坊名称及类型，展期和入场条件待核实。','艺术 手作 手工艺 美术 艺术展 艺术展览 画廊 美术馆 当代艺术'),
  define('industrial','工业遗产','工业遗址与旧厂房','工业遗产 工业遗址 工业博物馆 老厂房 旧厂房 厂旧址 厂遗址 工业遗存',
    '核对名称或类型中的旧厂房、工业遗址等线索，遗产认定和开放状态需另查。','工业遗址 工业遗存 老厂房 旧厂房 工业考古'),
  define('bookstore','独立书店','书店与书屋','独立书店 独立书屋 独立书局',
    '仅名称或类型明确标注独立书店才算匹配。普通书店的独立经营属性未知。','独立书屋 独立书局 独立书铺'),
  define('commerce','商业购物','商业街与商圈','商业街 商圈 购物中心 商业中心 步行商业街 商业步行街 百货商场 商业街区',
    '优先选有名称或分类依据的商业街、商圈和购物中心。周边不同业态的样本仅作逛街线索。','商业 购物 逛街 购物逛街 逛商场 商场 购物街')
])

export function normalizeInterest(text) {
  if (typeof text !== 'string' || text.length > 80) return null
  const term = text.normalize('NFKC').toLowerCase().trim()
    .replace(/^(?:我)?(?:喜欢|偏爱|想看|想去|想逛|对)\s*/, '')
    .replace(/(?:感兴趣)?[。!！]*$/, '').trim()
  if(aliases.has(term))return aliases.get(term)
  // A unique catalog cue may propose its broader category. It is never
  // applied without showing the resulting label and retrieval terms first.
  const possible=INTERESTS.filter(d=>d.keywords.includes(term))
  return possible.length===1?possible[0]:null
}
