// Normal local launch has no credentials or real transport. Live bindings are server-injected only.
export const config=Object.freeze({
  host:'127.0.0.1',port:4622,
  db:new URL('./var/v103-test.sqlite',import.meta.url),
  sessionMs:7200000,planMs:600000,locationMs:120000,walkMs:7200000,
  engine:'synthetic',live:false,
  faults:Object.freeze(['','text:2','walk:2','offset:2','llm:1','invalid:1','around:1','convert:1'])
})
export function assertOffline(){
  if(config.live||config.engine!=='synthetic'||config.host!=='127.0.0.1')throw Error('默认入口仅支持回环离线模式。')
}
