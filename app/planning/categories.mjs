// Public search vocabulary. Match the POI's own name or specific commercial type.
// Never turn an arbitrary model string into a vendor keyword or endpoint parameter.
const rows=[
 ['菜市场|菜场|农贸市场|蔬菜市场|农副产品市场','菜市场',/菜市|菜场|农贸|蔬菜市场|果蔬市场|农副产品市场/,/^06/,20],
 ['面馆|拉面馆|面食馆|面店|面条店|面食店','面馆',/面馆|面庄|面食|面条|面铺|面坊|面店|拉面|炸酱面|打卤面|刀削面|板面|担担面|热干面|牛肉面|小面|拌面|米线面食/,/^05/,30],
 ['超市|超级市场|生鲜超市|大型超市','超市',/超市|超级市场|超级商场/,/^06/,10],
 ['咖啡店|咖啡馆|咖啡厅|咖啡','咖啡',/咖啡|coffee|café|星巴克/i,/^05/,20],
 ['便利店|便利商店','便利店',/便利店|便利商店|便利超商/,/^06/,5],
 ['书店|书屋|书城','书店',/书店|书屋|书城|图书大厦/,/^06/,20],
 ['面包店|烘焙店','面包店',/面包|烘焙/,/^(05|06)/,10],
 ['早餐|早饭|早点|早餐店','早餐',/早餐|早点|早饭|早膳|包子铺|豆浆店|豆汁店/,/^05/,20,'inside','meal','早点',/培训|原料|批发|加工厂/],
 ['午餐|中饭|午饭|晚餐|晚饭|饭馆|餐馆|餐厅|饭店|餐饮店','餐厅',/餐厅|饭馆|餐馆|饭店|快餐|中餐|西餐|面馆/,/^05/,40],
 ['小吃|小吃店','小吃',/小吃/,/^05/,15],
 ['茶馆|茶楼','茶馆',/茶楼|茶馆|茶室/,/^05/,25],
 ['药店|药房','药店',/药房|药店|医药商店/,/^09/,5],
 ['公园|街心公园|城市公园','公园',/公园|街心花园/,/^1101/,20,'outside'],
 ['博物馆','博物馆',/博物馆|博物院/,/^14/,45],
 ['美术馆','美术馆',/美术馆/,/^14/,30],
 ['文化馆','文化馆',/文化馆|群众艺术馆/,/^14/,35],
 ['展览馆|展馆|艺术展馆|展览中心','展览馆',/展览馆|展览中心|展馆|美术馆|艺术馆|画廊/,/^(14|11)/,40],
 ['胡同|历史街巷|老胡同','胡同',/胡同|历史街巷|历史街区/,/^(19|11|16)/,10,'outside'],
 ['图书馆','图书馆',/图书馆/,/^14/,30],
 ['商场|购物中心','购物中心',/商场|购物中心|商厦/,/^06/,25],
 ['水果店|水果摊','水果店',/水果|鲜果|果蔬|蔬果|鲜切果|果品|瓜果|果园鲜|百果园/,/^06/,10,'inside','shopping','水果',/批发|加工厂|果汁|果茶|饮品|干果|坚果|糖果|果蔬脆|水果捞|水果蛋糕|水果沙拉/],
 ['花店|鲜花店','花店',/花店|花艺|鲜花店/,/^06/,10],
 ['奶茶店|奶茶','奶茶',/奶茶|茶饮/,/^05/,10],
 ['洗手间|公厕|卫生间','公共厕所',/公厕|公共厕所|卫生间/,/^20/,5],
 // A category can have several storefront names. Keep product words (e.g.
 // 茶、电影) out of categoryNames so they don't match an unrelated place.
 ['包子铺|包子店|包子馆|包子坊|小笼包店','包子',/包子|小笼包|生煎包|灌汤包|蒸包|包铺|包点/,/^05/,15,'inside','meal','小笼包',/包子[馅皮]|加工厂|批发/],
 ['甜品店|甜点店|甜品屋|甜品铺|甜品馆|甜品站','甜品',/甜品|甜点|甜食|糖水|甜汤|双皮奶|甜品站/,/^(05|06)/,20,'inside','meal','甜点',/原料|原材料|批发|加工厂/],
 ['纪念品店|文创店|文创商店|纪念品商店|礼品店|伴手礼店','文创',/文创|纪念品|伴手礼|旅游商品|旅游礼品|旅游工艺品/,/^06/,15,'inside','shopping','纪念品',/园区|产业园|创业园|基地|办公室|设计室|工作室|写字楼|批发/],
 ['饺子馆|饺子店|水饺店|水饺馆','饺子',/饺子|水饺|蒸饺|锅贴饺|煎饺/,/^05/,30,'inside','meal','水饺',/饺子[馅皮]|批发/],
 ['火锅店|火锅馆|火锅城','火锅',/火锅|涮肉|涮羊肉|涮锅/,/^05/,60,'inside','meal','涮肉',/底料|调料|食材|批发/],
 ['烤鸭店|烤鸭馆','烤鸭',/烤鸭|全聚德|便宜坊/,/^05/,50,'inside','meal','北京烤鸭'],
 ['蛋糕店|蛋糕房|蛋糕坊','蛋糕',/蛋糕|西饼|西点/,/^(05|06)/,15,'inside','meal','西点',/原料|模具|批发/],
 ['冰淇淋店|冰激凌店|冰淇淋屋','冰淇淋',/冰淇淋|冰激凌|冰激淋|雪糕|冰品|gelato|icecream/i,/^(05|06)/,10,'inside','meal','冰激凌',/原料|批发/],
 ['茶叶店|茶庄|茶行|茶叶专卖店','茶叶',/茶叶|茶庄|茶行|茶业/,/^06/,15,'inside','shopping','茶庄',/批发/],
 ['特产店|土特产店|特产商店','特产',/特产|地方名产/,/^06/,15,'inside','shopping','土特产',/批发/],
 ['电影院|影城|影院','电影院',/电影院|影院|影城|影剧院/,/^08/,120,'inside','culture','影城',/家庭影院|影音器材/],
]
// A single search has one keyword. Alternate terms can only be tried within
// the remaining request budget and are checked against the same predicate.
const alternatives={
 '面馆':['拉面'],'菜市场':['农贸市场'],'便利店':['便利商店'],'咖啡':['咖啡馆'],
 '超市':['超级市场'],'展览馆':['美术馆'],'餐厅':['饭馆'],'公园':['街心花园'],
 '茶馆':['茶楼'],'书店':['书城'],'药店':['药房'],'花店':['鲜花店']
}
const activityTypes={
 meal:['面馆','餐厅','早餐','小吃'],
 shopping:['菜市场','超市','便利店','书店','面包店','药店','购物中心','水果店','花店'],
 rest:['咖啡','茶馆','奶茶'],
 culture:['博物馆','美术馆','展览馆','图书馆','文化馆'],
 observe:['公园','胡同']
}
const categories=new Map()
for(const [names,keywords,pattern,type,stay,visit='inside',kind,alternate,exclude] of rows){
 const activityType=kind??Object.keys(activityTypes).find(t=>activityTypes[t].includes(keywords))??'other'
 const alternates=Object.freeze(alternate?[alternate]:alternatives[keywords]??[])
 const rule=Object.freeze({keywords,alternates,activityType,pattern,type,stay,visit,exclude})
 for(const name of names.split('|'))categories.set(name,rule)
}
export const categoryFor=name=>categories.get(name)
export const categoryNames=[...categories.keys()].sort((a,b)=>b.length-a.length)
export function matchesCategory(category,p){
 const rule=categoryFor(category)
 if(!rule||!p.name||p.inaccessible||p.closed)return false
 if(p.typecode&&!rule.type.test(p.typecode))return false
 const name=p.name.normalize('NFKC').replace(/\s+/g,'')
 if(/停车|公交站|地铁站|出入口|售票|管理处|办事处|办公区|配送中心|仓库|公司|培训|设备|公寓|住宅|小区|酒店|歇业|停业|关闭|暂停|(?:入口|出口|门|市场店|超市店)$/.test(name))return false
 const own=name.replace(/\([^()]*\)$/,'')
 if(rule.exclude?.test(own))return false
 if(category==='生鲜超市'&&!/生鲜/.test(own)||category==='大型超市'&&!/大型/.test(own+' '+p.type))return false
 if(rule.keywords.startsWith('菜市场')&&/超市|便利店|肉铺|专卖店|大排档/.test(own))return false
 if(rule.keywords==='面馆'&&/面包|糕点|面粉|粮油|零售|批发|加工厂|生面条/.test(own))return false
 if(rule.keywords==='胡同'&&!/(?:胡同|历史街巷|历史街区)$/.test(own))return false
 return rule.pattern.test(own)||rule.pattern.test(p.type??'')||
   rule.keywords==='超市'&&/^0604\d\d$/.test(p.typecode)||rule.keywords==='咖啡'&&/^0505\d\d$/.test(p.typecode)
}
