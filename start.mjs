import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {scenario} from './demo/scenario.mjs'

// A fixed, read-only list of resources. No file browser, credential loader or live connection.
export async function serveDemo(port = 4622) {
  const host = '127.0.0.1'
  const assets = new Map()
  for (const [file, mime] of [['index.html','text/html'], ['demo.css','text/css'], ['ui.mjs','text/javascript']]) {
    const bytes = readFileSync(new URL('./demo/' + file, import.meta.url))
    assets.set(file === 'index.html' ? '/' : '/' + file, [mime, bytes])
  }
  assets.set('/result.json', ['application/json', JSON.stringify(await scenario())])
  const app = createServer((req,res) => {
    const allowed = req.socket.remoteAddress === host && req.headers.host === host + ':' + req.socket.localPort
    const found = allowed && req.method === 'GET' && assets.get(req.url)
    if (!found) { res.writeHead(404).end(); return }
    const [mime, data] = found
    res.writeHead(200, {
      'Content-Type': mime + '; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff',
      'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
    })
    res.end(data)
  })
  await new Promise((ok,fail) => { app.once('error',fail); app.listen(port,host,ok) })
  return app
}

if (import.meta.main) {
  try {
    const app = await serveDemo()
    console.log('Citywalk · 本地推荐演示  http://127.0.0.1:' + app.address().port + '/')
    console.log('浏览器打开上方地址。按 Ctrl+C 停止服务。')
  } catch (e) {
    console.error(e.code === 'EADDRINUSE' ? '本机 4622 端口已被占用，请先关闭旧演示再试。' : e)
    process.exitCode = 1
  }
}
