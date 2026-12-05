// 发布前守一道：package.json / dsh.plugin.json / host/mcp-client.js 的版本必须三处一致。
//
//   node scripts/check-version.mjs          # 校验，不一致退出 1
//   node scripts/check-version.mjs --fix    # 把 dsh.plugin.json 的 version 同步成 package.json 的
//
// 为什么要这么做：version 是发布身份。package.json 是 npm 装的东西，dsh.plugin.json 是插件清单，
// CLIENT_INFO 是握手时上报给 server 的 clientInfo。三者不一致时，"你跑的哪一版"无法回答，
// 用户报的版本号就不可信。单一真源 = package.json；这个脚本只把它对齐到另外两处。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fix = process.argv.includes('--fix')

const read = (file) => JSON.parse(fs.readFileSync(path.join(PKG, file), 'utf8'))
const pkg = read('package.json')
const plugin = read('dsh.plugin.json')

// mcp-client 的版本是运行时读 package.json 的，这里只静态确认它没有又写死一个字符串。
const clientSrc = fs.readFileSync(path.join(PKG, 'host', 'mcp-client.js'), 'utf8')
const hardcoded = /CLIENT_INFO\s*=\s*\{\s*name:\s*'dsh-m3e-mcp',\s*version:\s*'([^']+)'/.exec(clientSrc)

const problems = []
if (plugin.version !== pkg.version) problems.push(`dsh.plugin.json version "${plugin.version}" != package.json "${pkg.version}"`)
if (hardcoded) problems.push(`host/mcp-client.js hard-codes CLIENT_INFO version "${hardcoded[1]}" instead of reading package.json`)

if (problems.length === 0) {
  console.log(`version ok: ${pkg.version} (package.json = dsh.plugin.json = CLIENT_INFO)`)
  process.exit(0)
}

if (fix) {
  const next = { ...plugin, version: pkg.version }
  fs.writeFileSync(path.join(PKG, 'dsh.plugin.json'), `${JSON.stringify(next, null, 2)}\n`)
  console.log(`synced dsh.plugin.json -> ${pkg.version}`)
  process.exit(0)
}

for (const p of problems) console.error('version drift: ' + p)
console.error('run: node scripts/check-version.mjs --fix')
process.exit(1)
