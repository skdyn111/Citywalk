// This module is injected only into the two public handset documents.
const key='cw-consent-2.8-v3'
let accepted=false
try{accepted=sessionStorage.getItem(key)==='yes'}catch{}
const entry=location.pathname==='/experience/index.html'?'/experience/index.mjs':'/r1/main.mjs'
async function launch(mapClick){
  // Service consent is tab-local. Map consent is a single foreground click.
  const cancel=()=>{if(document.hidden)mapClick=null}
  if(mapClick)document.addEventListener('visibilitychange',cancel)
  try{
    const app=await import(entry)
    if(mapClick)await app.openEntryMap?.(mapClick,()=>!!mapClick&&!document.hidden)
  }
  catch{
    const dialog=document.createElement('dialog')
    dialog.className='cw-privacy'
    dialog.innerHTML='<p>页面未能完整加载。请检查网络后重试。</p><button type="button">重新加载</button>'
    dialog.querySelector('button').onclick=()=>location.reload()
    document.body.append(dialog)
    dialog.showModal()
  }
  finally{document.removeEventListener('visibilitychange',cancel)}
}
function show(review=false){
  if(document.querySelector('dialog.cw-privacy'))return
  const dialog=document.createElement('dialog')
  dialog.className='cw-privacy'
  dialog.setAttribute('aria-labelledby','cw-notice-title')
  dialog.innerHTML=`
    <div class="cw-copy">
      <small>Citywalk · 北京漫步</small>
      <h2 id="cw-notice-title">出发前，请了解数据用途</h2>
      <p>为查找地点和规划路线，Citywalk 会把你选择的公开地点、出行时间和路线所需坐标发给高德软件有限公司。请勿输入住址、电话或其他私人信息。</p>
      <p>打开底图时，高德会接收地图范围、网络地址及必要的浏览器和设备信息。底图可随时关闭，前台定期续期，切后台收起，重开另计次数。</p>
      <p>单次定位、使用 DeepSeek 整理需求和跨次保存记录都会单独询问。</p>
      <details>
        <summary>用户协议与隐私政策</summary>
        <p>本界面展示北京漫步规划流程。请勿批量调用、转售数据或共享访问凭据。路线和开放信息仅供参考，出行时请以现场标识为准。</p>
        <p>服务器用匿名 Cookie 区分访客，用网络地址限制访问频率。会话按 48 小时管理，活跃使用可续期。开启设备记忆后，历史、偏好、评价、进度和已保存条件最多保留 30 天。你可以在设置中关闭记忆或清除数据。共用手机时请在离开前清除数据。</p>
        <p>仅在确认定位后，将单次坐标交给高德转换。若已开启底图，首页地图会移到转换后的起点并标记。高德地图 JS API 会处理地图范围、网络地址及必要的设备和浏览器信息，用于加载、展示地图与保障服务安全。行程结束后本站释放临时路线，不提供持续跟踪。</p>
        <p>只有勾选本轮智能整理时，才会向 DeepSeek 发送本轮文字、轮次和活动编号。也可直接填写。本站保留不含原始路线和输入文本的用量与故障记录。删除后，副本可能仍留在受限的故障恢复备份中。日备份保留七天，发布快照由管理员单独清理。</p>
        <p><a href="https://lbs.amap.com/pages/privacy/" rel="noopener noreferrer" target="_blank">高德地图开放平台隐私权政策</a></p>
      </details>
    </div>
    <div class="cw-decide"><button type="button">不同意</button><button type="button">同意并继续</button></div>`
  document.body.append(dialog)
  const [decline,accept]=dialog.querySelectorAll('button')
  const close=()=>{dialog.close();dialog.remove()}
  dialog.oncancel=e=>{if(review)close();else e.preventDefault()}
  if(review){
    dialog.querySelector('details').open=true
    decline.remove()
    accept.textContent='返回设置'
    accept.onclick=close
  }else{
    const openMap=entry==='/r1/main.mjs'
    if(openMap){
      accept.dataset.testid='entry-map'
      accept.textContent='同意并打开高德底图'
    }
    decline.onclick=()=>{
      dialog.querySelector('.cw-copy').innerHTML='<h2 id="cw-notice-title">已暂停进入</h2><p>不会启动规划服务。可关闭此页，或返回阅读协议。</p>'
      decline.remove()
      delete accept.dataset.testid
      accept.textContent='返回阅读'
      accept.onclick=()=>{close();show()}
    }
    accept.onclick=e=>{
      if(!e.isTrusted||!dialog.open||document.hidden)return
      try{sessionStorage.setItem(key,'yes')}catch{}
      close()
      void launch(openMap?e:null)
    }
  }
  dialog.showModal()
}
document.addEventListener('cw-privacy',()=>show(true))
if(accepted)void launch()
else show()
