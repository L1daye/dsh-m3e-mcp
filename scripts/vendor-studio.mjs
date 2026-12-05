// 把 m3e-studio 拷成一份能直接上线的静态站，落到本包的 studio/。
//
// 清单只有一个来源：studio 自己 index.html 里的 import map。少一条就是整个模块图解析失败、
// 整页白屏，所以这里不维护第二份文件清单——加一个 demo、加一条映射，重跑这个脚本就同步了。
//
// 目录前缀（"@m3e/web/": "./node_modules/@m3e/web/dist/"）只拷 .js：
// 那个 dist 整个 37.8 MB，其中只有 9.9 MB 是 .js，剩下是 sourcemap 和 .d.ts。
//
// 用法：
//   node scripts/vendor-studio.mjs                # 默认找隔壁的 ../m3e-studio
//   node scripts/vendor-studio.mjs <studio 目录>
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PKG = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SRC = resolve(process.argv[2] ?? join(PKG, '..', 'm3e-studio'))
const OUT = join(PKG, 'studio')
const VENDOR = join(OUT, 'vendor')

// Studio 自己的文件。三个 json 是构建产物，随包发，不在用户机器上重生成。
// package.json / package-lock.json 也一起拷：页面启动时会读它们，把「这份 brief 是哪一版
// @m3e/web 算出来的」写进 generatedBy。不拷的话打包版只能写 unknown，而打包版正是
// 绝大多数用户拿到的那一份 —— 那等于这条修复只在开发态生效。
const STUDIO_FILES = [
  'index.html', 'app.js', 'demos.js', 'styles.css',
  'manifest.json', 'shapes.json', 'tokens.json',
  'package.json', 'package-lock.json',
]
// app.js 自己的模块（纯函数层）。它不是 import map 的目标，所以上面那张表必须显式带上，
// 否则打包版 app.js 去 import './lib/pure.js' 会 404 —— 整页停在 booting，看起来像白屏。
const STUDIO_DIRS = ['lib']


const IMPORT_MAP = /<script type="importmap">([\s\S]*?)<\/script>/

// 前缀目录超过这个体积就不整份搬，只靠 import map 的显式条目（见下面的注释）。
const PREFIX_BULK_LIMIT = 2 * 1024 * 1024

const kb = (n) => `${(n / 1024).toFixed(0)} KB`

async function walkFiles(dir, pick, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) await walkFiles(full, pick, out)
    else if (pick(entry.name)) out.push(full)
  }
  return out
}

async function main() {
  const html = await readFile(join(SRC, 'index.html'), 'utf8')
  const found = IMPORT_MAP.exec(html)
  if (!found) throw new Error(`${SRC}/index.html 里没有 import map`)
  const imports = JSON.parse(found[1]).imports ?? {}

  await rm(OUT, { recursive: true, force: true })
  await mkdir(VENDOR, { recursive: true })

  let bytes = 0
  let files = 0
  const copied = []

  for (const name of STUDIO_FILES) {
    const from = join(SRC, name)
    await copyFile(from, join(OUT, name))
    const size = (await readFile(from)).length
    bytes += size; files += 1
    copied.push([name, size])
  }

  // 显式带走 app.js 自己的模块目录（当前只有 lib/）。用 walkFiles 保证子目录也带上。
  for (const dir of STUDIO_DIRS) {
    const from = join(SRC, dir)
    const leaves = await walkFiles(from, () => true)
    for (const file of leaves) {
      const rel = relative(from, file)
      const to = join(OUT, dir, rel)
      await mkdir(dirname(to), { recursive: true })
      await copyFile(file, to)
      const size = (await readFile(to)).length
      bytes += size; files += 1
      copied.push([dir + '/' + rel.replace(/\\/g, '/'), size])
    }
  }

  let dirEntries = 0
  const skipped = []
  // import map 里 `lit` 和 `lit/`、`lit-html` 和 `lit-html/` 这种成对写法会让同一个文件既走显式
  // 条目又走前缀目录。按目标路径去重，否则打印出来的文件数和体积会比磁盘上的多（实测多算 9 个 / 0.09 MB）。
  const written = new Set()
  for (const [spec, target] of Object.entries(imports)) {
    if (!target.startsWith('./node_modules/')) continue
    const relativePath = target.slice('./node_modules/'.length)
    const from = join(SRC, 'node_modules', ...relativePath.split('/').filter(Boolean))
    const isPrefix = target.endsWith('/')

    if (isPrefix) {
      // 前缀条目给的是目录。要不要整份搬，看它有多大：
      //   lit / lit-html / lit-element / @lit/* —— 小，而且内部真的用 `lit-html/directive.js`
      //   这种子路径裸导入，必须整份拷；
      //   @m3e/web/dist —— 9.9 MB / 150 个模块，但页面只 import 其中 85 个，整份搬等于
      //   往包里塞 65 个用不到的组件。它的子路径（core / option / core-a11y…）都是显式列出来的，
      //   所以只靠显式条目就够；前缀留着指向残缺目录也没关系，反正不会有人走它。
      const dirJs = await walkFiles(from, (file) => extname(file) === '.js')
      let dirBytes = 0
      for (const file of dirJs) dirBytes += (await readFile(file)).length
      if (dirBytes > PREFIX_BULK_LIMIT) {
        skipped.push([spec, dirJs.length, dirBytes])
        continue
      }
      for (const file of dirJs) {
        const rel = relative(from, file)
        const to = join(VENDOR, ...relativePath.split('/').filter(Boolean), rel)
        if (written.has(to)) continue
        written.add(to)
        await mkdir(dirname(to), { recursive: true })
        await copyFile(file, to)
        const size = (await readFile(to)).length
        bytes += size; files += 1
      }
      dirEntries += 1
      continue
    }

    const to = join(VENDOR, ...relativePath.split('/').filter(Boolean))
    try {
      if (written.has(to)) { written.add(to); continue }
      written.add(to)
      await mkdir(dirname(to), { recursive: true })
      await copyFile(from, to)
      const size = (await readFile(to)).length
      bytes += size; files += 1
    } catch (error) {
      throw new Error(`import map 里的 ${spec} 指向的文件不存在：${from}`)
    }
  }

  // 页面里的 ./node_modules/ 全部改指 ./vendor/，并打上打包标记：
  // app.js 看到它就不摆「固化剪影」按钮——那个按钮要写盘，而包目录可能只读。
  const rewritten = html
    .replaceAll('./node_modules/', './vendor/')
    .replace('<body class="booting">', '<body class="booting">\n  <script>window.__M3E_PACKAGED = true</script>')
  if (!rewritten.includes('__M3E_PACKAGED')) throw new Error('index.html 里没找到 <body class="booting">，打包标记打不上去')
  await writeFile(join(OUT, 'index.html'), rewritten, 'utf8')

  // 拷完之后再查一遍：只要还有一条指向 node_modules，就说明改写漏了。
  const leftover = [...rewritten.matchAll(/\.\/node_modules\//g)].length
  if (leftover > 0) throw new Error(`改写后仍有 ${leftover} 处 ./node_modules/ 引用`)

  const missing = Object.values(imports)
    .filter((t) => t.startsWith('./node_modules/'))
    .filter((t) => !t.endsWith('/'))
    .map((t) => resolve(VENDOR, ...t.slice('./node_modules/'.length).split('/')))
  if (missing.length === 0) throw new Error('import map 里一条 node_modules 目标都没有，八成解析错了')

  copied.sort((a, b) => b[1] - a[1])
  console.log(`源: ${SRC}`)
  console.log(`出: ${OUT}`)
  console.log('')
  for (const [name, size] of copied) console.log(`  ${name.padEnd(16)} ${kb(size).padStart(9)}`)
  console.log('')
  console.log(`  运行时文件 ${files - copied.length} 个，目录前缀 ${dirEntries} 条（只拷 .js）`)
  for (const [spec, count, size] of skipped) {
    console.log(`  跳过整份目录 ${spec}（${count} 个 .js / ${(size / 1024 / 1024).toFixed(1)} MB，只取显式条目）`)
  }
  console.log(`  合计 ${files} 个文件，${(bytes / 1024 / 1024).toFixed(2)} MB`)
}

main().catch((error) => {
  console.error(`vendor-studio 失败：${error.message}`)
  process.exit(1)
})
