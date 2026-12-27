import {themes} from '../planning/client.mjs'
import {transit,cycling,travelMode} from './navigation.mjs'

// Only these public fields reach the artwork. Receipt titles may include
// addresses or IDs, and the default theme on an itinerary isn't a selection.
export function publicRecap(trip,demo){
  if(!trip || !['FINISHED','ENDED_EARLY'].includes(trip.state))return null
  const {mode,startedAt,arrivedCount,stopCount}=trip
  if(!['quick','itinerary'].includes(mode) || !Number.isSafeInteger(startedAt) || startedAt<=0 ||
    !Number.isInteger(stopCount) || stopCount<1 || stopCount>9 ||
    !Number.isInteger(arrivedCount) || arrivedCount<0 || arrivedCount>stopCount)return null
  const date=new Date(startedAt+8*3600_000)
  if(!Number.isFinite(date.getTime()))return null
  const key=trip.theme??trip.draft?.theme
  const theme=key==='quiet'?'安静':typeof key==='string'&&Object.hasOwn(themes,key)?themes[key]:''
  return {
    mode:mode==='quick'?(transit(trip)?'公交出行':cycling(trip)?travelMode(trip)+'骑行':'城市探索'):'智能行程',theme:mode==='quick'?theme:'',
    month:date.getUTCFullYear()+'年'+(date.getUTCMonth()+1)+'月',
    status:trip.state==='FINISHED'?'已完成':'提前结束',arrived:arrivedCount,demo:demo!==false,
  }
}

function element(parent,tag,text='',key='',cls=''){
  const el=document.createElement(tag)
  if(key)el.dataset.testid='recap-'+key
  if(tag==='button')el.type='button'
  el.className=cls
  el.textContent=text
  parent.append(el)
  return el
}

const manual='可右键复制图片，或截取票面。'
function ready(dialog,blob,status,desktop,demo){
  const actions=element(dialog,'div','','','recap-actions')
  const name=demo?'Citywalk-demo.png':'Citywalk.png'
  if(!desktop){
    const save=element(actions,'button','保存图片','save','secondary')
    save.onclick=()=>{
      const link=document.createElement('a')
      try{
        link.href=URL.createObjectURL(blob)
        link.download=name
        dialog.append(link)
        link.click()
        status.textContent='已请求下载 PNG。若未弹出下载，可截取票面。'
      }catch{
        status.textContent='此处无法下载。'+manual
      }finally{
        link.remove()
        if(link.href)setTimeout(()=>URL.revokeObjectURL(link.href),30000)
      }
    }
  }else if(navigator.clipboard?.write && typeof ClipboardItem==='function'){
    const copy=element(actions,'button','复制图片','copy','secondary')
    copy.onclick=async()=>{
      try{
        await navigator.clipboard.write([new ClipboardItem({'image/png':blob})])
        status.textContent='图片已复制，可粘贴到社交应用。'
      }catch{status.textContent='无法使用剪贴板。'+manual}
    }
  }

  // Encode at preview time so the second click can call share synchronously.
  let payload
  try{
    const files=[new File([blob],name,{type:'image/png',lastModified:0})]
    if(navigator.share && navigator.canShare?.({files}))payload={files}
  }catch{/* File sharing is optional. */}
  const fallback=desktop?manual:'可先保存图片，再到社交应用发布。'
  status.textContent=payload?(desktop?manual:'选择系统分享后，由你选择应用和收件人。'):fallback
  if(!payload)return
  const share=element(actions,'button','系统分享','share','primary')
  share.onclick=async()=>{
    share.disabled=true
    try{
      await navigator.share(payload)
      status.textContent='已交给系统分享。'
    }catch(error){
      status.textContent=error?.name==='AbortError'?'已取消分享。':'无法分享。'+fallback
    }finally{share.disabled=false}
  }
}

function preview(root,record,desktop){
  const dialog=element(root,'dialog','','dialog','recap-dialog')
  dialog.setAttribute('aria-label','分享卡预览')
  const top=element(dialog,'div','','','line')
  element(top,'h2','分享卡预览')
  const close=element(top,'button','关闭','close','text')
  close.onclick=()=>dialog.close()
  dialog.onclose=()=>dialog.remove()
  const canvas=element(dialog,'canvas','','card')
  canvas.width=1080
  canvas.height=1440
  canvas.setAttribute('role','img')
  const {mode,theme,month,arrived,status,demo}=record
  canvas.setAttribute('aria-label',[demo&&'模拟行程','北京散步纪念票',month,mode,theme,status,
    '手动确认到达 '+arrived+' 站'].filter(Boolean).join('，'))
  element(dialog,'small','仅在本机生成，不含具体地点、路线、时刻和编号。')
  const message=element(dialog,'small','正在生成图片…','status')
  message.setAttribute('role','status')
  dialog.showModal()
  try{
    paint(canvas.getContext('2d'),record)
    canvas.toBlob(blob=>{
      if(!dialog.isConnected || !dialog.open)return
      if(!blob){message.textContent='图片导出失败，可截取票面。';return}
      ready(dialog,blob,message,desktop,demo)
    },'image/png')
  }catch{
    canvas.hidden=true
    message.textContent='暂时无法生成图片，请关闭后重试。'
  }
}

export function mountShare({root,trip,demo,desktop=false}){
  const record=publicRecap(trip,demo)
  if(!record)return
  const launch=element(root,'button','预览分享卡','preview','recap-preview wide')
  launch.setAttribute('aria-haspopup','dialog')
  launch.onclick=()=>preview(root,record,desktop)
}

// Draw directly into the exported bitmap. No page capture, external assets or
// location data. All geometry uses a 540 × 720 design grid at 2x resolution.
function paint(c,{theme,mode,month,arrived,status,demo}){
  const ink='#103e36',paper='#fff6dc',orange='#ff8139',red='#bd4324',gold='#ffc353'
  c.scale(2,2)
  c.lineJoin=c.lineCap='round'
  const fill=(color,d)=>{c.fillStyle=color;c.fill(new Path2D(d))}
  const line=(color,width,d)=>{c.strokeStyle=color;c.lineWidth=width;c.stroke(new Path2D(d))}
  const dot=(color,x,y,r)=>{
    c.fillStyle=color
    c.beginPath()
    c.arc(x,y,r,0,2*Math.PI)
    c.fill()
  }
  const box=(color,x,y,w,h,r=0)=>{
    c.fillStyle=color
    c.beginPath()
    c.roundRect(x,y,w,h,r)
    c.fill()
  }
  const text=(s,x,y,size,color=ink,align='left',weight=700)=>{
    c.font=weight+' '+size+'px "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif'
    c.textAlign=align
    c.textBaseline='middle'
    c.fillStyle=color
    c.fillText(s,x,y)
  }
  box(ink,0,0,540,720)
  box(paper,15,15,510,690,17)
  dot(orange,55,46,11)
  line(ink,3,'M36 54Q44 48 54 54T73 54 M39 60Q45 56 54 60T70 60')
  text('Citywalk',83,49,22)
  text('散 步 纪 念 票',192,50,15)
  if(demo){
    box(red,391,32,109,34,8)
    text('模拟行程',445,49,18,paper,'center')
  }else text('B E I J I N G',498,50,15,ink,'right')
  line(ink,1.5,'M40 80H500')
  text('北京慢游记',37,131,60)
  text('把路过的风，夹进书页里。',42,193,20,ink,'left',500)

  c.save()
  c.translate(435,160)
  c.rotate(-.16)
  dot(red,0,0,62)
  dot(paper,0,0,59)
  c.setLineDash([3,5])
  line(red,1.5,'M54 0A54 54 0 1 1-54 0A54 54 0 1 1 54 0')
  c.setLineDash([])
  const [year,m]=month.split('年')
  text(year+' 年',0,-19,16,red,'center')
  line(red,1.5,'M-37 -4H37')
  text(m,0,16,27,red,'center')
  c.restore()

  c.save()
  c.beginPath()
  c.rect(15,207,510,310)
  c.clip()
  // Courtyard at sundown, swifts above the tiled roof.
  dot(orange,312,317,91)
  fill('#ffd98a','M15 302Q43 285 72 294Q98 260 148 294Q179 287 232 310H15 M330 281H475Q422 258 391 270Q374 255 330 281')
  fill('#bbd4ad','M15 366Q90 300 202 365Q262 295 304 336Q365 290 389 325Q449 290 525 330V500H15')
  fill('#79ad89','M15 377Q80 344 160 367T286 365Q350 329 386 353Q428 305 525 366V520H15')
  for(const [x,y,s] of [[174,232,1],[137,252,.7],[216,260,.6]]){
    c.save()
    c.translate(x,y)
    c.scale(s,s)
    fill(ink,'M-24 -3Q-10 -5 0 2Q6 -11 26 -13Q10 -6 5 9L-2 7Q-13 0 -24 -3')
    c.restore()
  }
  fill('#e9b760','M15 383H525V517H15Z')
  line(ink,11,'M15 368H525')
  line('#4c7762',5,'M15 361H525')
  line('#cf773c',2,'M15 408H525M15 431H525M15 454H525M15 477H525M15 500H525')
  // Vermilion gate and lattice doors.
  box('#9c3825',54,358,230,150)
  box(ink,82,366,173,140)
  box(red,89,386,159,114)
  for(const x of [65,265])box('#f66b36',x,365,10,132)
  for(const x of [95,175]){
    box('#df542b',x,389,67,108)
    for(let i=0;i<4;i++)box('#99341e',x+9+i*15,397,5,34)
  }
  for(const x of [146,191]){
    dot(ink,x,451,9)
    dot(gold,x,451,6)
    dot(red,x,451,3)
  }
  fill(ink,'M9 321Q71 344 96 300H242Q275 345 329 321L294 369H42Z')
  fill('#27725b','M21 329Q77 351 99 306H239Q258 349 317 329L289 354H48Z')
  for(let i=-6;i<=6;i++)line(ink,3,'M'+(169+i*11)+' 311L'+(169+i*17)+' 352')
  line(gold,3,'M16 333Q59 359 169 355Q282 359 321 333M93 299H245')
  box(ink,35,358,268,14,4)
  box('#efab48',136,356,66,25,3)
  box(ink,139,359,60,19,2)
  dot(gold,169,368,5)
  line(ink,9,'M69 500H268M53 512H283')
  // Lanterns and a ginkgo branch.
  for(const x of [52,286]){
    c.save()
    c.translate(x,389)
    line(ink,3,'M0 -20V-10M0 17V30')
    box(red,-18,-13,36,32,14)
    box(orange,-10,-13,20,32,10)
    line(gold,3,'M0 -9V15M-6 -13H6M-6 19H6')
    c.restore()
  }
  fill(ink,'M525 229Q475 267 463 320Q470 292 525 276ZM525 242Q486 276 425 284Q456 286 525 266Z')
  for(const [x,y,turn,color] of [[492,266,-1.5,gold],[509,257,-.48,orange],[450,282,-1.2,'#e99c27'],
    [448,282,-2.3,gold],[474,302,-1.8,gold],[501,264,2,'#779444'],[525,309,3,ink]]){
    c.save()
    c.translate(x,y)
    c.rotate(turn)
    fill(color,'M0 0Q-5 -27 -27 -36Q-18 -49 -5 -48L0 -37L4 -48Q16 -50 28 -36Q8 -23 0 0')
    c.restore()
  }
  // The gatekeeper, paws resting on the wall.
  fill(ink,'M349 509Q346 454 375 419Q340 404 356 363L354 319Q373 320 394 343Q412 339 431 343Q452 315 473 316L468 365Q483 401 452 419Q476 450 473 509Z')
  fill(orange,'M362 331L366 358L383 347ZM464 329L442 347L461 355Z')
  fill(paper,'M376 431Q408 447 438 431L434 465L449 505H370L381 465Z')
  for(const x of [385,439]){
    dot(gold,x,379,11)
    dot(ink,x-3,379,7)
    dot(paper,x,375,2.5)
  }
  fill('#ff9166','M405 392H419L412 399Z')
  line(paper,2,'M412 400Q403 413 396 402M412 400Q421 413 428 402')
  line(ink,2.5,'M361 387L328 378M364 395L322 396M461 387L494 376M460 396L503 398')
  line(red,11,'M381 425Q407 436 444 425')
  dot(gold,412,437,11)
  dot(ink,412,440,3)
  box('#38795f',310,484,220,36)
  box(ink,301,478,231,12,4)
  for(const x of [365,435]){
    box(paper,x,466,34,23,11)
    for(const j of [10,22])box('#d2af67',x+j,481,2,8,1)
  }
  c.restore()
  line(ink,2,'M16 517H524')
  c.setLineDash([5,7])
  line('#678674',1.5,'M37 541H503')
  c.setLineDash([])
  for(const x of [15,525])dot(ink,x,541,14)
  text(theme?mode+' · '+theme:mode,46,590,21)
  text(status,45,644,38)
  line('#8ba08a',1.5,'M279 577V671')
  text('手动确认到达',399,590,20,ink,'center',500)
  text(String(arrived),388,642,60,red,'right')
  text('站',400,651,29)
}
