const el = id => document.getElementById(id)
const places = {'1':'园林', '2':'艺术', '3':'历史建筑'}
const pair = row => row.stops.map(id => places[id]).join(' + ')
const steps = [
  ['initial','初次选路','三个组合的兴趣覆盖率相同。还没有历史偏好时，按原始顺序推荐。'],
  ['stay','建议多停留','上一趟给了四星，第二站希望停留 20 分钟。行程里保存了这条建议，下一趟不会据此自动延长停留。'],
  ['enabled','开启个性化','这位访客允许使用主题评价，但还没给任何主题打分，所以首选没有变化。'],
  ['liked','喜欢历史','访客给历史主题选了“喜欢”。新权重为 0.20。两站里有一处历史建筑，平均匹配值为 0.10，改变了同分时的顺序。'],
  ['other','换一位访客','访客 B 同样开启了个性化，但没有自己的主题评价。访客 A 的喜好和行程不会带到这里。'],
  ['restored','恢复原访客','访客 A 另行开启设备记忆，重新建立会话后，历史偏好仍可用于推荐。'],
  ['withdrawn','撤回主题评价','历史主题的影响已撤回。首选恢复，原来的四星和第二站 20 分钟建议仍保存在这趟行程里。']
]
try {
  const response = await fetch('/result.json')
  if (!response.ok) throw Error('demo unavailable')
  const results = await response.json()
  function choose(id) {
    const {weight,routes} = results[id]
    for (const b of el('actions').children) b.setAttribute('aria-pressed', String(b.dataset.id === id))
    el('meta').textContent = '访客 ' + (id === 'other' ? 'B' : 'A') + '　/　历史主题权重　' + (weight === null ? '无' : weight.toFixed(2))
    el('best').textContent = '首选　' + pair(routes[0])
    el('reason').textContent = steps.find(row => row[0] === id)[2]
    el('rows').replaceChildren()
    for (const item of routes) {
      const row = el('rows').insertRow()
      for (const value of [pair(item), item.coverage+'%', item.history.toFixed(2)]) row.insertCell().textContent = value
    }
  }
  for (const [id,label] of steps) {
    const button = document.createElement('button')
    button.dataset.id = id
    button.textContent = label
    button.onclick = () => choose(id)
    el('actions').append(button)
  }
  choose('initial')
} catch {
  el('meta').textContent = '请检查本地演示是否仍在运行，然后刷新页面。'
}
