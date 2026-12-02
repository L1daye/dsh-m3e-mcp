// 打包版 Studio 的静态服务器：只读，不写盘。
//
// 和 m3e-studio 的 dev/serve.mjs 是同一个 argv 约定（root, port），宿主那边一行 spawn 代码
// 就能切过去。区别只有一个：**没有 POST /bake**。
//
// 为什么不带：包目录可能只读（全局安装、asar），更要命的是"用户本地那份 shapes.json
// 会在下次升级后静默盖掉随包发的那份"。重新固化剪影是开发态的事——那时候你刚升完
// @m3e/web，本来就要重新提交产物。
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] ?? '.')
const port = Number(process.argv[3] ?? 4317)
const host = process.env.HOST || '127.0.0.1'

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}

createServer(async (request, response) => {
  try {
    // /bake 在这条路上不存在。给个明确的话，别让它掉进通用的 404 里看起来像文件没了。
    const pathname0 = new URL(request.url, 'http://localhost').pathname
    if (pathname0 === '/bake') {
      response.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' })
        .end('baked shapes are shipped with the plugin; re-baking happens in the studio checkout')
      return
    }
    let pathname = decodeURIComponent(pathname0)
    if (pathname.endsWith('/')) pathname += 'index.html'
    const file = resolve(root, `.${pathname}`)
    if (file !== root && !file.startsWith(root + sep)) {
      response.writeHead(403).end('forbidden')
      return
    }
    const data = await readFile(file)
    response.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    })
    response.end(data)
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
  }
}).listen(port, host, () => console.log(`m3e-studio (packaged) on http://127.0.0.1:${port}/`))
