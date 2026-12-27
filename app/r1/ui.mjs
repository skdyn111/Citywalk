import {travelChoices,rideReserveDefault} from '../experience/navigation.mjs'
// Citywalk R1 vector icons
const symbols={
 back:'M14 5L7 12l7 7',chev:'M9 5l7 7-7 7',down:'M5 9l7 7 7-7',arrow:'M4 12h16m-7-7 7 7-7 7',
 check:'M4 13l5 5L20 6',close:'M5 5l14 14M5 19 19 5',plus:'M12 5v14M5 12h14',minus:'M5 12h14',
 pin:'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
 clock:'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 6v6l4 2',
 history:'M3 4v6h6M3 10A9 9 0 1 1 4 17M12 7v5l4 2',
 sliders:'M3 7h4m5 0h9M3 17h9m5 0h4M12 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM17 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
 temple:'M3 10c4-1 7-4 9-6 2 2 5 5 9 6H3Zm3 3v5m4-5v5m4-5v5m4-5v5M3 20h18M12 2v2',
 wave:'M2 10q2-3 5 0t5 0 5 0 5 0M2 15q2-3 5 0t5 0 5 0 5 0M2 20q2-3 5 0t5 0 5 0 5 0M7 6a5 5 0 0 1 10 0',
 leaf:'M5 18C0 6 13 6 20 3c0 9-3 19-15 15ZM3 22l12-12m-6 6v-5',
 market:'M4 11v10h16V11M3 9l2-6h14l2 6M3 9q2 5 5 0 4 5 8 0 3 5 5 0M9 21v-6h6v6M10 4 8 9m6-5 2 5',
 craft:'M4 18c0-2 3-5 6-2 2 3-1 5-6 5H2q2-1 2-3ZM8 14l10-11q3-2 3 1l-9 13M14 8l3 3',
 walk:'M16 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM5 12l3-4 5-1 3 5 4 1m-7-6-3 7 5 3 1 5M10 14l-2 4-4 3',
 edit:'M4 16 17 3l4 4-13 13-5 1 1-5ZM14 6l4 4M14 21h7',
 magic:'M11 2l2.5 7.5L21 12l-7.5 2.5L11 22l-2.5-7.5L1 12l7.5-2.5ZM19 2v5m-2.5-2.5h5',
 map:'M3 5l6-2 6 3 6-2v15l-6 2-6-3-6 2ZM9 3v15m6-12v15',
 list:'M8 6h13M8 12h13M8 18h13M3 6h.5M3 12h.5M3 18h.5',
 shield:'M12 2l9 4v5q0 8-9 11-9-3-9-11V6ZM8 12l3 3 5-6',
 route:'M8 17h9a3 3 0 0 0 0-6H7a3 3 0 0 1 0-6h9M8 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM16 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z',
 locate:'M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0ZM12 1v5m0 12v5M1 12h5m12 0h5M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z',
 info:'M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0ZM12 11v6M12 7h.01',
 share:'M12 15V2m-5 5 5-5 5 5M4 10v10h16V10',repeat:'M4 10q0-5 5-5h10l-3-3m3 3-3 3M20 14q0 5-5 5H5l3 3m-3-3 3-3',
 star:'M12 2l3 6.4 7 1-5 5 1 7-6-3.3L6 21.4l1-7-5-5 7-1Z',
 expand:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
 phone:'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM10 18h4'
}
export const $=id=>document.getElementById(id)
export function el(parent,tag,cls='',text=''){
 const node=document.createElement(tag)
 if(cls)node.className=cls
 if(text!==''&&text!=null)node.textContent=text
 if(parent)parent.append(node)
 return node
}
export function icon(name,size=19){
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg')
 for(const [a,v] of Object.entries({viewBox:'0 0 24 24',width:size,height:size,fill:'none',stroke:'currentColor','stroke-linecap':'round','stroke-linejoin':'round','stroke-width':1.8,'aria-hidden':true}))svg.setAttribute(a,v)
 const path=document.createElementNS(ns,'path')
 path.setAttribute('d',symbols[name]||symbols.info)
 svg.append(path);return svg
}
export function button(parent,label,id,fn,cls='sub'){
 const b=el(parent,'button',cls,label)
 b.type='button';b.dataset.testid=id
 b.onclick=fn
 return b
}
export function glyph(parent,name,label,id,fn){
 const b=button(parent,'',id,fn,'round')
 b.setAttribute('aria-label',label);b.title=label;b.append(icon(name,21));return b
}
export function row(parent,title,sub,id,fn,mark='pin',checked=null){
 const b=button(parent,'',id,fn,'row'+(checked?' selected':''))
 if(mark)el(b,'span','ico').append(icon(mark))
 const t=el(b,'span','grow');el(t,'strong','',title)
 if(sub)el(t,'small','',sub)
 if(checked!=null)b.setAttribute('aria-pressed',!!checked)
 b.append(icon(checked?'check':'chev',18));return b
}
export function field(parent,title,id,value,type='text'){
 const wrap=el(parent,'label','field',title),inp=el(wrap,'input')
 inp.type=type;inp.value=value??'';inp.autocomplete='off';inp.dataset.testid=id
 return inp
}
export function picks(parent,options,value,id,apply,cls='picks'){
 const box=el(parent,'div',cls)
 Object.entries(options).forEach(([k,label])=>{
  const b=button(box,label,id+'-'+k,()=>{
   for(const x of box.children){
    x.classList.toggle('on',x===b)
    x.setAttribute('aria-pressed',x===b)
   }
   apply(k)
  },'pick'+(String(value)===k?' on':''))
  b.setAttribute('aria-pressed',String(value)===k)
 })
 return box
}
export function note(parent,text,warn=false){
 const n=el(parent,'div','tip'+(warn?' warm':''))
 n.append(icon('info',16));el(n,'div','',text)
 if(warn)n.setAttribute('role','alert')
 return n
}
export function travelPicker(parent,draft,choose){
 const group=el(parent,'div','travel-picker')
 group.setAttribute('role','group');group.setAttribute('aria-label','出行方式')
 const list=el(group,'div','travel-modes')
 for(const [key,title,on] of travelChoices(draft)){
  const item=button(list,title,'mode-'+key,()=>{if(!on)choose(key)},on?'on':'')
  item.setAttribute('aria-pressed',on)
  if(on)item.prepend(icon('check',15))
 }
 if(draft.transport==='walk')return
 if(draft.transport==='transit'){
  el(group,'small','','至少一段搭乘公交或地铁，其余可全段步行。预计用时含候车。可在自定义时长中设置步行上限，不支持票价上限或免费要求。')
  return
 }
}
export function rideReserveField(parent,draft){
 const input=field(parent,'取还车与停车预留（分钟）','reserve-minutes',draft.reserveMinutes??rideReserveDefault,'number')
 Object.assign(input,{min:'0',max:'60',step:'1',inputMode:'numeric',placeholder:'默认 '+rideReserveDefault})
 input.setAttribute('aria-describedby','reserve-hint')
 el(parent,'small','compact','全程默认预留 '+rideReserveDefault+' 分钟，已计入总时长。无需预留可填 0。').id='reserve-hint'
 return input
}
export function departureDialog({fixed=false,initial,message='',onApply}){
 modal('什么时候出发？',(p,end)=>{
  if(message)note(p,message,true)
  let later=fixed
  picks(p,{now:'现在出发',later:'另选时间'},later?'later':'now','depart-mode',value=>{
   later=value==='later';update()
  })
  const tip=el(p,'p','compact','可以先比较路线。最后确认行程时才开始计算出发时间。')
  const section=el(p,'div','depart-later')
  const cols=el(section,'div','fields')
  const date=field(cols,'北京日期','date',initial.date,'date')
  const time=field(cols,'出发时间','depart',initial.depart,'time')
  const error=el(section,'small','travel-error')
  error.setAttribute('role','alert')
  function update(){
   tip.hidden=later;section.hidden=!later
   error.textContent=''
   for(const field of [date,time])field.removeAttribute('aria-invalid')
  }
  update()
  const bar=el(p,'div','sheetbar')
  button(bar,'确定','departure-confirm',()=>{
   if(later&&!(Date.parse(date.value+'T'+time.value+':00+08:00')>Date.now())){
    error.textContent='请选择未来的北京时间，或改为现在出发。'
    const target=!date.value?date:time
    target.setAttribute('aria-invalid','true');target.focus()
    return
   }
   end()
   onApply(later?{now:false,date:date.value,depart:time.value}:{now:true})
  },'primary')
 })
}
export function section(root,title,action,id,fn){
 const bar=el(root,'div','bt')
 el(bar,'h3','',title)
 if(action)button(bar,action,id,fn,'link')
 return bar
}
let toastTimer
export function notice(t){
 clearTimeout(toastTimer);$('toast').textContent=t;$('toast').hidden=!t
 if(t)toastTimer=setTimeout(()=>{$('toast').hidden=true},3750)
}
let opener=null
export function close(){
 const layer=$('layer')
 if(layer.hidden)return
 layer.hidden=true;layer.replaceChildren()
 for(const id of ['top','map','sheet'])$(id).inert=false
 if(opener?.isConnected)opener.focus({preventScroll:true})
 opener=null
}
export function modal(title,render){
 const layer=$('layer')
 if(layer.hidden)opener=document.activeElement
 layer.replaceChildren();layer.hidden=false
 for(const id of ['top','map','sheet'])$(id).inert=true
 el(layer,'div','shade').onclick=close
 const box=el(layer,'div','popup')
 box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label',title)
 el(box,'div','grip')
 const cap=el(box,'div','caption');el(cap,'h2','',title)
 const x=glyph(cap,'close','关闭','close',close)
 const body=el(box,'div','scrollbox')
 x.focus({preventScroll:true});render(body,close)
}
document.addEventListener('keydown',e=>{
 if(!$('layer')||$('layer').hidden||$('app').inert)return
 if(e.key==='Escape')close()
 if(e.key!=='Tab')return
 const list=[...$('layer').querySelectorAll('button:not([disabled]),input,textarea,select,summary')].filter(e=>e.offsetWidth)
 const a=list.at(0),z=list.at(-1)
 if(document.activeElement===(e.shiftKey?a:z)){e.preventDefault();(e.shiftKey?z:a)?.focus()}
})
