// Recovery cookies stay outside application JSON, planner inputs, provider code and logs.
export function readCookie(req,name){
  const parts=(req.headers.cookie||'').split(/;\s*/).filter(x=>x.startsWith(name+'='))
  if(parts.length>1)throw Object.assign(Error('存在重复的设备凭据，请核对浏览器设置。'),{code:'COOKIE',status:400})
  return parts[0]?.slice(name.length+1)
}

export function rememberCookie(res,name,attrs,secret,until,now,persist){
  const age=secret?Math.max(1,Math.ceil((until-now)/1000)):0
  res.appendHeader('Set-Cookie',name+'_remember='+(secret||'')+attrs+'; Max-Age='+age)
  // A trusted local launcher can persist just this cookie in the OS user vault.
  // A failed vault write cannot undo a committed rotation or make a revoked token valid again.
  if(persist){
    try{return persist(secret,secret?until:0)!==false}catch{return false}
  }
  return true
}
