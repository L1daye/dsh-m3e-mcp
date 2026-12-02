// tests/fixtures/studio/dev/serve.mjs — 探针用的假 Studio。
//
// 它只为验证两件事：插件加载时会不会把这个目录里的 dev/serve.mjs 拉起来，
// 以及插件卸载时会不会把那个进程收掉。真实 Studio 在 E:\test\m3e-studio，
// 这里不复制它的任何渲染逻辑，就一个 200。
//
//   node dev/serve.mjs <root> <port>
import { createServer } from 'node:http'

const port = Number(process.argv[3] ?? 4317)
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end('<!doctype html><title>fake studio</title><p>ok</p>')
})
server.listen(port, '127.0.0.1', () => {
  // 宿主用 stdio: 'ignore' 起它，这行只是给人手动跑时看的
  console.log(`fake studio on http://127.0.0.1:${port}/`)
})
const bye = () => server.close(() => process.exit(0))
process.on('SIGTERM', bye)
process.on('SIGINT', bye)
